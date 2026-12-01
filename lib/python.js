/**
 * Child-process bridge to the SOP engine.
 *
 * Every engine action is a `python sop.py <cmd>` invocation in the SOP root.
 * The bridge streams merged stdout/stderr line by line so the page can tail the
 * run, and it keeps one foreground process per kind so a second click cannot
 * start a competing detector on the same artifacts.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** Longest single engine call before the bridge aborts it. */
const DEFAULT_TIMEOUT_MS = 45 * 60 * 1000

/**
 * Run one engine command.
 * @param {object} options - run options.
 * @param {string} options.python - interpreter path.
 * @param {string} options.root - SOP root.
 * @param {string[]} options.args - `sop.py` arguments.
 * @param {(line: string) => void} [options.onLine] - per-line callback.
 * @param {AbortSignal} [options.signal] - cancellation.
 * @param {number} [options.timeoutMs] - hard timeout.
 * @returns {Promise<{ code: number, stdout: string, timedOut: boolean }>} outcome.
 */
export function runEngine({ python, root, args, onLine, signal, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const script = join(root, 'sop.py')
    if (!existsSync(script)) {
      resolve({ code: -1, stdout: `缺少引擎入口：${script}`, timedOut: false })
      return
    }
    const env = {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      SOP_NO_REEXEC: '1',
      USE_TF: '0',
      USE_FLAX: '0',
      USE_JAX: '0',
      TRANSFORMERS_NO_TF: '1',
    }
    let child
    try {
      child = spawn(python, [script, ...args], {
        cwd: root,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ code: -1, stdout: `无法启动解释器 ${python}：${error.message}`, timedOut: false })
      return
    }
    let buffer = ''
    let stdout = ''
    let timedOut = false
    let settled = false
    const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
      : undefined

    /** @param {Buffer} chunk */
    const consume = (chunk) => {
      const text = chunk.toString('utf8')
      stdout += text
      buffer += text
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) if (line.length > 0) onLine?.(line)
    }
    child.stdout?.on('data', consume)
    child.stderr?.on('data', consume)
    child.on('error', (error) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolve({ code: -1, stdout: `${stdout}\n${error.message}`, timedOut })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (buffer.trim().length > 0) onLine?.(buffer)
      resolve({ code: code ?? -1, stdout, timedOut })
    })
    if (signal !== undefined) {
      if (signal.aborted) child.kill()
      else signal.addEventListener('abort', () => child.kill(), { once: true })
    }
  })
}

/**
 * Run an arbitrary Python script in a directory (used by the intake helper).
 * @param {object} options - run options.
 * @param {string} options.python - interpreter path.
 * @param {string} options.cwd - working directory.
 * @param {string} options.script - absolute script path.
 * @param {string[]} [options.args] - script arguments.
 * @param {number} [options.timeoutMs] - hard timeout.
 * @returns {Promise<{ code: number, stdout: string }>} outcome.
 */
export function runScript({ python, cwd, script, args = [], timeoutMs = 300000 }) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(python, [script, ...args], {
        cwd,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({ code: -1, stdout: `无法启动解释器：${error.message}` })
      return
    }
    let stdout = ''
    let settled = false
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr?.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: -1, stdout: `${stdout}\n${error.message}` })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout })
    })
  })
}

/**
 * Probe the interpreter and engine root without starting a run.
 * @param {string} python - interpreter path.
 * @param {string} root - SOP root.
 * @returns {Promise<{ ok: boolean, python: boolean, engine: boolean, detail: string }>} probe.
 */
export async function probeEnvironment(python, root) {
  // A bare command such as `python` never passes existsSync; only a real path does.
  const pythonPresent = looksLikePath(python) ? existsSync(python) : is64Bit(python) !== false
  const enginePresent = existsSync(join(root, 'sop.py'))
  if (!pythonPresent || !enginePresent) {
    return {
      ok: false,
      python: pythonPresent,
      engine: enginePresent,
      detail: pythonPresent ? '引擎入口缺失' : `解释器不可用：${python}`,
    }
  }
  const result = await runEngine({
    python,
    root,
    args: ['env'],
    timeoutMs: 120000,
  })
  return {
    ok: result.code === 0,
    python: true,
    engine: true,
    detail: result.code === 0 ? '环境自检通过' : `环境自检失败（exit ${result.code}）`,
  }
}

/** Whether a string is a concrete path instead of a command name. */
function looksLikePath(value) {
  return /[\\/]/.test(String(value ?? ''))
}

/** Cache of "is this absolute path a 64-bit interpreter". */
const BIT_CACHE = new Map()

/**
 * Ask one interpreter whether it is 64-bit.
 * @param {string} python - path or command name.
 * @returns {boolean | null} true/false, or null when it cannot be started.
 */
