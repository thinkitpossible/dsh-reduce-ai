/**
 * Read-only projection over the SOP engine's artifact tree.
 *
 * The page never parses engine internals itself: every payload below is a
 * deliberately narrowed view, because the raw files are large (a single report
 * is ~450 KB and a scoring channel ~7 MB) and the browser only needs the
 * paragraph rows, the metrics, and the artifact index.
 */
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, relative, resolve, sep } from 'node:path'

/**
 * Read and parse one JSON file.
 * @param {string} path - absolute path.
 * @param {unknown} fallback - value used when the file is missing or malformed.
 * @returns {any} parsed value or the fallback.
 */
export function readJsonSafe(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

/**
 * Last lines of a text file.
 * @param {string} path - absolute path.
 * @param {number} count - number of trailing lines.
 * @returns {string[]} lines, oldest first.
 */
export function tailLines(path, count) {
  try {
    const text = readFileSync(path, 'utf8')
    const lines = text.split(/\r?\n/)
    return lines.slice(Math.max(0, lines.length - count - 1), lines.length - 1)
  } catch {
    return []
  }
}

/**
 * Input dossier for the currently sealed article.
 * @param {string} root - SOP root.
 * @returns {Record<string, any>} input facts.
 */
export function readInput(root) {
  const upload = readJsonSafe(join(root, '00_config', 'upload.json'), {})
  const paras = readJsonSafe(join(root, '01_input', 'paras.json'), null)
  const source = join(root, '01_input', 'source.docx')
  const base = paras !== null && typeof paras === 'object' ? paras : {}
  return {
    ...(upload !== null && typeof upload === 'object' ? upload : {}),
    present: existsSync(source),
    bytes: existsSync(source) ? statSync(source).size : 0,
    sealed: upload !== null && typeof upload === 'object' && Object.keys(upload).length > 0,
    paragraphsTotal: base.paragraphs_total ?? null,
    paragraphsNonempty: base.paragraphs_nonempty ?? null,
    paragraphsBody: base.paragraphs_body ?? null,
    chars: base.chars ?? null,
    parsed: paras !== null,
  }
}

/**
 * Shared run state written by the engine state machine.
 * @param {string} root - SOP root.
 * @returns {Record<string, any>} state document.
 */
export function readState(root) {
  const state = readJsonSafe(join(root, '00_config', 'state.json'), {})
  return state !== null && typeof state === 'object' ? state : {}
}

/**
 * Paragraph table keyed by id, for pages that need the original text.
 * @param {string} root - SOP root.
 * @returns {Map<string, Record<string, any>>} id to paragraph.
 */
export function readParagraphs(root) {
  const paras = readJsonSafe(join(root, '01_input', 'paras.json'), { paras: [] })
  const list = Array.isArray(paras?.paras) ? paras.paras : []
  const map = new Map()
  for (const item of list) {
    if (item !== null && typeof item === 'object' && typeof item.para_id === 'string') map.set(item.para_id, item)
  }
  return map
}

/** Bands the report uses, in ascending risk. `人类` is the below-threshold band. */
const BAND_ORDER = ['人类', '低', '灰区', '高风险', 'R6']

/**
 * Find one artifact in the newest run archive that carries it.
 * @param {string} root - SOP root.
 * @param {string} rel - root-relative path such as `07_gate/gate_round1.json`.
 * @returns {string | null} absolute path of the newest match.
 */
export function findInArchives(root, rel) {
  for (const directory of archiveDirs(root)) {
    const candidate = join(directory.absolute, rel)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Run archives under `runs/`, newest first.
 * @param {string} root - SOP root.
 * @returns {Array<{ name: string, absolute: string }>} archives.
 */
function archiveDirs(root) {
  const base = join(root, 'runs')
  if (!existsSync(base)) return []
  let entries
  try {
    entries = readdirSync(base, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const absolute = join(base, entry.name)
      let mtime = 0
      try {
        mtime = statSync(absolute).mtimeMs
      } catch {
        mtime = 0
      }
      return { name: entry.name, absolute, mtime }
    })
    .sort((a, b) => b.mtime - a.mtime)
}

/**
 * Read a JSON artifact from the live tree, falling back to the newest archive.
 * @param {string} root - SOP root.
 * @param {string} rel - root-relative path.
 * @param {unknown} fallback - value when neither exists.
 * @returns {{ data: any, source: 'live' | 'archive' | 'missing' }} located value.
 */
export function readJsonLocated(root, rel, fallback = null) {
  const live = join(root, rel)
  if (existsSync(live)) {
    const data = readJsonSafe(live, undefined)
    if (data !== undefined) return { data, source: 'live' }
  }
  const archived = findInArchives(root, rel)
  if (archived !== null) {
    const data = readJsonSafe(archived, undefined)
    if (data !== undefined) return { data, source: 'archive' }
  }
  return { data: fallback, source: 'missing' }
}

/**
 * Narrow one report row to the fields the detection page renders.
 * @param {Record<string, any>} row - raw row.
 * @returns {Record<string, any>} display row.
 */
function narrowRow(row) {
  return {
    id: row.para_id,
    text: typeof row.text === 'string' ? row.text : '',
    chars: row.chars ?? (typeof row.text === 'string' ? row.text.length : 0),
    fused: num(row.fused),
    band: row.band ?? '未知',
    d1: num(row.d1),
    d1Raw: num(row.d1_raw),
    d2: num(row.d2),
    d2a: num(row.d2a),
    d2b: num(row.d2b),
    d3: num(row.d3),
    d3Ppl: num(row.d3_ppl),
    d3Top10: num(row.d3_top10),
    d2Disagree: num(row.d2_disagree),
    disagree: num(row.disagree),
    primaryHit: row.primary_hit ?? '',
    hits: Array.isArray(row.d1_hits)
      ? row.d1_hits.map((hit) => ({
          dim: hit.dim,
          value: num(hit.value),
          evidence: hit.evidence ?? '',
          weight: num(hit.weight),
        }))
      : [],
    sentences: Array.isArray(row.top_sentences)
      ? row.top_sentences
          .filter((sentence) => typeof sentence?.text === 'string')
          .map((sentence) => ({ text: sentence.text, p: num(sentence.p) }))
      : [],
    protected: row.protected === true,
    skip: row.skip === true,
    r6: row.r6 === true,
    r6Reason: row.r6_reason ?? null,
    group: row.scoring_group ?? row.para_id,
  }
}

/**
 * Coerce a value to a finite number or null.
 * @param {unknown} value - candidate.
 * @returns {number | null} number or null.
 */
function num(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

/**
 * Detection report payload.
 * @param {string} root - SOP root.
 * @param {string} tag - stage tag such as `v0`.
 * @returns {Record<string, any> | null} payload, or null when the report is absent.
 */
export function buildReport(root, tag) {
  const report = readJsonSafe(join(root, '03_report', `report_${tag}.json`), null)
  if (report === null || typeof report !== 'object') return null
  const rows = Array.isArray(report.rows) ? report.rows.map(narrowRow) : []
  const bands = Object.fromEntries(BAND_ORDER.map((band) => [band, 0]))
  for (const row of rows) bands[row.band] = (bands[row.band] ?? 0) + 1
  const scored = rows.filter((row) => row.fused !== null && !row.skip)
  const aiMin = Number(report.thresholds?.ai_min ?? 0.55)
  return {
    tag: report.tag ?? tag,
    runId: report.run_id ?? null,
    generatedAt: report.generated_at ?? null,
    source: report.source ?? null,
    chars: report.chars ?? null,
    judgeableChars: report.judgeable_chars ?? null,
    paragraphsTotal: report.paragraphs_total ?? null,
    paragraphsBody: report.paragraphs_body ?? null,
    metrics: report.metrics ?? {},
    thresholds: report.thresholds ?? {},
    runtime: report.runtime ?? {},
    provenance: report.model_provenance ?? {},
    correlations: report.correlations ?? {},
    counts: {
      rows: rows.length,
      scored: scored.length,
      bands,
      high: scored.filter((row) => row.fused >= aiMin).length,
      protected: rows.filter((row) => row.protected).length,
      skipped: rows.filter((row) => row.skip).length,
    },
    rows,
  }
}

/**
 * Available stage tags, newest last.
 * @param {string} root - SOP root.
 * @returns {string[]} tags.
 */
export function listTags(root) {
  try {
    const dir = join(root, '03_report')
    const tags = readdirSync(dir)
      .map((name) => /^report_(v\d+)\.json$/.exec(name)?.[1])
      .filter((tag) => typeof tag === 'string')
    return [...new Set(tags)].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
  } catch {
    return []
  }
}

/**
 * Directed-revision plan payload.
 * @param {string} root - SOP root.
 * @param {number} round - plan round index.
 * @returns {Record<string, any> | null} payload.
 */
export function buildPlan(root, round) {
  const plan = readJsonSafe(join(root, '04_plan', `plan_v${round}.json`), null)
  if (plan === null || typeof plan !== 'object') return null
  const items = Array.isArray(plan.items) ? plan.items : []
  const deferred = Array.isArray(plan.deferred_items) ? plan.deferred_items : []
  return {
    round: plan.round ?? round,
    baseTag: plan.base_tag ?? null,
    runId: plan.run_id ?? null,
    inputHash: plan.input_hash ?? null,
    generatedAt: plan.generated_at ?? null,
    scope: plan.scope_filter ?? null,
    riskThreshold: num(plan.risk_threshold),
    target: num(plan.target_value ?? plan.target),
    planned: plan.planned ?? items.length,
    plannedChars: plan.planned_chars ?? null,
    regressed: Array.isArray(plan.regressed_paras) ? plan.regressed_paras : [],
    r6Skipped: Array.isArray(plan.r6_skipped) ? plan.r6_skipped : [],
    items: items.map((item) => ({
      paraId: item.para_id,
      riskBefore: num(item.risk_before),
      band: item.band ?? '',
      chars: item.chars ?? 0,
      expectedDelta: num(item.expected_delta),
      target: item.target ?? '',
      rollbackToV0: item.rollback_to_v0 === true,
      selectionReason: item.selection_reason ?? '',
      protectedSpans: Array.isArray(item.protected_spans) ? item.protected_spans : [],
      forbid: Array.isArray(item.forbid) ? item.forbid : [],
      hits: Array.isArray(item.hits)
        ? item.hits.map((hit) => ({
            actionId: hit.action_id,
            pattern: hit.pattern ?? '',
            evidence: hit.evidence ?? '',
            action: hit.action ?? '',
            source: hit.source ?? '',
            strength: hit.strength ?? '',
            mode: hit.automation?.mode ?? '',
          }))
        : [],
    })),
    deferred: deferred.map((item) => ({
      paraId: item.para_id,
      riskBefore: num(item.risk_before),
      band: item.band ?? '',
      reason: item.reason ?? item.deferred_reason ?? '',
    })),
    deferredCount: deferred.length,
    excludedCount: Array.isArray(plan.excluded) ? plan.excluded.length : 0,
  }
}

/**
 * Round draft payload (the AI / deterministic revision of one round).
 * @param {string} root - SOP root.
 * @param {number} round - round index.
 * @returns {Record<string, any> | null} payload.
 */
export function buildDraft(root, round) {
  const draft = readJsonSafe(join(root, '05_draft', `draft_v${round}.json`), null)
  if (draft === null || typeof draft !== 'object') return null
  const paras = draft.paras !== null && typeof draft.paras === 'object' ? draft.paras : {}
  const states = draft.states !== null && typeof draft.states === 'object' ? draft.states : {}
  return {
    round: draft.round ?? round,
    tag: draft.tag ?? `v${round}`,
    baseTag: draft.base_tag ?? null,
    planRound: draft.plan_round ?? null,
    editor: draft.editor ?? '',
    createdAt: draft.created_at ?? null,
    inputHash: draft.input_hash ?? null,
    changed: Array.isArray(draft.changed) ? draft.changed : [],
    paras,
    states,
    unresolved: Array.isArray(draft.unresolved) ? draft.unresolved : [],
    executions: Array.isArray(draft.executions) ? draft.executions : [],
    restored: Array.isArray(draft.restored_paras) ? draft.restored_paras : [],
  }
}

/**
 * Review payload, narrowed to the paragraphs a reader must see.
 * @param {string} root - SOP root.
 * @param {number} round - round index.
 * @returns {Record<string, any> | null} payload.
 */
export function buildReview(root, round) {
  const located = readJsonLocated(root, `06_review/review_v${round}.json`, null)
  const review = located.data
  if (review === null || typeof review !== 'object') return null
  const perPara = review.per_para !== null && typeof review.per_para === 'object' ? review.per_para : {}
  const noteworthy = []
  for (const [paraId, entry] of Object.entries(perPara)) {
    if (entry === null || typeof entry !== 'object') continue
    const failed = entry.state === 'UNVERIFIED' || entry.state === 'AUTHOR_INPUT_NEEDED'
    const changed = entry.changed === true
    if (!failed && !changed) continue
    noteworthy.push({
      paraId,
      state: entry.state ?? '',
      changed,
      reason: entry.reason ?? '',
      evidence: Array.isArray(entry.evidence_ids) ? entry.evidence_ids : [],
      before: entry.before ?? null,
      after: entry.after ?? null,
      issues: Array.isArray(entry.issues) ? entry.issues : [],
    })
  }
  const stateCounts = {}
  for (const entry of Object.values(perPara)) {
    const state = entry?.state ?? 'UNKNOWN'
    stateCounts[state] = (stateCounts[state] ?? 0) + 1
  }
  return {
    round: review.round ?? round,
    source: located.source,
    tag: review.tag ?? `v${round}`,
    reviewedAt: review.reviewed_at ?? null,
    planned: review.planned ?? null,
    reviewed: review.reviewed ?? null,
    machinePass: review.machine_pass === true,
    stylePass: review.style_pass === true,
    drift: review.drift ?? null,
    nPass: review.n_pass ?? null,
    nFail: review.n_fail ?? null,
    nAuthorInput: review.n_author_input ?? null,
    structural: review.structural ?? {},
    change: review.change ?? {},
    checks: review.checks ?? {},
    residual: review.residual ?? {},
    residualObserved: Object.keys(review.residual_observed ?? {}).length,
    issues: Array.isArray(review.issues) ? review.issues : [],
    issueDetails: review.issue_details ?? {},
    stateCounts,
    perPara: noteworthy,
  }
}

/**
 * Gate payload.
 * @param {string} root - SOP root.
 * @param {number} round - round index.
 * @returns {Record<string, any> | null} payload.
 */
export function buildGate(root, round) {
  const located = readJsonLocated(root, `07_gate/gate_round${round}.json`, null)
  const gate = located.data
  if (gate === null || typeof gate !== 'object') return null
  return {
    round: gate.round ?? round,
    source: located.source,
    tag: gate.tag ?? `v${round}`,
    decidedAt: gate.gate_passed_at ?? gate.decided_at ?? gate.generated_at ?? null,
    verdict: gate.verdict ?? null,
    failureClass: gate.failure_class ?? null,
    downgraded: gate.downgraded === true,
    downgradeReason: gate.downgrade_reason ?? null,
    metrics: gate.metrics ?? {},
    checks: gate.checks ?? null,
    thresholds: gate.thresholds ?? {},
    textItems: Array.isArray(gate.text_items) ? gate.text_items : [],
    reliabilityItems: Array.isArray(gate.reliability_items) ? gate.reliability_items : [],
    advisoryItems: Array.isArray(gate.advisory_items) ? gate.advisory_items : [],
    compositeOnly: gate.composite_only_pass === true,
    reliabilityFailed: gate.reliability_failed === true,
    failItems: Array.isArray(gate.fail_items) ? gate.fail_items : [],
    nextScope: Array.isArray(gate.next_scope) ? gate.next_scope : [],
    scopeReasons: Array.isArray(gate.scope_reasons) ? gate.scope_reasons : [],
    reasons: Array.isArray(gate.reasons) ? gate.reasons : [],
    stillHot: Array.isArray(gate.still_hot_paras) ? gate.still_hot_paras : [],
    missed: Array.isArray(gate.missed_paras) ? gate.missed_paras : [],
    reviewProblem: Array.isArray(gate.review_problem_paras) ? gate.review_problem_paras : [],
    regressed: Array.isArray(gate.regressed_paras) ? gate.regressed_paras : [],
    artifacts: gate.artifacts ?? {},
  }
}

/**
 * Every round recorded on disk, so pages can offer a round switcher.
 * @param {string} root - SOP root.
 * @returns {{ rounds: number[], gates: Record<string, any>[] }} round facts.
 */
export function listRounds(root) {
  const rounds = new Set()
  for (const [dir, pattern] of [
    ['05_draft', /^draft_v(\d+)\.json$/],
    ['06_review', /^review_v(\d+)\.json$/],
    ['07_gate', /^gate_round(\d+)\.json$/],
    ['04_plan', /^plan_v(\d+)\.json$/],
  ]) {
    try {
      for (const name of readdirSync(join(root, dir))) {
        const match = pattern.exec(name)
        if (match !== null) rounds.add(Number(match[1]))
      }
    } catch {
      /* directory not created yet */
    }
  }
  const gates = []
  for (const round of [...rounds].sort((a, b) => a - b)) {
    const gate = buildGate(root, round)
    if (gate !== null) gates.push({ round, verdict: gate.verdict, metrics: gate.metrics, nextScope: gate.nextScope })
  }
  return { rounds: [...rounds].sort((a, b) => a - b), gates }
}

/** Directories the delivery page lists. */
const ARTIFACT_DIRS = ['08_final', '09_acceptance', '07_gate', '06_review', '05_draft', '04_plan', '03_report']

/**
 * Delivery inventory.
 * @param {string} root - SOP root.
 * @param {number} limit - files per directory.
 * @returns {{ files: Record<string, any[]>, final: Record<string, any>[] }} inventory.
 */
export function listArtifacts(root, limit = 40) {
  const files = {}
  const final = []
  for (const dir of ARTIFACT_DIRS) {
    const walked = []
    const base = join(root, dir)
    if (existsSync(base)) {
      const walk = (current, depth) => {
        if (depth > 2 || walked.length >= limit) return
        let entries
        try {
          entries = readdirSync(current, { withFileTypes: true })
        } catch {
          return
        }
        for (const entry of entries) {
          if (walked.length >= limit) return
          const absolute = join(current, entry.name)
          if (entry.isDirectory()) {
            walk(absolute, depth + 1)
            continue
          }
          let size = 0
          let mtime = null
          try {
            const info = statSync(absolute)
            size = info.size
            mtime = info.mtime.toISOString()
          } catch {
            /* racing writers */
          }
          const rel = relative(root, absolute).split(sep).join('/')
          walked.push({ rel, name: entry.name, size, mtime, ext: extname(entry.name).toLowerCase() })
        }
      }
      walk(base, 0)
      if (walked.length === 0) {
        // An empty live stage means the last completed run was archived into
        // `runs/`; show that one so the page is not blank after a fresh start.
        const archive = archiveDirs(root)[0]
        if (archive !== undefined) walk(join(archive.absolute, dir), 0)
      }
    }
    files[dir] = walked.sort((a, b) => a.rel.localeCompare(b.rel))
    if (dir === '08_final') final.push(...walked)
  }
  return { files, final }
}

/**
 * Resolve a relative artifact path inside the SOP root, refusing traversal.
 * @param {string} root - SOP root.
 * @param {string} rel - client-supplied relative path.
 * @returns {string | null} absolute path, or null when it escapes the root.
 */
export function resolveArtifact(root, rel) {
  if (typeof rel !== 'string' || rel.length === 0 || rel.includes('\0')) return null
  const absolute = resolve(root, normalize(rel.replace(/[/\\]+/g, sep)))
  const prefix = resolve(root) + sep
  if (!absolute.startsWith(prefix)) return null
  return existsSync(absolute) && statSync(absolute).isFile() ? absolute : null
}

/**
 * Open an artifact for streaming.
 * @param {string} path - absolute path.
 * @returns {import('node:fs').ReadStream} stream.
 */
export function openArtifact(path) {
  return createReadStream(path)
}

/**
 * A table-of-contents line: a short title followed by a page number, such as
 * `1 绪论 1`, `3.4 受控追问状态机 10` or `参考文献 34`.
 */
const RE_TOC_LINE = /^.{1,60}?\s+\d{1,3}$/
/** A body opening heading. */
const RE_BODY_START = /^\s*(前\s*言|绪\s*论|引\s*言|第\s*[一二三四五六七八九十]+\s*章|\d+\s+\S)/
/** A back-matter heading that ends the body. */
const RE_BODY_END = /^\s*(参\s*考\s*文\s*献|致\s*谢|附\s*录|后\s*记|攻读\s*.{0,10}学位)/
/** The table-of-contents marker. */
const RE_TOC_HEAD = /^\s*目\s*录\s*$/

/**
 * Work out which paragraphs are the thesis body: everything from the opening
 * heading after the table of contents to the reference list. Cover pages,
 * declarations, abstracts, the TOC, references, acknowledgements and
 * appendices sit outside it — the engine scores them, but a reader does not
 * call them body text.
 * @param {Array<Record<string, any>>} paragraphs - the full paragraph table.
 * @param {{ includeAbstract?: boolean }} [options] - range options.
 * @returns {{ startId: string | null, endId: string | null, ids: string[], bodyIds: string[] }} range facts.
 */
export function resolveBodyRange(paragraphs, options = {}) {
  const list = Array.isArray(paragraphs) ? paragraphs : []
  if (list.length === 0) return { startId: null, endId: null, ids: [], bodyIds: [] }

  // 1. Skip the table of contents: its marker plus every following page-numbered
  //    line, whatever paragraph kind the parser assigned it.
  let cursor = list.findIndex((item) => RE_TOC_HEAD.test(item?.text ?? ''))
  if (cursor !== -1) {
    cursor += 1
    while (cursor < list.length && RE_TOC_LINE.test(list[cursor]?.text ?? '')) cursor += 1
  } else {
    cursor = 0
  }

  // 2. The opening heading: the first non-TOC paragraph that opens a chapter.
  let start = -1
  for (let index = cursor; index < list.length; index += 1) {
    const text = list[index]?.text ?? ''
    if (RE_TOC_LINE.test(text)) continue
    if (RE_BODY_START.test(text)) {
      start = index
      break
    }
  }
  if (start === -1) start = cursor

  // 3. Optional: start earlier so the abstract belongs to the scored body.
  if (options.includeAbstract === true) {
    const abstract = list.findIndex((item) => /^\s*摘\s*要\s*$|^\s*Abstract\s*$/i.test(item?.text ?? ''))
    if (abstract !== -1 && abstract < start) start = abstract
  }

  // 4. Back matter ends it.
  let end = list.length
  for (let index = start + 1; index < list.length; index += 1) {
    const text = list[index]?.text ?? ''
    if (text.length < 40 && RE_BODY_END.test(text)) {
      end = index
      break
    }
  }

  const ids = []
  const bodyIds = []
  for (let index = start; index < end; index += 1) {
    const item = list[index]
    if (item === null || typeof item !== 'object' || typeof item.para_id !== 'string') continue
    if ((item.text ?? '').trim().length === 0) continue
    ids.push(item.para_id)
    if (item.kind === 'body') bodyIds.push(item.para_id)
  }
  return {
    startId: list[start]?.para_id ?? null,
    endId: end < list.length ? list[end]?.para_id ?? null : null,
    ids,
    bodyIds,
  }
}

/**
 * The whole document as a reader sees it: every paragraph in order, with the
 * detection score of the body paragraphs attached and an optional round draft
 * applied on top.
 * @param {string} root - SOP root.
 * @param {object} options - document options.
 * @param {string} [options.tag] - report tag whose scores to attach.
 * @param {number} [options.round] - draft round to apply, if any.
 * @param {boolean} [options.includeAbstract] - count the abstract as body.
 * @returns {Record<string, any> | null} document payload.
 */
export function buildDocument(root, options = {}) {
  const parasFile = readJsonSafe(join(root, '01_input', 'paras.json'), null)
  if (parasFile === null || !Array.isArray(parasFile.paras)) return null
  const tag = options.tag ?? listTags(root).pop() ?? 'v0'
  const report = buildReport(root, tag)
  const scores = new Map()
  for (const row of report?.rows ?? []) scores.set(row.id, row)

  const draft = Number.isInteger(options.round) ? buildDraft(root, options.round) : null
  const range = resolveBodyRange(parasFile.paras, { includeAbstract: options.includeAbstract === true })
  const inRange = new Set(range.ids)

  const paragraphs = parasFile.paras.map((item) => {
    const id = item.para_id
    const score = scores.get(id) ?? null
    const rewrittenText = draft?.paras?.[id] ?? null
    return {
      id,
      kind: item.kind ?? 'body',
      text: rewrittenText ?? item.text ?? '',
      original: item.text ?? '',
      section: item.section ?? '',
      chars: (rewrittenText ?? item.text ?? '').length,
      inBody: inRange.has(id),
      scored: score !== null,
      skip: item.skip === true || score?.skip === true,
      protected: item.protected === true || score?.protected === true,
      score: score === null ? null : {
        fused: score.fused,
        band: score.band,
        d1: score.d1,
        d2a: score.d2a,
        d2b: score.d2b,
        d3: score.d3,
        d2Disagree: score.d2Disagree,
        disagree: score.disagree,
        d3Ppl: score.d3Ppl,
        d3Top10: score.d3Top10,
        primaryHit: score.primaryHit,
        hits: score.hits,
        sentences: score.sentences,
        group: score.group,
      },
      rewritten: rewrittenText === null ? null : {
        before: item.text ?? '',
        after: rewrittenText,
        state: draft?.states?.[id]?.state ?? '',
        reason: draft?.states?.[id]?.reason ?? '',
      },
    }
  })

  const aiMin = Number(report?.thresholds?.ai_min ?? 0.55)
  const bodyScored = paragraphs.filter((item) => item.inBody && item.scored && item.score !== null && item.score.fused !== null)
  const fused = bodyScored.map((item) => Number(item.score.fused))
  const mean = fused.length === 0 ? null : fused.reduce((sum, value) => sum + value, 0) / fused.length
  const top = bodyScored.reduce((best, item) => (best === null || Number(item.score.fused) > Number(best.score.fused) ? item : best), null)
  return {
    tag,
    round: draft === null ? null : options.round,
    paragraphCount: paragraphs.length,
    bodyCount: range.bodyIds.length,
    range,
    aiMin,
    paragraphs,
    metrics: {
      bodyParagraphs: range.bodyIds.length,
      scoredBody: bodyScored.length,
      bodyMeanFused: mean,
      bodyMaxFused: top === null ? null : Number(top.score.fused),
      bodyMaxId: top === null ? null : top.id,
      bodyHigh: bodyScored.filter((item) => Number(item.score.fused) >= aiMin).length,
      bodyGray: bodyScored.filter((item) => Number(item.score.fused) >= 0.34 && Number(item.score.fused) < aiMin).length,
      bodyChars: bodyScored.reduce((sum, item) => sum + (item.chars ?? 0), 0),
    },
    engine: {
      composite: report?.metrics?.composite ?? null,
      maxPara: report?.metrics?.max_para ?? null,
      meanDisagree: report?.metrics?.mean_disagree ?? null,
      judgeableParas: report?.metrics?.judgeable_paras ?? null,
      rows: report?.rows?.length ?? 0,
    },
    draft: draft === null ? null : {
      round: draft.round,
      editor: draft.editor,
      changed: draft.changed,
      createdAt: draft.createdAt,
    },
  }
}