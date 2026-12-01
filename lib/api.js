/**
 * HTTP face of the plugin.
 *
 * One prefix route on the DSH web server serves the whole page: JSON reads of
 * the engine's artifacts, job control for the deterministic pipeline, the four
 * model-backed steps, artifact download, and the settings write. Requests are
 * same-origin only, carry a JSON body, and are refused while an incompatible
 * job already holds the engine.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import {
  buildDocument, buildDraft, buildGate, buildPlan, buildReport, buildReview, listArtifacts, listRounds, listTags,
  openArtifact, readInput, readJsonSafe, readParagraphs, readState, resolveArtifact, tailLines,
} from './engine.js'
import { probeEnvironment, runEngine, runScript, moduleStatus, is64Bit } from './python.js'
import { createJob, listModelCatalog, runPlanPass, runPolishPass, runReviewPass, runSummary } from './ai.js'
import { acceptRewrite, coachTurn, readOverrides, writeOverride } from './coach.js'
import { currentText, removeDraftEntry, writeDraftEntry } from './draftops.js'
import { applyRewrites, logAttempt, rewriteIntent, rewriteOne, rewriteTargets } from './rewrite.js'
import { listSkills } from './skills.js'
import { buildContextPack, contextLine } from './context.js'
import { measureHistory, purgeHistory } from './purge.js'
import { RUNTIME_DIR, resolveSettings, rootLooksValid, writeRuntimeSettings } from './config.js'
import { COURSES, RECOMMENDED, normalizeRecipe, pickRecipe, recipeClause, recipeLabel } from './recipes.js'
import { createDetectWorker } from './detect.js'
import { startRepairJob } from './repair.js'

/** Largest accepted upload payload (base64 of an 8 MB article). */
const MAX_BODY_BYTES = 16 * 1024 * 1024

/** Lines kept for the page's live log view. */
const LOG_RING = 600

/** The Python helper that seals an upload into `01_input/source.docx`. */
const INTAKE_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'intake.py')

/** The Python helper that recovers the document order of paragraphs, tables and figures. */
const LAYOUT_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'layout.py')

/** Cached document layout of the current source.docx. */
const LAYOUT_FILE = join(RUNTIME_DIR, 'layout.json')

/** Host-side error log, because a failed response carries no body to the client. */
const ERROR_LOG = join(RUNTIME_DIR, 'host-errors.log')

/**
 * Record one host failure so it can be read after the fact.
 * @param {string} where - call site label.
 * @param {unknown} error - thrown value.
 */
function logFailure(where, error) {
  try {
    mkdirSync(RUNTIME_DIR, { recursive: true })
    const line = `[${new Date().toISOString()}] ${where}: ${error?.stack ?? error?.message ?? String(error)}\n`
    writeFileSync(ERROR_LOG, line, { encoding: 'utf8', flag: 'a' })
  } catch {
    /* the log is best-effort */
  }
}

/** Figures extracted from the source.docx. */
const MEDIA_DIR = join(RUNTIME_DIR, 'media')

/** A request failure that carries its HTTP status. */
class HttpError extends Error {
  /**
   * @param {number} status - HTTP status code.
   * @param {string} message - user-facing message.
   */
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Build the request handler for the plugin's API prefix.
 * @param {any} ctx - host context.
 * @param {Record<string, unknown>} rowConfig - loader row config.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>} handler.
 */
