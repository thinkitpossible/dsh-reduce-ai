/**
 * Child-process bridge to the SOP engine.
 *
 * Every engine action is a `python sop.py <cmd>` invocation in the SOP root.
 * The bridge streams merged stdout/stderr line by line so the page can tail the
 * run, and it keeps one foreground process per kind so a second click cannot
 * start a competing detector on the same artifacts.
 */
import { spawn } from 'node:child_process'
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
  const pythonPresent = existsSync(python)
  const enginePresent = existsSync(join(root, 'sop.py'))
  if (!pythonPresent || !enginePresent) {
    return {
      ok: false,
      python: pythonPresent,
      engine: enginePresent,
      detail: pythonPresent ? '引擎入口缺失' : `解释器缺失：${python}`,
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