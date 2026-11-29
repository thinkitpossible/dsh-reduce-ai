/**
 * Single-paragraph re-detection worker.
 *
 * The paper page lets the reader rewrite one paragraph and immediately ask the
 * four signals what it now scores. Starting a fresh Python process per click
 * would reload three transformer models every time (~40 s), so the bridge keeps
 * one `tools/detect_one.py --serve` child alive, speaks JSON lines with it, and
 * lets it exit after a idle period so the GPU is not held forever.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** How long one paragraph may take before the bridge gives up on it. */
const REQUEST_TIMEOUT_MS = 240 * 1000

/** How long the first request may wait for model loading. */
const READY_TIMEOUT_MS = 300 * 1000

/** How long the worker stays warm without requests. */
const DEFAULT_IDLE_MS = 20 * 60 * 1000

/**
 * Create the worker bridge for one engine root.
 * @param {{ getPython: () => string, getRoot: () => string, idleMs?: number }} options - resolvers.
 * @returns {{ score: (request: object) => Promise<object>, status: () => object, stop: () => void, dispose: () => void }} bridge.
 */
export function createDetectWorker({ getPython, getRoot, idleMs = DEFAULT_IDLE_MS }) {
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null
  let buffer = ''
  let ready = false
  let readyInfo = null
  let readyResolve = null
  let readyReject = null
  let seq = 0
  let idleTimer = null
  let lastError = ''
  let stderrTail = ''
  let calls = 0
  const pending = new Map()

  const clearIdle = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  const armIdle = () => {
    clearIdle()
    if (idleMs > 0) idleTimer = setTimeout(() => stop(), idleMs)
    if (idleTimer !== null && typeof idleTimer.unref === 'function') idleTimer.unref()
  }

  const settleReady = (error) => {
    if (readyOrError(error)) return
    if (error !== null) {
      const reject = readyReject
      readyReject = null
      readyResolve = null
      if (reject !== null) reject(error)
      return
    }
    const resolve = readyResolve
    readyReject = null
    readyResolve = null
    if (resolve !== null) resolve(readyInfo)
  }

  /** @returns {boolean} whether the ready promise was still pending. */
  function readyOrError(error) {
    if (error === null) {
      ready = true
      return readyResolve === null
    }
    ready = false
    return readyReject === null
  }

  const failAll = (message) => {
    for (const [, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error(message))
    }
    pending.clear()
  }

  /**
   * Consume one JSON line from the worker.
   * @param {string} line - one line of stdout.
   * @returns {void}
   */
  const onLine = (line) => {
    let payload = null
    try {
      payload = JSON.parse(line)
    } catch {
      return
    }
    if (payload === null || typeof payload !== 'object') return
    if (payload.ready === true && payload.id === undefined) {
      readyInfo = payload
      settleReady(null)
      return
    }
    const id = payload.id
    const entry = id === undefined ? null : pending.get(id)
    if (entry === null || entry === undefined) return
    pending.delete(id)
    clearTimeout(entry.timer)
    if (payload.ok === true) entry.resolve(payload)
    else entry.reject(new Error(payload.error ?? '单段复检失败'))
  }

  const stop = () => {
    clearIdle()
    if (child !== null) {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      child = null
    }
    ready = false
    readyInfo = null
    failAll(lastError.length > 0 ? lastError : '单段复检进程已停止')
  }

  /**
   * Start the worker if it is not running.
   * @returns {Promise<void>} settles when the models are loaded.
   */
  const start = () => {
    if (child !== null && ready) return Promise.resolve()
    if (child !== null) {
      return new Promise((resolve, reject) => {
        const wait = setTimeout(() => reject(new Error(readyInfo === null ? '单段复检模型仍在加载' : '等待超时')), READY_TIMEOUT_MS)
        const check = () => {
          if (ready) {
            clearTimeout(wait)
            resolve()
            return
          }
          if (child === null) {
            clearTimeout(wait)
            reject(new Error(lastError.length > 0 ? lastError : '单段复检进程已退出'))
            return
          }
          setTimeout(check, 200)
        }
        setTimeout(check, 200)
      })
    }
    const python = getPython()
    const root = getRoot()
    const script = join(root, 'tools', 'detect_one.py')
    if (!existsSync(script)) {
      return Promise.reject(new Error(`引擎缺少单段复检脚本：${script}`))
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
    ready = false
    buffer = ''
    const promise = new Promise((resolve, reject) => {
      readyResolve = resolve
      readyReject = reject
    })
    try {
      child = spawn(python, [script, '--serve'], {
        cwd: root,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      child = null
      lastError = `无法启动解释器 ${python}：${error.message}`
      settleReady(new Error(lastError))
      return promise
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      buffer += chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line.length > 0) onLine(line)
        index = buffer.indexOf('\n')
      }
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk).trim()
      // NumPy/OpenMP 的启动噪声不是失败信号：只在进程真的退出时才算错误。
      if (text.length > 0) stderrTail = text.split('\n').slice(-3).join(' ')
    })
    child.on('exit', (code) => {
      child = null
      ready = false
      const message = code === 0 ? '单段复检进程结束' : `单段复检进程退出（code ${code}）：${stderrTail}`
      if (code !== 0) lastError = message
      settleReady(new Error(message))
      failAll(message)
    })
    const timer = setTimeout(() => {
      if (!ready) {
        lastError = '模型加载超时（300 秒）'
        settleReady(new Error(lastError))
      }
    }, READY_TIMEOUT_MS)
    if (typeof timer.unref === 'function') timer.unref()
    return promise
  }

  /**
   * Score one paragraph through all four signals.
   * @param {{ paraId: string, tag?: string, text?: string }} request - paragraph facts.
   * @returns {Promise<Record<string, any>>} worker response.
   */
  const score = async (request) => {
    if (typeof request?.paraId !== 'string' || request.paraId.length === 0) {
      throw new Error('需要 paraId')
    }
    await start()
    const id = (seq += 1)
    const payload = { id, paraId: request.paraId }
    if (typeof request.tag === 'string' && request.tag.length > 0) payload.tag = request.tag
    if (typeof request.text === 'string' && request.text.trim().length > 0) payload.text = request.text
    const target = child
    if (target === null || target.stdin === null) throw new Error('单段复检进程不可用')
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`单段复检超时（${Math.round(REQUEST_TIMEOUT_MS / 1000)} 秒）`))
      }, REQUEST_TIMEOUT_MS)
      pending.set(id, { resolve, reject, timer })
    })
    target.stdin.write(`${JSON.stringify(payload)}\n`, 'utf8')
    calls += 1
    armIdle()
    return result
  }

  /**
   * Current worker facts for the page.
   * @returns {Record<string, any>} status payload.
   */
  const status = () => ({
    running: child !== null,
    ready,
    warmSeconds: readyInfo?.warm_seconds ?? null,
    device: readyInfo?.device ?? null,
    calls,
    pending: pending.size,
    lastError,
  })

  return { score, status, stop, dispose: stop }
}