export function createApi(ctx, rowConfig) {
  const state = {
    engine: { running: false, kind: null, startedAt: null, finishedAt: null, code: null, lines: [] },
    engineAbort: null,
    ai: null,
    aiAbort: null,
    repair: null,
    env: { at: 0, value: null, probing: false },
    integrity: { at: 0, value: null },
    bootstrap: { running: false, kind: null, lines: [], code: null, startedAt: null, finishedAt: null, progress: {}, step: null, steps: [] },
    layout: { key: null, payload: null, running: null },
  }

  /** Effective settings, re-resolved on every request so a write lands at once. */
  const settings = () => resolveSettings(rowConfig)

  // 单段复检：常驻 detect_one.py，模型只加载一次，改完一段立刻能看它现在的四路分。
  const detector = createDetectWorker({
    getPython: () => settings().python,
    getRoot: () => settings().root,
  })

  /** Append a line to the live log ring. */
  const pushLine = (line) => {
    state.engine.lines.push(line)
    if (state.engine.lines.length > LOG_RING) state.engine.lines.splice(0, state.engine.lines.length - LOG_RING)
  }

  /**
   * Run one engine command in the background and publish it as the engine job.
   * @param {string} kind - job label.
   * @param {string[]} args - `sop.py` arguments.
   * @returns {Record<string, any>} started job description.
   */
  const startEngine = (kind, args) => {
    if (state.engine.running) throw new HttpError(409, `引擎正在执行 ${state.engine.kind}，先停止或等它结束`)
    if (state.ai !== null && state.ai.status === 'running') throw new HttpError(409, 'AI 步骤正在执行，先停止它')
    const active = settings()
    if (!rootLooksValid(active.root)) throw new HttpError(400, `找不到引擎根目录：${active.root}`)
    const controller = new AbortController()
    state.engineAbort = controller
    state.engine = { running: true, kind, startedAt: Date.now(), finishedAt: null, code: null, lines: [] }
    pushLine(`$ ${active.python} sop.py ${args.join(' ')}`)
    void runEngine({
      python: active.python,
      root: active.root,
      args,
      signal: controller.signal,
      onLine: pushLine,
    }).then((result) => {
      state.engine.running = false
      state.engine.finishedAt = Date.now()
      state.engine.code = result.code
      if (result.timedOut) pushLine('[超时] 引擎调用被终止')
      pushLine(`[exit ${result.code}]`)
    })
    return { kind, args, startedAt: state.engine.startedAt }
  }

  /**
   * Run a chain of engine commands as one background job (stage → review → gate).
   * @param {string} kind - job label shown in the header.
   * @param {Array<{ args: string[], skip?: boolean }>} steps - commands in order.
   * @returns {Record<string, any>} started job description.
   */
  const startEngineChain = (kind, steps) => {
    if (state.engine.running) throw new HttpError(409, `引擎正在执行 ${state.engine.kind}，先停止或等它结束`)
    if (state.ai !== null && state.ai.status === 'running') throw new HttpError(409, 'AI 步骤正在执行，先停止它')
    const active = settings()
    if (!rootLooksValid(active.root)) throw new HttpError(400, `找不到引擎根目录：${active.root}`)
    const controller = new AbortController()
    state.engineAbort = controller
    state.engine = { running: true, kind, startedAt: Date.now(), finishedAt: null, code: null, lines: [] }
    void (async () => {
      let code = 0
      for (const step of steps) {
        if (controller.signal.aborted) break
        if (step.skip === true) continue
        pushLine(`$ ${active.python} sop.py ${step.args.join(' ')}`)
        const result = await runEngine({
          python: active.python,
          root: active.root,
          args: step.args,
          signal: controller.signal,
          onLine: pushLine,
        })
        pushLine(`[exit ${result.code}]`)
        code = result.code
        if (result.code !== 0) break
        if (result.timedOut) {
          pushLine('[超时] 引擎调用被终止')
          break
        }
      }
      state.engine.running = false
      state.engine.finishedAt = Date.now()
      state.engine.code = code
    })()
    return { kind, args: steps[0]?.args ?? [], startedAt: state.engine.startedAt }
  }

  /**
   * Start one model-backed pass.
   * @param {'plan'|'polish'|'review'} kind - pass kind.
   * @param {Record<string, unknown>} options - request payload.
   * @returns {Record<string, any>} job snapshot.
   */
  const startAi = (kind, options) => {
    if (state.engine.running) throw new HttpError(409, `引擎正在执行 ${state.engine.kind}，先停止它`)
    if (state.ai !== null && state.ai.status === 'running') throw new HttpError(409, '已有一个 AI 步骤在跑')
    const active = settings()
    if (!rootLooksValid(active.root)) throw new HttpError(400, `找不到引擎根目录：${active.root}`)
    const round = Number(options.round)
    if (!Number.isInteger(round)) throw new HttpError(400, '需要 round 参数')
    const controller = new AbortController()
    state.aiAbort = controller
    const job = createJob(kind, 0, { round })
    state.ai = job
    const run = kind === 'plan' ? runPlanPass : kind === 'polish' ? runPolishPass : runReviewPass
    void run({ ctx, settings: active, round, job, signal: controller.signal })
      .then((result) => {
        job.status = 'done'
        job.step = '完成'
        job.result = result
        job.finishedAt = new Date().toISOString()
      })
      .catch((error) => {
        job.status = error?.message === '已停止' || controller.signal.aborted ? 'stopped' : 'error'
        job.error = error?.message ?? String(error)
        job.finishedAt = new Date().toISOString()
      })
    return job
  }

  /** Current environment probe, re-run at most every two minutes. */
  const envSnapshot = async () => {
    const active = settings()
    if (state.env.value !== null && Date.now() - state.env.at < 120000) return state.env.value
    if (state.env.probing) return state.env.value
    state.env.probing = true
    try {
      const value = await probeEnvironment(active.python, active.root)
      state.env = { at: Date.now(), value, probing: false }
      return value
    } finally {
      state.env.probing = false
    }
  }

  /** Model weight directories the engine expects, in probe order. */
  const MODEL_TARGETS = [
    { key: 'd2a', label: 'D2a · HC3 中文 RoBERTa', dirs: ['models/raw/d2a_roberta_fp16', 'models/raw/d2a_roberta'], approxGb: 0.8 },
    { key: 'd2b', label: 'D2b · 论文域 BERT', dirs: ['models/raw/d2b_bert_fp16', 'models/raw/d2b_bert'], approxGb: 0.8 },
    { key: 'd3', label: 'D3 · Qwen3-0.6B-Base', dirs: ['models/raw/d3_qwen3_0.6b'], approxGb: 1.2 },
  ]

  /** Total size of a directory in bytes, bounded so a huge tree cannot hang a request. */
  const dirBytes = (directory, depth = 0) => {
    if (depth > 3) return 0
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return 0
    }
    let total = 0
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        total += dirBytes(absolute, depth + 1)
        continue
      }
      try {
        total += statSync(absolute).size
      } catch {
        /* racing writers */
      }
    }
    return total
  }

  /** Whether a model directory actually holds weights (config.json alone is not enough). */
  const hasWeights = (absolute) => {
    try {
      return readdirSync(absolute).some((name) => name.endsWith('.safetensors') || name.endsWith('.bin'))
    } catch {
      return false
    }
  }

  /** Model readiness rows for the home-page integrity card. */
  const inspectModels = (root) => MODEL_TARGETS.map((target) => {
    const candidates = target.dirs.map((rel) => join(root, rel))
    const existing = candidates.filter((candidate) => existsSync(candidate))
    const ready = existing.some((candidate) => hasWeights(candidate))
    const mb = existing.reduce((sum, candidate) => sum + dirBytes(candidate), 0) / 1024 / 1024
    return {
      key: target.key,
      label: target.label,
      ready,
      mb: Math.round(mb * 10) / 10,
      approxGb: target.approxGb,
      dir: existing[0] ?? candidates[0],
    }
  })

  /** How many SKILL.md files the rewrite skill scanner will see. */
  const countSkills = (root) => {
    const base = join(root, 'skills')
    if (!existsSync(base)) return 0
    let count = 0
    const walk = (directory, depth) => {
      if (depth > 3) return
      let entries
      try {
        entries = readdirSync(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (entry.isDirectory()) walk(join(directory, entry.name), depth + 1)
        else if (entry.name === 'SKILL.md') count += 1
      }
    }
    walk(base, 0)
    return count
  }

  /** One-line status of the first-install job. */
  const summarizeBootstrap = () => ({
    running: state.bootstrap.running,
    kind: state.bootstrap.kind,
    step: state.bootstrap.step,
    steps: state.bootstrap.steps,
    code: state.bootstrap.code,
    startedAt: state.bootstrap.startedAt,
    finishedAt: state.bootstrap.finishedAt,
    progress: state.bootstrap.progress,
    lines: state.bootstrap.lines.slice(-40),
  })

  /**
   * Full integrity report for the 首页 card: engine, interpreter, deps, models,
   * config, skills. Every item names what is missing and how to fix it.
   * @param {Record<string, any>} active - effective settings.
   * @returns {Record<string, any>} report.
   */
  const buildIntegrity = (active) => {
    const root = active.root
    const engineOk = rootLooksValid(root)
    const pythonState = is64Bit(active.python)
    const pythonOk = pythonState === true
    const modules = pythonOk
      ? moduleStatus(active.python)
      : { missing: [], broken: [], checked: [], error: pythonOk ? null : `解释器不可用：${active.python}` }
    const depsOk = modules.error === null && modules.missing.length === 0 && modules.broken.length === 0
    const models = inspectModels(root)
    const modelsOk = models.every((model) => model.ready)
    const configOk = existsSync(join(root, '00_config', 'sop.yaml')) && existsSync(join(root, '00_config', 'terms.txt'))
    const skills = countSkills(root)

    const checks = [
      {
        id: 'engine',
        label: '引擎入口 sop.py',
        state: engineOk ? 'ok' : 'missing',
        detail: engineOk ? relative(root, join(root, 'sop.py')).split(sep).join('/') : `缺少 ${join(root, 'sop.py')}`,
      },
      {
        id: 'python',
        label: '64 位 Python',
        state: pythonOk ? 'ok' : 'missing',
        detail: pythonOk
          ? active.python
          : pythonState === false
            ? `${active.python} 是 32 位，装不了 torch`
            : `无法启动 ${active.python}`,
      },
      {
        id: 'deps',
        label: 'Python 依赖',
        state: pythonOk && depsOk ? 'ok' : 'missing',
        detail: modules.error ?? (modules.missing.length > 0
          ? `缺 ${modules.missing.join('、')}`
          : modules.broken.length > 0
            ? `导入失败：${modules.broken.join('；')}`
            : `${modules.checked.length} 个模块齐备${modules.version ? `（Python ${modules.version}）` : ''}`),
      },
      {
        id: 'models',
        label: '检测模型 d2a / d2b / d3',
        state: modelsOk ? 'ok' : 'missing',
        detail: modelsOk
          ? `${models.reduce((sum, model) => sum + model.mb, 0).toFixed(0)} MB 已就位`
          : `缺 ${models.filter((model) => !model.ready).map((model) => model.key).join('、')}（约 ${models.filter((model) => !model.ready).reduce((sum, model) => sum + model.approxGb, 0).toFixed(1)} GB）`,
      },
      {
        id: 'config',
        label: '引擎配置',
        state: configOk ? 'ok' : 'missing',
        detail: configOk ? '00_config/sop.yaml · terms.txt' : '缺 00_config/sop.yaml 或 terms.txt',
      },
      {
        id: 'skills',
        label: '改写技能',
        state: skills > 0 ? 'ok' : 'warn',
        detail: skills > 0 ? `${skills} 个 SKILL.md` : 'skills/ 为空，只剩 4 个内置技能',
      },
    ]

    const complete = engineOk && pythonOk && depsOk && modelsOk && configOk
    const hints = []
    if (!engineOk) hints.push('引擎目录缺失：保留仓库里的 engine/，或在「设置」页指向外部引擎根目录')
    if (!pythonOk) hints.push('需要一个 64 位 Python 3.10–3.12（32 位装不了 torch）')
    if (pythonOk && !depsOk) hints.push('点「安装 Python 依赖」，从清华 PyPI 源装 engine/requirements.txt')
    if (!modelsOk) hints.push('点「下载缺失模型」，从 hf-mirror.com 拉取，失败自动回退 modelscope')
    if (!configOk) hints.push('引擎配置缺失：确认 engine/00_config/sop.yaml 与 terms.txt 没被删')
    if (complete) hints.push('环境完整，可以直接上传论文跑检测')

    return {
      ok: complete,
      root,
      python: active.python,
      checks,
      models,
      skills,
      hints,
      bootstrap: summarizeBootstrap(),
      at: Date.now(),
    }
  }

  /** Cached integrity report; the module probe spawns Python, so do not run it per poll. */
  const integritySnapshot = async () => {
    if (state.integrity.value !== null && Date.now() - state.integrity.at < 10000) return state.integrity.value
    const value = buildIntegrity(settings())
    state.integrity = { at: Date.now(), value }
    return value
  }

  /** Append a bootstrap line and fold machine-readable progress into the job. */
  const pushBootstrap = (line) => {
    const text = String(line)
    if (text.startsWith('@@BOOTSTRAP@@ ')) {
      try {
        const payload = JSON.parse(text.slice(14))
        if (payload !== null && typeof payload === 'object' && typeof payload.key === 'string') {
          state.bootstrap.progress[payload.key] = payload
        }
      } catch {
        /* a truncated marker is not worth reporting */
      }
      return
    }
    state.bootstrap.lines.push(text)
    if (state.bootstrap.lines.length > 300) state.bootstrap.lines.splice(0, state.bootstrap.lines.length - 300)
  }

  /** Run one bootstrap command, streaming stdout/stderr into the job. */
  const runBootstrapStep = (active, args) => new Promise((resolve) => {
    let child
    try {
      child = spawn(active.python, args, {
        cwd: active.root,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          PIP_DISABLE_PIP_VERSION_CHECK: '1',
          PIP_EXTRA_INDEX_URL: '',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      pushBootstrap(`无法启动解释器 ${active.python}：${error.message}`)
      resolve(-1)
      return
    }
    let buffer = ''
    let settled = false
    const consume = (chunk) => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) if (line.length > 0) pushBootstrap(line)
    }
    child.stdout?.on('data', consume)
    child.stderr?.on('data', consume)
    child.on('error', (error) => {
      if (settled) return
      settled = true
      pushBootstrap(String(error?.message ?? error))
      resolve(-1)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (buffer.trim().length > 0) pushBootstrap(buffer)
      resolve(code ?? -1)
    })
  })

  /**
   * Start first-install: pip deps and/or model weights.
   * @param {Record<string, any>} active - effective settings.
   * @param {Record<string, any>} body - request payload.
   * @returns {Record<string, any>} job snapshot.
   */
  const startBootstrap = (active, body) => {
    if (state.bootstrap.running) throw new HttpError(409, '首装任务正在跑，等它结束')
    if (!rootLooksValid(active.root)) throw new HttpError(400, `找不到引擎根目录：${active.root}`)
    const wantDeps = body.deps === true
    const wantModels = body.models === true || (!wantDeps && body.models !== false)
    const steps = []
    if (wantDeps) {
      const mirror = String(body.pipMirror ?? 'https://pypi.tuna.tsinghua.edu.cn/simple')
      steps.push({
        kind: 'deps',
        args: ['-m', 'pip', '--isolated', 'install', '-r', join(active.root, 'requirements.txt'), '-i', mirror],
      })
    }
    if (wantModels) {
      const args = [join(active.root, 'tools', 'bootstrap_models.py')]
      const only = String(body.only ?? '').trim()
      if (only.length > 0) args.push('--only', only)
      const endpoint = String(body.endpoint ?? '').trim()
      if (endpoint.length > 0) args.push('--endpoint', endpoint)
      steps.push({ kind: 'models', args })
    }
    if (steps.length === 0) throw new HttpError(400, '需要 models 或 deps 之一')

    state.bootstrap = {
      running: true,
      kind: steps[0].kind,
      step: null,
      steps: steps.map((step) => step.kind),
      lines: [],
      code: null,
      startedAt: Date.now(),
      finishedAt: null,
      progress: {},
    }
    void (async () => {
      let code = 0
      for (const step of steps) {
        state.bootstrap.kind = step.kind
        state.bootstrap.step = step.kind
        pushBootstrap(`$ ${active.python} ${step.args.join(' ')}`)
        code = await runBootstrapStep(active, step.args)
        if (code !== 0) break
      }
      state.bootstrap.running = false
      state.bootstrap.code = code
      state.bootstrap.finishedAt = Date.now()
      state.integrity = { at: 0, value: null }
      pushBootstrap(`[exit ${code}]`)
    })()
    return summarizeBootstrap()
  }

  /**
   * Seal an uploaded article through the Python intake helper.
   * @param {Record<string, any>} active - effective settings.
   * @param {Buffer} bytes - uploaded content.
   * @param {string} name - original file name.
   * @param {string} title - optional title.
   * @returns {Promise<Record<string, any>>} intake outcome.
   */
  const intake = async (active, bytes, name, title) => {
    mkdirSync(join(RUNTIME_DIR, 'uploads'), { recursive: true })
    const temp = join(RUNTIME_DIR, 'uploads', `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}.bin`)
    writeFileSync(temp, bytes)
    try {
      const result = await runScript({
        python: active.python,
        cwd: active.root,
        script: INTAKE_SCRIPT,
        args: ['--root', active.root, '--src', temp, '--name', name, '--title', title],
      })
      const lines = result.stdout.trim().split(/\r?\n/).reverse()
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line)
          if (parsed !== null && typeof parsed === 'object') return parsed
        } catch {
          /* keep looking for the JSON line */
        }
      }
      const detail = result.stdout.trim().split(/\r?\n/).pop() ?? ''
      return { ok: false, error: `封存失败（exit ${result.code}）${detail.length > 0 ? `：${detail}` : ''}` }
    } finally {
      rmSync(temp, { force: true })
    }
  }

  /**
   * The document order of paragraphs, tables and figures for the sealed article.
   * Cached by the source.docx identity, because recovering it costs a Python pass.
   * @param {Record<string, any>} active - effective settings.
   * @returns {Promise<Record<string, any> | null>} layout payload, or null.
   */
  const ensureLayout = async (active) => {
    const source = join(active.root, '01_input', 'source.docx')
    if (!existsSync(source)) return null
    let info
    try {
      info = statSync(source)
    } catch {
      return null
    }
    const key = `${info.size}:${Math.floor(info.mtimeMs)}`
    if (state.layout.key === key && state.layout.payload !== null) return state.layout.payload
    if (state.layout.running !== null) return state.layout.running
    state.layout.running = (async () => {
      try {
        const result = await runScript({
          python: active.python,
          cwd: active.root,
          script: LAYOUT_SCRIPT,
          args: ['--root', active.root, '--out', LAYOUT_FILE, '--media', MEDIA_DIR],
          timeoutMs: 120000,
        })
        const payload = result.code === 0 ? readJsonSafe(LAYOUT_FILE, null) : null
        state.layout = { key: payload === null ? null : key, payload, running: null }
        return payload
      } finally {
        state.layout.running = null
      }
    })()
    return state.layout.running
  }

  /**
   * Handle one request.
   * @param {import('node:http').IncomingMessage} req - request.
   * @param {import('node:http').ServerResponse} res - response.
   * @returns {Promise<void>} settles after the response is written.
   */
  return async function handler(req, res) {
    const active = settings()
    let pathname = '/'
    let search = new URLSearchParams()
    try {
      const url = new URL(req.url ?? '/', 'http://dsh.local')
      pathname = url.pathname
      search = url.searchParams
    } catch {
      writeJson(res, 400, { ok: false, error: '无法解析请求地址' })
      return
    }
    const suffix = pathname.slice(active.apiPrefix.length).replace(/\/+$/, '') || '/'
    try {
      if (!sameOrigin(req)) {
        writeJson(res, 403, { ok: false, error: '仅接受同源请求' })
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        await handleRead({ suffix, search, req, res, active, envSnapshot })
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: '不支持的方法' })
        return
      }
      const body = await readJsonBody(req)
      await handleWrite({ suffix, body, res, active, intake })
      return
    } catch (error) {
      logFailure('handler', error)
      const status = error instanceof HttpError ? error.status : 500
      writeJson(res, status, { ok: false, error: error?.message ?? String(error) })
    }
  }

  /**
   * Serve a GET/HEAD request.
   * @param {object} request - request facts.
   * @returns {Promise<void>} settles after writing.
   */
  async function handleRead({ suffix, search, req, res, active, envSnapshot: probe }) {
    if (suffix === '/ping' || suffix === '/' || suffix === '/health') {
      const env = await probe()
      writeJson(res, 200, {
        ok: true,
        version: '1.0.0',
        root: active.root,
        python: active.python,
        rootValid: rootLooksValid(active.root),
        env,
      })
      return
    }
    if (suffix === '/env/integrity') {
      // 首页「环境完整性」：引擎 / 解释器 / 依赖 / 模型 / 配置 / 技能逐项体检。
      writeJson(res, 200, { ok: true, ...(await integritySnapshot()) })
      return
    }
    if (suffix === '/env/bootstrap') {
      writeJson(res, 200, { ok: true, bootstrap: summarizeBootstrap() })
      return
    }
    if (suffix === '/state') {
      const root = active.root
      const input = readInput(root)
      writeJson(res, 200, {
        ok: true,
        root,
        input,
        engineState: readState(root),
        tags: listTags(root),
        rounds: listRounds(root),
        artifacts: listArtifacts(root, 30).files,
        selection: { provider: active.provider, model: active.model },
        limits: {
          passLine: active.passLine,
          maxParasPerPass: active.maxParasPerPass,
          concurrency: active.concurrency,
          temperature: active.temperature,
          rewriteLimit: active.rewriteLimit,
          skillId: active.skillId,
          methodId: active.methodId,
          includeAbstract: active.includeAbstract,
        },
        job: state.ai === null ? null : summarizeJob(state.ai),
        repair: state.repair === null ? null : summarizeJob(state.repair),
        pipeline: {
          running: state.engine.running,
          kind: state.engine.kind,
          startedAt: state.engine.startedAt,
          finishedAt: state.engine.finishedAt,
          code: state.engine.code,
        },
        logTail: state.engine.lines.slice(-120),
      })
      return
    }
    if (suffix === '/logs') {
      const count = clampNumber(search.get('tail'), 50, 2000, 300)
      const disk = tailLines(join(active.root, 'logs', 'current_run.log'), count)
      writeJson(res, 200, { ok: true, disk, live: state.engine.lines.slice(-count) })
      return
    }
    if (suffix === '/document') {
      const tag = search.get('tag') ?? latestTag(active.root)
      const roundRaw = search.get('round')
      const round = roundRaw === null ? undefined : clampNumber(roundRaw, 1, 99, 1)
      const payload = buildDocument(active.root, {
        tag,
        round,
        includeAbstract: active.includeAbstract === true,
      })
      if (payload === null) {
        writeJson(res, 404, { ok: false, error: '还没有段落表，先封存输入并跑预处理' })
        return
      }
      const layout = await ensureLayout(active)
      writeJson(res, 200, { ok: true, ...payload, layout })
      return
    }
    if (suffix === '/asset') {
      const name = search.get('name') ?? ''
      if (!/^[A-Za-z0-9._-]+\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) {
        writeJson(res, 404, { ok: false, error: '不支持的图片名' })
        return
      }
      const file = join(MEDIA_DIR, name)
      if (!existsSync(file)) {
        writeJson(res, 404, { ok: false, error: '图片不存在（先打开一次文档页）' })
        return
      }
      const lower = name.toLowerCase()
      const type = lower.endsWith('.png') ? 'image/png'
        : lower.endsWith('.gif') ? 'image/gif'
          : lower.endsWith('.webp') ? 'image/webp'
            : lower.endsWith('.bmp') ? 'image/bmp'
              : 'image/jpeg'
      res.writeHead(200, { 'content-type': type, 'cache-control': 'public, max-age=3600' })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      openArtifact(file).pipe(res)
      return
    }
    if (suffix === '/report') {
      const tag = search.get('tag') ?? latestTag(active.root)
      const payload = buildReport(active.root, tag)
      if (payload === null) {
        writeJson(res, 404, { ok: false, error: `还没有 ${tag} 的报告，需要先跑检测` })
        return
      }
      writeJson(res, 200, { ok: true, ...payload })
      return
    }
    if (suffix === '/plan') {
      const payload = buildPlan(active.root, clampNumber(search.get('round'), 0, 99, 0))
      if (payload === null) {
        writeJson(res, 404, { ok: false, error: '这一轮还没有处方' })
        return
      }
      const ai = readJsonSafe(join(active.root, '04_plan', `plan_v${payload.round}.ai.json`), null)
      writeJson(res, 200, { ok: true, ...payload, ai })
      return
    }
    if (suffix === '/draft') {
      const payload = buildDraft(active.root, clampNumber(search.get('round'), 1, 99, 1))
      if (payload === null) {
        writeJson(res, 404, { ok: false, error: '这一轮还没有 draft' })
        return
      }
      writeJson(res, 200, { ok: true, ...payload })
      return
    }
    if (suffix === '/review') {
      const round = clampNumber(search.get('round'), 1, 99, 1)
      const payload = buildReview(active.root, round)
      if (payload === null) {
        writeJson(res, 404, { ok: false, error: '这一轮还没有复核结果' })
        return
      }
      const ai = readJsonSafe(join(active.root, '06_review', `ai_review_v${round}.json`), null)
      // 复核页就是原来的复核 + 门禁：一个页面同时给保真结论与门禁判据。
      writeJson(res, 200, { ok: true, ...payload, ai, gate: buildGate(active.root, round) })
      return
    }
    if (suffix === '/gate') {
      const payload = buildGate(active.root, clampNumber(search.get('round'), 1, 99, 1))
      if (payload === null) {
        writeJson(res, 404, { ok: false, error: '这一轮还没有门禁结论' })
        return
      }
      writeJson(res, 200, { ok: true, ...payload })
      return
    }
    if (suffix === '/detect/status') {
      writeJson(res, 200, { ok: true, worker: detector.status() })
      return
    }
    if (suffix === '/recipes') {
      // 点菜面板用 GET 拉目录；POST 入口保留给脚本。
      writeJson(res, 200, { ok: true, courses: COURSES, recommended: RECOMMENDED })
      return
    }
    if (suffix === '/repair/status') {
      writeJson(res, 200, { ok: true, repair: state.repair === null ? null : summarizeJob(state.repair) })
      return
    }
    if (suffix === '/artifacts') {
      writeJson(res, 200, { ok: true, ...listArtifacts(active.root, 60), usage: measureHistory(active.root) })
      return
    }
    if (suffix === '/context') {
      // The context-loading stage, inspectable before a rewrite spends a model call.
      const round = clampNumber(search.get('round'), 1, 99, 1)
      const tag = search.get('tag') ?? ''
      const paraId = search.get('paraId') ?? ''
      const skillId = search.get('skillId') ?? active.skillId
      const methodId = search.get('methodId') ?? active.methodId
      const profile = search.get('profile') === 'chat' ? 'chat' : 'rewrite'
      const doc = buildDocument(active.root, { tag, round, includeAbstract: active.includeAbstract === true })
      const paragraph = doc === null ? null : (doc.paragraphs ?? []).find((item) => item.id === paraId) ?? null
      const planRound = Math.max(0, round - 1)
      const plan = buildPlan(active.root, planRound)?.items?.find((item) => item.paraId === paraId)
        ?? buildPlan(active.root, round)?.items?.find((item) => item.paraId === paraId)
        ?? null
      const spans = (plan?.protectedSpans ?? plan?.protected_spans ?? []).map(String)
      const pack = buildContextPack({ root: active.root, skillId, methodId, paragraph, plan, protectedSpans: spans, profile })
      writeJson(res, 200, {
        ok: true,
        paraId,
        skillId: pack.skill.id,
        methodId: pack.method.id,
        chars: pack.chars,
        approxTokens: pack.approxTokens,
        loaded: pack.loaded,
        sections: pack.sections,
        files: pack.files,
        notes: pack.notes,
        data: pack.data,
        line: contextLine(pack),
        selection: { skillId: active.skillId, methodId: active.methodId },
      })
      return
    }
    if (suffix === '/skills') {
      const catalog = listSkills(active.root)
      writeJson(res, 200, {
        ok: true,
        skills: catalog.skills,
        methods: catalog.methods,
        selection: { skillId: active.skillId, methodId: active.methodId },
      })
      return
    }
    if (suffix === '/file') {
      const rel = search.get('rel') ?? ''
      const absolute = resolveArtifact(active.root, rel)
      if (absolute === null) {
        writeJson(res, 404, { ok: false, error: '文件不存在或路径不合法' })
        return
      }
      const filename = rel.split('/').pop() ?? 'artifact'
      res.writeHead(200, {
        'content-type': mimeOf(filename),
        'content-disposition': `${search.get('inline') === '1' ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'cache-control': 'no-store',
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      openArtifact(absolute).pipe(res)
      return
    }
    if (suffix === '/models') {
      const catalog = await listModelCatalog(ctx)
      writeJson(res, 200, { ok: true, ...catalog, selection: { provider: active.provider, model: active.model } })
      return
    }
    if (suffix === '/job') {
      writeJson(res, 200, {
        ok: true,
        ai: state.ai === null ? null : summarizeJob(state.ai),
        engine: { running: state.engine.running, kind: state.engine.kind, code: state.engine.code },
      })
      return
    }
    if (suffix === '/overrides') {
      writeJson(res, 200, { ok: true, items: readOverrides() })
      return
    }
    writeJson(res, 404, { ok: false, error: `未知的接口：${suffix}` })
  }

  /**
   * Serve a POST request.
   * @param {object} request - request facts.
   * @returns {Promise<void>} settles after writing.
   */
  async function handleWrite({ suffix, body, res, active, intake: seal }) {
    if (suffix === '/upload') {
      if (state.engine.running) throw new HttpError(409, '引擎正在跑，先停止再换文章')
      const name = String(body.name ?? '')
      let bytes
      if (typeof body.b64 === 'string' && body.b64.length > 0) bytes = Buffer.from(body.b64, 'base64')
      else if (typeof body.text === 'string') bytes = Buffer.from(body.text, 'utf8')
      else throw new HttpError(400, '需要 b64 或 text 之一')
      if (bytes.length === 0) throw new HttpError(400, '上传内容为空')
      const outcome = await seal(active, bytes, name, String(body.title ?? ''))
      if (outcome.ok !== true) throw new HttpError(400, outcome.error ?? '封存失败')
      writeJson(res, 201, { ok: true, input: outcome.input })
      return
    }
    if (suffix === '/run') {
      const mode = body.mode === 'manual' ? 'manual' : 'auto'
      const fresh = body.fresh !== false
      writeJson(res, 202, { ok: true, job: startEngine(`run:${mode}`, ['run', '--mode', mode, fresh ? '--fresh' : '--resume']) })
      return
    }
    if (suffix === '/engine') {
      const command = String(body.cmd ?? '')
      const allowed = new Set(['detect', 'calibrate', 'plan', 'stage', 'review', 'changelog', 'gate', 'verify'])
      if (!allowed.has(command)) throw new HttpError(400, `不支持的命令：${command}`)
      const round = clampNumber(body.round, 0, 99, 0)
      const tag = String(body.tag ?? `v${round}`)
      const args = [command]
      if (command === 'detect') args.push('--rebuild')
      if (command === 'plan') args.push('--round', String(round), '--base-tag', tag)
      if (command === 'stage') args.push('--tag', tag)
      if (command === 'review' || command === 'changelog') args.push('--round', String(round))
      if (command === 'gate') args.push('--round', String(round), '--tag', tag)
      writeJson(res, 202, { ok: true, job: startEngine(command, args) })
      return
    }
    if (suffix === '/stop') {
      let stopped = false
      if (state.aiAbort !== null) {
        state.aiAbort.abort()
        stopped = true
      }
      if (state.engineAbort !== null && state.engine.running) {
        state.engineAbort.abort()
        state.engine.lines.push('[stop] 已请求终止引擎进程')
        stopped = true
      }
      writeJson(res, 200, { ok: true, stopped })
      return
    }
    if (suffix === '/ai/plan' || suffix === '/ai/polish' || suffix === '/ai/review') {
      const job = startAi(suffix.slice(4), body)
      writeJson(res, 202, { ok: true, job: summarizeJob(job) })
      return
    }
    if (suffix === '/ai/chat') {
      const ids = Array.isArray(body.paraIds)
        ? body.paraIds.map(String).filter((id) => /^P\d+$/i.test(id)).slice(0, 30)
        : String(body.paraId ?? '').length > 0 ? [String(body.paraId)] : []
      if (ids.length === 0) throw new HttpError(400, '需要 paraIds')
      const history = Array.isArray(body.messages)
        ? body.messages
            .filter((message) => message !== null && typeof message === 'object' && typeof message.text === 'string')
            .slice(-12)
        : []
      const roundValue = Number(body.round)
      const round = Number.isInteger(roundValue) && roundValue >= 1 ? roundValue : undefined
      const scope = body.scope === 'doc' ? 'doc' : body.scope === 'multi' || ids.length > 1 ? 'multi' : 'single'
      try {
        const outcome = await coachTurn({
          ctx,
          settings: active,
          paraIds: ids,
          scope,
          round,
          tag: typeof body.tag === 'string' ? body.tag : undefined,
          skillId: typeof body.skillId === 'string' ? body.skillId : active.skillId,
          methodId: typeof body.methodId === 'string' ? body.methodId : active.methodId,
          messages: history,
        })
        writeJson(res, outcome.failure === null ? 200 : 502, {
          ok: outcome.failure === null,
          reply: outcome.reply,
          suggestion: outcome.suggestion,
          scope: outcome.scope,
          seen: outcome.seen,
          context: outcome.context ?? null,
          error: outcome.failure,
          usage: outcome.usage,
        })
      } catch (error) {
        logFailure('ai/chat', error)
        writeJson(res, 500, {
          ok: false,
          error: error?.message ?? String(error),
        })
      }
      return
    }
    if (suffix === '/recipes') {
      writeJson(res, 200, { ok: true, courses: COURSES, recommended: RECOMMENDED })
      return
    }
    if (suffix === '/recipe/pick') {
      const paraId = String(body.paraId ?? '')
      if (!/^P\d+$/i.test(paraId)) throw new HttpError(400, '需要 paraId')
      const picked = pickRecipe(active.root, {
        tag: typeof body.tag === 'string' ? body.tag : `v${Number(body.round) || 1}`,
        paraId,
      })
      writeJson(res, 200, {
        ok: true,
        recipe: picked.recipe,
        label: recipeLabel(picked.recipe),
        clause: recipeClause(picked.recipe, { autoScience: picked.autoScience === true }),
        reason: picked.reason,
        profile: picked.profile,
        autoScience: picked.autoScience === true,
      })
      return
    }
    if (suffix === '/detect/one') {
      const paraId = String(body.paraId ?? '')
      if (!/^P\d+$/i.test(paraId)) throw new HttpError(400, '需要 paraId')
      // 没有显式给文本时，用这一轮纸面上的当前文字（草稿优先，其次原文），
      // 这样"改完这段马上重检"不依赖先跑一轮 stage。
      let text = typeof body.text === 'string' ? body.text : ''
      if (text.trim().length === 0) {
        // 默认文本就是这张 stage（已含该轮 delta）；只有当作者在下一轮里继续改
        // （round > tag 的轮次）时，才把这一轮的 draft 增量叠上去。
        const rounds = listRounds(active.root).rounds
        const roundValue = Number(body.round)
        const round = Number.isInteger(roundValue) && roundValue >= 1
          ? roundValue
          : (rounds.length > 0 ? rounds[rounds.length - 1] : 1)
        const tagNumber = typeof body.tag === 'string' && /^v\d+$/.test(body.tag) ? Number(body.tag.slice(1)) : null
        if (tagNumber !== null && round > tagNumber) {
          const draft = readJsonSafe(join(active.root, '05_draft', `draft_v${round}.json`), null)
          const delta = draft?.delta ?? draft?.paras ?? null
          const edited = delta !== null && typeof delta === 'object' ? delta[paraId] : null
          if (typeof edited === 'string' && edited.trim().length > 0) text = edited
        }
      }
      try {
        const outcome = await detector.score({ paraId, tag: typeof body.tag === 'string' ? body.tag : undefined, text })
        state.detectLast = { paraId, at: Date.now(), fused: outcome?.score?.fused ?? null }
        writeJson(res, 200, { ok: true, ...outcome })
      } catch (error) {
        logFailure('detect/one', error)
        writeJson(res, 500, { ok: false, error: error?.message ?? String(error), worker: detector.status() })
      }
      return
    }
    if (suffix === '/review/recheck') {
      const roundValue = Number(body.round)
      if (!Number.isInteger(roundValue) || roundValue < 1 || roundValue > 99) throw new HttpError(400, '需要 1–99 的 round')
      const tag = typeof body.tag === 'string' && /^v\d+$/.test(body.tag) ? body.tag : `v${roundValue}`
      const planPath = join(active.root, '04_plan', `plan_v${Math.max(0, roundValue - 1)}.json`)
      const steps = [
        { args: ['stage', '--tag', tag] },
        { args: ['review', '--round', String(roundValue)] },
        { args: ['gate', '--round', String(roundValue), '--tag', tag], skip: !existsSync(planPath) },
      ]
      const started = startEngineChain('recheck', steps)
      if (!existsSync(planPath)) pushLine(`[跳过 gate] 缺 plan_v${Math.max(0, roundValue - 1)}.json，先跑处方`)
      writeJson(res, 200, { ok: true, started, tag })
      return
    }
    if (suffix === '/review/repair') {
      const roundValue = Number(body.round)
      if (!Number.isInteger(roundValue) || roundValue < 1 || roundValue > 99) throw new HttpError(400, '需要 1–99 的 round')
      if (state.repair !== null && state.repair.status === 'running') throw new HttpError(409, '一键修复正在跑，等它结束')
      if (state.engine.running) throw new HttpError(409, `引擎正在执行 ${state.engine.kind}，先停止它`)
      if (state.ai !== null && state.ai.status === 'running') throw new HttpError(409, 'AI 步骤正在执行，先停止它')
      if (!rootLooksValid(active.root)) throw new HttpError(400, `找不到引擎根目录：${active.root}`)
      const tag = typeof body.tag === 'string' && /^v\d+$/.test(body.tag) ? body.tag : `v${roundValue}`
      const maxParas = Number.isFinite(Number(body.maxParas)) ? Math.min(20, Math.max(1, Number(body.maxParas))) : 6
      state.repair = startRepairJob({
        ctx,
        settings: active,
        round: roundValue,
        tag,
        maxParas,
        log: pushLine,
      })
      writeJson(res, 200, { ok: true, repair: summarizeJob(state.repair) })
      return
    }
    if (suffix === '/ai/para/suggest' || suffix === '/ai/rewrite/one') {
      const paraId = String(body.paraId ?? '')
      if (paraId.length === 0) throw new HttpError(400, '需要 paraId')
      const roundValue = Number(body.round)
      const round = Number.isInteger(roundValue) && roundValue >= 1 ? roundValue : 1
      try {
        const outcome = await rewriteOne({
          ctx,
          settings: active,
          paraId,
          round,
          tag: typeof body.tag === 'string' ? body.tag : undefined,
          skillId: typeof body.skillId === 'string' ? body.skillId : active.skillId,
          methodId: typeof body.methodId === 'string' ? body.methodId : active.methodId,
          instruction: String(body.instruction ?? ''),
          recipe: normalizeRecipe(body.recipe),
        })
        if (outcome.ok === true) {
          logAttempt({
            paraId,
            round,
            skill: outcome.skill?.id,
            method: outcome.method?.id,
            similarity: outcome.similarity,
            state: outcome.state,
            fidelityOk: outcome.fidelity?.ok,
            attempt: outcome.attempt,
          })
        }
        writeJson(res, outcome.ok === true ? 200 : 422, outcome)
      } catch (error) {
        logFailure('ai/rewrite/one', error)
        writeJson(res, 500, { ok: false, error: error?.message ?? String(error) })
      }
      return
    }
    if (suffix === '/ai/rewrite/targets') {
      const roundValue = Number(body.round)
      const round = Number.isInteger(roundValue) && roundValue >= 1 ? roundValue : 1
      const scope = body.scope === 'doc' ? 'doc' : body.scope === 'multi' ? 'multi' : 'single'
      const payload = rewriteTargets({
        root: active.root,
        round,
        tag: typeof body.tag === 'string' ? body.tag : undefined,
        scope,
        paraIds: Array.isArray(body.paraIds) ? body.paraIds.map(String) : [],
        limit: Number.isFinite(Number(body.limit)) ? Number(body.limit) : active.rewriteLimit,
        floor: Number.isFinite(Number(body.floor)) ? Number(body.floor) : 0,
        includeAbstract: active.includeAbstract === true,
      })
      writeJson(res, payload.ok === true ? 200 : 404, payload)
      return
    }
    if (suffix === '/ai/rewrite/apply') {
      const roundValue = Number(body.round)
      if (!Number.isInteger(roundValue) || roundValue < 1 || roundValue > 99) throw new HttpError(400, '需要 1–99 的 round')
      const items = Array.isArray(body.items)
        ? body.items
            .filter((item) => item !== null && typeof item === 'object' && typeof item.paraId === 'string')
            .slice(0, 200)
        : []
      if (items.length === 0) throw new HttpError(400, '需要 items 数组（每项 paraId + text，或 paraId + parts/insert）')
      const outcome = applyRewrites({ root: active.root, round: roundValue, items })
      writeJson(res, 200, { ok: true, ...outcome })
      return
    }
    if (suffix === '/ai/rewrite/intent') {
      const text = String(body.text ?? '').trim()
      if (text.length === 0) throw new HttpError(400, '需要一句话指令')
      const intent = await rewriteIntent({ ctx, settings: active, text, state: body.state ?? {} })
      writeJson(res, 200, { ok: true, ...intent })
      return
    }
    if (suffix === '/para/edit') {
      const paraId = String(body.paraId ?? '')
      const text = String(body.text ?? '')
      const roundValue = Number(body.round)
      if (paraId.length === 0) throw new HttpError(400, '需要 paraId')
      if (!Number.isInteger(roundValue) || roundValue < 1 || roundValue > 99) throw new HttpError(400, '需要 1–99 的 round')
      // A heading is structural evidence: `review` compares the heading sequence
      // before and after, so a hand-edited title flips `headings_untouched` to
      // false and the whole round fails a check nobody asked for.
      const paragraph = readParagraphs(active.root).get(paraId)
      if (paragraph === undefined) throw new HttpError(404, `这一篇里没有段落 ${paraId}`)
      if (paragraph.kind === 'heading') throw new HttpError(400, '标题段不在可编辑范围：结构校验会因为标题变动判失败')
      if (text.trim().length === 0) throw new HttpError(400, '不能把这一段清空；要恢复原文请用「撤销这一段」')
      const before = currentText({ root: active.root, paraId, round: roundValue })
      if (text === before) {
        writeJson(res, 200, { ok: true, unchanged: true, changed: [] })
        return
      }
      const outcome = writeDraftEntry({
        root: active.root,
        round: roundValue,
        paraId,
        text,
        state: 'MANUAL',
        reason: `作者在纸面上直接编辑（${before.length}→${text.length} 字）`,
        extra: { source: 'manual', charsBefore: before.length, charsAfter: text.length },
      })
      writeJson(res, 200, { ok: true, ...outcome })
      return
    }
    if (suffix === '/para/revert') {
      const paraId = String(body.paraId ?? '')
      const roundValue = Number(body.round)
      if (paraId.length === 0) throw new HttpError(400, '需要 paraId')
      if (!Number.isInteger(roundValue) || roundValue < 1 || roundValue > 99) throw new HttpError(400, '需要 1–99 的 round')
      const outcome = removeDraftEntry({ root: active.root, round: roundValue, paraId })
      writeJson(res, 200, { ok: true, ...outcome })
      return
    }
    if (suffix === '/ai/para/apply') {
      const paraId = String(body.paraId ?? '')
      const text = String(body.text ?? '')
      const roundValue = Number(body.round)
      if (paraId.length === 0 || text.trim().length === 0) throw new HttpError(400, '需要 paraId 与 text')
      if (!Number.isInteger(roundValue) || roundValue < 1 || roundValue > 99) throw new HttpError(400, '需要 1–99 的 round')
      const outcome = acceptRewrite({
        root: active.root,
        round: roundValue,
        paraId,
        text,
        state: typeof body.state === 'string' ? body.state : undefined,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      })
      writeJson(res, 200, { ok: true, ...outcome })
      return
    }
    if (suffix === '/overrides') {
      const paraId = String(body.paraId ?? '')
      if (paraId.length === 0) throw new HttpError(400, '需要 paraId')
      const patch = {}
      if (body.locked !== undefined) patch.locked = body.locked === true
      if (body.instruction !== undefined) patch.instruction = body.instruction === null ? null : String(body.instruction)
      const items = writeOverride(paraId, patch)
      writeJson(res, 200, { ok: true, items })
      return
    }
    if (suffix === '/ai/summary') {
      const tag = String(body.tag ?? latestTag(active.root))
      const report = buildReport(active.root, tag)
      if (report === null) throw new HttpError(404, `没有 ${tag} 的报告`)
      const digest = await runSummary({ ctx, settings: active, report })
      writeJson(res, 200, { ok: digest.failure === null, text: digest.text, error: digest.failure })
      return
    }
    if (suffix === '/purge') {
      if (state.engine.running) throw new HttpError(409, `引擎正在执行 ${state.engine.kind}，先等它结束再清历史`)
      const scopes = body.scopes !== null && typeof body.scopes === 'object' ? body.scopes : { archives: true, logs: true, uploads: true, intermediate: false }
      const outcome = purgeHistory(active.root, {
        archives: scopes.archives === true,
        logs: scopes.logs === true,
        uploads: scopes.uploads === true,
        intermediate: scopes.intermediate === true,
      })
      state.layout = { key: null, payload: null, running: null }
      writeJson(res, 200, { ok: true, ...outcome })
      return
    }
    if (suffix === '/env/bootstrap') {
      const job = startBootstrap(active, body)
      writeJson(res, 202, { ok: true, bootstrap: job })
      return
    }
    if (suffix === '/settings') {
      const patch = {}
      if (typeof body.root === 'string' && body.root.trim().length > 0) patch.root = body.root.trim()
      if (typeof body.python === 'string' && body.python.trim().length > 0) patch.python = body.python.trim()
      if (typeof body.provider === 'string') patch.provider = body.provider
      if (typeof body.model === 'string') patch.model = body.model
      if (typeof body.skillId === 'string' && body.skillId.length > 0) patch.skillId = body.skillId
      if (typeof body.methodId === 'string' && body.methodId.length > 0) patch.methodId = body.methodId
      if (body.temperature !== undefined) patch.temperature = Number(body.temperature)
      if (body.maxTokens !== undefined) patch.maxTokens = Number(body.maxTokens)
      if (body.concurrency !== undefined) patch.concurrency = Number(body.concurrency)
      if (body.maxParasPerPass !== undefined) patch.maxParasPerPass = Number(body.maxParasPerPass)
      if (body.rewriteLimit !== undefined) patch.rewriteLimit = Number(body.rewriteLimit)
      if (body.includeAbstract !== undefined) patch.includeAbstract = body.includeAbstract === true
      writeRuntimeSettings(patch)
      state.env = { at: 0, value: null, probing: false }
      writeJson(res, 200, { ok: true, settings: settings() })
      return
    }
    writeJson(res, 404, { ok: false, error: `未知的接口：${suffix}` })
  }
}

/**
 * Reduce a job record to the fields the page polls.
 * @param {Record<string, any>} job - job record.
 * @returns {Record<string, any>} snapshot.
 */
function summarizeJob(job) {
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    step: job.step,
    total: job.total,
    done: job.done,
    failed: job.failed,
    round: job.round ?? null,
    route: job.route ?? null,
    current: job.current,
    error: job.error,
    usage: job.usage,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    items: Array.isArray(job.items) ? job.items.slice(-24) : [],
    plan: Array.isArray(job.plan) ? job.plan : null,
    engine: job.engine ?? null,
    gateNote: job.gateNote ?? null,
    result: job.result ?? null,
  }
}

/**
 * Latest report tag on disk.
 * @param {string} root - SOP root.
 * @returns {string} tag, defaulting to `v0`.
 */
function latestTag(root) {
  const tags = listTags(root)
  return tags.length === 0 ? 'v0' : tags[tags.length - 1]
}

/**
 * Same-origin guard for a cookie-less local API.
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {boolean} whether the request may proceed.
 */
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      return new URL(origin).host === req.headers.host
    } catch {
      return false
    }
  }
  return true
}

/**
 * Read a JSON request body with a byte cap.
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<Record<string, any>>} parsed body.
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, '请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed !== null && typeof parsed === 'object' ? parsed : {})
      } catch {
        reject(new HttpError(400, '请求体不是合法 JSON'))
      }
    })
    req.on('error', (error) => reject(error))
  })
}

/**
 * Write a JSON response.
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} status - status code.
 * @param {unknown} payload - body.
 */
function writeJson(res, status, payload) {
  if (res.writableEnded) return
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/**
 * Clamp a query parameter to an integer.
 * @param {unknown} value - raw value.
 * @param {number} min - lower bound.
 * @param {number} max - upper bound.
 * @param {number} fallback - default.
 * @returns {number} integer.
 */
function clampNumber(value, min, max, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, Math.round(numeric)))
}

/**
 * Content type for a download.
 * @param {string} filename - file name.
 * @returns {string} media type.
 */
function mimeOf(filename) {
  const lower = filename.toLowerCase()
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  if (lower.endsWith('.zip')) return 'application/zip'
  if (lower.endsWith('.md')) return 'text/markdown; charset=utf-8'
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8'
  if (lower.endsWith('.csv')) return 'text/csv; charset=utf-8'
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.txt') || lower.endsWith('.log')) return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}