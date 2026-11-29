/**
 * Draft file surgery.
 *
 * `05_draft/draft_vN.json` is the engine's contract with the rest of the SOP:
 * `sop.py stage|review|gate` reads `paras`/`delta`/`states`/`changed` and nothing
 * else. Every write in this plugin — a batch pass, an accepted candidate, or a
 * sentence the author typed straight into the paper — has to land in that same
 * shape, otherwise the deterministic half of the pipeline stops agreeing with
 * the page. This module is the only writer.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDraft, readJsonSafe } from './engine.js'

/**
 * Absolute path of one round's draft file.
 * @param {string} root - SOP root.
 * @param {number} round - round index.
 * @returns {string} path.
 */
export function draftPath(root, round) {
  return join(root, '05_draft', `draft_v${round}.json`)
}

/**
 * A blank draft skeleton with every field the engine expects.
 * @param {{ root: string, round: number }} options - round facts.
 * @returns {Record<string, any>} draft document.
 */
function blankDraft({ root, round }) {
  const inputHash = readJsonSafe(join(root, '00_config', 'state.json'), {})?.input_sha256 ?? ''
  return {
    round,
    plan_round: round - 1,
    base_tag: `v${round - 1}`,
    tag: `v${round}`,
    created_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
    editor: 'dsh-sop-aigc/manual',
    input_hash: inputHash,
    run_id: inputHash.length >= 16 ? `${inputHash.slice(0, 16)}-r${round}` : `sop-aigc-r${round}`,
    paras: {},
    delta: {},
    changed: [],
    states: {},
    unresolved: [],
    executions: [],
    restored_paras: [],
    structure: { split: {}, insert: [], merge: [] },
  }
}

/**
 * Write a structural rewrite of one paragraph: split into parts, optionally
 * insert an explanatory paragraph after the last part.
 *
 * The engine (`stage_eval.materialize`) reads exactly this shape:
 * `structure.split[pid] = [part1, part2]`, `structure.insert[{after, text}]`.
 * The paragraph's plain delta is removed so the two paths cannot disagree.
 * @param {object} options - write options.
 * @returns {{ file: string, round: number, changed: string[] }} summary.
 */