export function is64Bit(python) {
  const key = String(python ?? '')
  if (key.length === 0) return null
  if (BIT_CACHE.has(key)) return BIT_CACHE.get(key)
  let ok = null
  try {
    const result = spawnSync(python, ['-c', 'import struct;print(struct.calcsize("P")*8)'], {
      windowsHide: true,
      timeout: 12000,
      encoding: 'utf8',
    })
    if (result.error === undefined || result.error === null) {
      ok = result.status === 0 && String(result.stdout ?? '').trim() === '64'
    }
  } catch {
    ok = null
  }
  BIT_CACHE.set(key, ok)
  return ok
}

/**
 * Candidate interpreters, most specific first.
 * @param {string} preferred - value from settings.
 * @returns {string[]} candidates.
 */
function interpreterCandidates(preferred) {
  const list = []
  const push = (value) => {
    if (typeof value === 'string' && value.trim().length > 0 && !list.includes(value.trim())) list.push(value.trim())
  }
  push(process.env.SOP_PYTHON)
  push(preferred)
  if (process.platform === 'win32') {
    push('D:\\anaconda\\python.exe')
    push('C:\\ProgramData\\anaconda3\\python.exe')
    for (const root of ['C:', 'D:']) {
      for (const version of ['313', '312', '311', '310']) {
        push(`${root}\\Python${version}\\python.exe`)
        push(`${root}\\Program Files\\Python${version}\\python.exe`)
      }
    }
    if (process.env.LOCALAPPDATA) {
      for (const version of ['313', '312', '311', '310']) {
        push(join(process.env.LOCALAPPDATA, 'Programs', 'Python', `Python${version}-64`, 'python.exe'))
      }
    }
  }
  push('python3')
  push('python')
  return list
}

/**
 * Resolve a usable 64-bit interpreter once and reuse it.
 *
 * A bare `python` on Windows often resolves to a 32-bit build (the engine asserts
 * 64-bit and torch has no 32-bit wheel), so the plugin probes candidates instead
 * of trusting PATH. The chosen absolute path is then written into settings.
 * @param {string} preferred - value from settings.
 * @returns {string} interpreter path or command name.
 */
export function resolveInterpreter(preferred) {
  const explicit = typeof preferred === 'string' ? preferred.trim() : ''
  if (explicit.length > 0 && looksLikePath(explicit) && is64Bit(explicit) === true) return explicit
  for (const candidate of interpreterCandidates(explicit)) {
    if (is64Bit(candidate) === true) {
      if (candidate !== explicit) BIT_CACHE.set(`${candidate}`, true)
      return candidate
    }
  }
  return explicit.length > 0 ? explicit : 'python'
}

/** Modules the engine imports at runtime; a missing one blocks detection. */
export const ENGINE_MODULES = ['torch', 'transformers', 'tokenizers', 'safetensors', 'sklearn', 'numpy', 'docx', 'yaml', 'huggingface_hub']

/**
 * Report which engine modules are importable.
 *
 * Presence and import health are different failures: a wheel built against an
 * older NumPy passes `find_spec` and then explodes on import, which is exactly
 * the state a half-upgraded conda env is in. Light modules are therefore really
 * imported; torch and transformers are only presence-checked because importing
 * them costs seconds and the engine's own `env` command already loads them.
 * @param {string} python - interpreter path.
 * @returns {{ missing: string[], broken: string[], checked: string[], error: string | null, version?: string }} module status.
 */
export function moduleStatus(python) {
  const modules = JSON.stringify(ENGINE_MODULES)
  const code = `import importlib.util as u, json, sys
mods = json.loads(${JSON.stringify(modules)})
missing, broken = [], []
for m in mods:
    if u.find_spec(m) is None:
        missing.append(m)
        continue
    if m in ("torch", "transformers"):
        continue
    try:
        __import__(m)
    except Exception as exc:
        first = (str(exc).strip().splitlines() or [""])[0][:180]
        broken.append(m + ": " + type(exc).__name__ + ": " + first)
print(json.dumps({"missing": missing, "broken": broken, "checked": mods, "python": sys.version.split()[0]}))`
  try {
    const result = spawnSync(python, ['-c', code], { windowsHide: true, timeout: 45000, encoding: 'utf8' })
    if (result.error !== undefined && result.error !== null) {
      return { missing: [], broken: [], checked: ENGINE_MODULES, error: `无法启动解释器：${result.error.message}` }
    }
    if (result.status !== 0) {
      const detail = String(result.stderr ?? '').trim().split(/\r?\n/).pop() ?? ''
      return { missing: [], broken: [], checked: ENGINE_MODULES, error: `探测失败（exit ${result.status}）${detail.length > 0 ? `：${detail}` : ''}` }
    }
    const parsed = JSON.parse(String(result.stdout ?? '').trim())
    return {
      missing: Array.isArray(parsed.missing) ? parsed.missing : [],
      broken: Array.isArray(parsed.broken) ? parsed.broken : [],
      checked: ENGINE_MODULES,
      error: null,
      version: parsed.python ?? null,
    }
  } catch (error) {
    return { missing: [], broken: [], checked: ENGINE_MODULES, error: error?.message ?? String(error) }
  }
}