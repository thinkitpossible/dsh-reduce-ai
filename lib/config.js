/**
 * Configuration resolution for `dsh-sop-aigc`.
 *
 * Three layers, lowest first: built-in defaults, the loader row config from
 * `cordis.patch.yml`, and the runtime file the plugin page writes when the user
 * picks a different SOP root, interpreter, or model. The runtime file lives in
 * `.runtime/` beside the package so a reinstall of the row config never erases
 * the user's choice.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRewriteSkill } from './skills.js'
import { resolveInterpreter } from './python.js'

/** Package root directory. */
export const PKG_DIR = dirname(dirname(fileURLToPath(import.meta.url)))

/** Where the plugin keeps mutable state that is not part of the package. */
export const RUNTIME_DIR = join(PKG_DIR, '.runtime')

const SETTINGS_FILE = join(RUNTIME_DIR, 'settings.json')

/** Built-in defaults; the shipped patch carries the same values. */
export const DEFAULTS = {
  /**
   * SOP engine root that owns `sop.py` and the `00_config` … `09_acceptance` tree.
   * Defaults to the bundled `engine/` copy so a plain `git clone` works out of the
   * box; the settings page can still rewrite it to any external root.
   */
  root: 'engine',
  /** 64-bit interpreter the engine asserts on; a bare `python` is upgraded to a real 64-bit path. */
  python: 'python',
  /** HTTP prefix the Client module calls. */
  apiPrefix: '/sop-aigc/api',
  /** Selected route for generation steps; empty means "first advertised model". */
  provider: '',
  model: '',
  /** Sampling for rewriting steps. */
  temperature: 0.35,
  /** Output cap per model call. */
  maxTokens: 2400,
  /** Upper bound of paragraphs one AI rewriting pass may touch. */
  maxParasPerPass: 80,
  /** Model calls kept in flight during a rewriting pass. */
  concurrency: 2,
  /** Gate pass line used by the page's progress hints (2026-11-29: 0.25). */
  passLine: 0.25,
  /** Whether the abstract counts as body text when the page scopes the document. */
  includeAbstract: false,
  /** Rewrite skill the console starts with. */
  skillId: 'polish-academic-zh',
  /** Rewrite method (how far one paragraph may move). */
  methodId: 'rewrite',
  /** Paragraph cap for one document-scope rewriting queue. */
  rewriteLimit: 40,
}

/**
 * Read the runtime settings file, ignoring a missing or malformed one.
 * @returns {Record<string, unknown>} stored keys, possibly empty.
 */
function readRuntimeSettings() {
  try {
    const raw = readFileSync(SETTINGS_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Resolve effective settings.
 * @param {Record<string, unknown>} rowConfig - loader row config.
 * @returns {typeof DEFAULTS & { root: string, python: string }} effective values.
 */
export function resolveSettings(rowConfig = {}) {
  const merged = { ...DEFAULTS }
  for (const layer of [rowConfig, readRuntimeSettings()]) {
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined || value === null || value === '') continue
      merged[key] = value
    }
  }
  // A relative root is resolved against the package directory, so a checkout works
  // from any working directory; an absolute root is used as given.
  merged.root = resolve(PKG_DIR, String(merged.root))
  // A fresh install usually has `python` on PATH, and on Windows that is often a
  // 32-bit build the engine refuses. Probe once and hand every caller a real path.
  merged.python = resolveInterpreter(merged.python)
  merged.apiPrefix = String(merged.apiPrefix).replace(/\/+$/, '')
  if (!merged.apiPrefix.startsWith('/')) merged.apiPrefix = `/${merged.apiPrefix}`
  merged.maxParasPerPass = clampInt(merged.maxParasPerPass, 1, 400, DEFAULTS.maxParasPerPass)
  merged.concurrency = clampInt(merged.concurrency, 1, 6, DEFAULTS.concurrency)
  merged.maxTokens = clampInt(merged.maxTokens, 256, 32000, DEFAULTS.maxTokens)
  merged.rewriteLimit = clampInt(merged.rewriteLimit, 1, 200, DEFAULTS.rewriteLimit)
  merged.skillId = String(merged.skillId ?? DEFAULTS.skillId)
  // A review skill inspects a rewrite; it never styles one. Normalise a leftover
  // selection back to the default so the batch pass cannot inherit it.
  if (!isRewriteSkill(merged.skillId)) merged.skillId = DEFAULTS.skillId
  merged.methodId = String(merged.methodId ?? DEFAULTS.methodId)
  const temperature = Number(merged.temperature)
  merged.temperature = Number.isFinite(temperature) ? Math.min(2, Math.max(0, temperature)) : DEFAULTS.temperature
  merged.includeAbstract = merged.includeAbstract === true
  return merged
}

/**
 * Persist a partial settings update.
 * @param {Record<string, unknown>} patch - keys to store.
 * @returns {Record<string, unknown>} stored settings after the write.
 */
export function writeRuntimeSettings(patch) {
  const next = { ...readRuntimeSettings() }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) continue
    next[key] = value
  }
  mkdirSync(RUNTIME_DIR, { recursive: true })
  writeFileSync(SETTINGS_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

/**
 * Clamp an integer option.
 * @param {unknown} value - candidate.
 * @param {number} min - lower bound.
 * @param {number} max - upper bound.
 * @param {number} fallback - value when the candidate is not a number.
 * @returns {number} clamped integer.
 */
function clampInt(value, min, max, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(max, Math.max(min, Math.round(numeric)))
}

/**
 * Whether the SOP engine root looks usable.
 * @param {string} root - candidate root.
 * @returns {boolean} true when `sop.py` exists there.
 */
export function rootLooksValid(root) {
  return existsSync(join(root, 'sop.py'))
}