export function writeDraftStructure({ root, round, paraId, parts, insert, reason, extra }) {
  const path = draftPath(root, round)
  const existing = readJsonSafe(path, null)
  const base = existing !== null && typeof existing === 'object' ? existing : blankDraft({ root, round })
  const structure = {
    split: { ...(base.structure?.split ?? {}) },
    insert: Array.isArray(base.structure?.insert) ? base.structure.insert.filter((op) => op?.after !== paraId) : [],
    merge: Array.isArray(base.structure?.merge) ? base.structure.merge : [],
  }
  structure.split[paraId] = parts.map(String)
  if (typeof insert === 'string' && insert.trim().length > 0) {
    structure.insert.push({ after: paraId, text: insert.trim() })
  }
  const paras = { ...(base.paras ?? {}) }
  const delta = { ...(base.delta ?? base.paras ?? {}) }
  delete paras[paraId]
  delete delta[paraId]
  const states = { ...(base.states ?? {}) }
  states[paraId] = {
    state: 'MANUAL',
    changed: true,
    structural: true,
    parts: parts.length,
    inserted: structure.insert.some((op) => op.after === paraId),
    reason: reason ?? '结构改写：拆段 / 段间插解释（数字与引文不动）',
    acceptedAt: new Date().toISOString(),
    ...(extra ?? {}),
  }
  const changed = [...new Set([...(base.changed ?? []), paraId])].sort()
  const next = { ...base, paras, delta, states, structure, changed, accepted_at: new Date().toISOString() }
  mkdirSync(join(root, '05_draft'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return { file: path, round, changed }
}

/**
 * Write one paragraph into a round draft, creating the draft when the batch pass
 * has not produced one yet.
 * @param {object} options - write options.
 * @param {string} options.root - SOP root.
 * @param {number} options.round - round index.
 * @param {string} options.paraId - paragraph id.
 * @param {string} options.text - the paragraph's new text.
 * @param {string} [options.state] - verification state.
 * @param {string} [options.reason] - why it changed, shown on the page.
 * @param {Record<string, unknown>} [options.extra] - metadata merged into `states[paraId]`.
 * @returns {{ file: string, round: number, changed: string[], state: Record<string, any> }} summary.
 */
export function writeDraftEntry({ root, round, paraId, text, state, reason, extra }) {
  const path = draftPath(root, round)
  const existing = readJsonSafe(path, null)
  const base = existing !== null && typeof existing === 'object' ? existing : blankDraft({ root, round })
  const paras = { ...(base.paras ?? {}) }
  const delta = { ...(base.delta ?? base.paras ?? {}) }
  const states = { ...(base.states ?? {}) }
  paras[paraId] = text
  delta[paraId] = text
  // 整段文本改写与结构改写互斥：同一段不能既在 structure.split 里又在 delta 里，
  // 否则舞台会拿旧的结构切新文本。
  let structure = base.structure
  if (structure !== null && structure !== undefined) {
    const split = { ...(structure.split ?? {}) }
    delete split[paraId]
    const inserts = Array.isArray(structure.insert) ? structure.insert.filter((op) => op?.after !== paraId) : []
    structure = { split, insert: inserts, merge: Array.isArray(structure.merge) ? structure.merge : [] }
  }
  const entry = {
    state: state ?? 'VERIFIED',
    changed: true,
    reason: reason ?? '作者采纳的改写',
    acceptedAt: new Date().toISOString(),
    ...(extra ?? {}),
  }
  states[paraId] = entry
  const changed = [...new Set([...(base.changed ?? []), paraId])].sort()
  const unresolved = (Array.isArray(base.unresolved) ? base.unresolved : [])
    .filter((item) => item?.para_id !== paraId)
  const next = {
    ...base,
    paras,
    delta,
    states,
    changed,
    unresolved,
    ...(structure === undefined ? {} : { structure }),
    accepted_at: new Date().toISOString(),
  }
  mkdirSync(join(root, '05_draft'), { recursive: true })
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return { file: path, round, changed, state: entry }
}

/**
 * Drop one paragraph from a round draft, restoring the original text.
 * @param {{ root: string, round: number, paraId: string }} options - removal facts.
 * @returns {{ file: string, round: number, changed: string[], removed: boolean }} summary.
 */
export function removeDraftEntry({ root, round, paraId }) {
  const path = draftPath(root, round)
  if (!existsSync(path)) return { file: path, round, changed: [], removed: false }
  const base = readJsonSafe(path, null)
  if (base === null || typeof base !== 'object') return { file: path, round, changed: [], removed: false }
  const paras = { ...(base.paras ?? {}) }
  const delta = { ...(base.delta ?? {}) }
  const states = { ...(base.states ?? {}) }
  const removed = paras[paraId] !== undefined || delta[paraId] !== undefined
  delete paras[paraId]
  delete delta[paraId]
  delete states[paraId]
  const changed = (Array.isArray(base.changed) ? base.changed : []).filter((id) => id !== paraId)
  const next = { ...base, paras, delta, states, changed, restored_at: new Date().toISOString() }
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return { file: path, round, changed, removed }
}

/**
 * The current text of one paragraph: the round draft when it has one, else the
 * original from the paragraph table.
 * @param {{ root: string, paraId: string, round?: number }} options - lookup facts.
 * @returns {string} current text, empty when the paragraph is unknown.
 */
export function currentText({ root, paraId, round }) {
  if (Number.isInteger(round)) {
    const draft = buildDraft(root, round)
    const value = draft?.paras?.[paraId]
    if (typeof value === 'string' && value.length > 0) return value
  }
  const paras = readJsonSafe(join(root, '01_input', 'paras.json'), { paras: [] })
  const list = Array.isArray(paras?.paras) ? paras.paras : []
  const found = list.find((item) => item?.para_id === paraId)
  return typeof found?.text === 'string' ? found.text : ''
}