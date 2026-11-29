/**
 * Prompt-side extraction primitives for skill documents.
 *
 * A skill file is written for a reader, not for a prompt budget: it has an
 * introduction, tables, code fences and long prose paragraphs. Cutting the first
 * N characters keeps the introduction and loses the rules, which is how the
 * rewrite step ended up carrying 4% of `blader-humanizer` and none of
 * `aigc-reduce`'s replacement table.
 *
 * Everything here is deterministic: same file + same query + same budget gives
 * the same text, so a rewrite can be reproduced from its recorded pack.
 */

/** A code fence is summarised rather than pasted: the shell block is not run by the model. */
const FENCE_NOTE = '（脚本块从略，见原文件）'

/**
 * Split YAML front matter from the body.
 * @param {string} raw - file content.
 * @returns {{ meta: Record<string, string>, body: string }} split content.
 */
export function splitFrontMatter(raw) {
  const text = String(raw ?? '')
  if (!text.startsWith('---')) return { meta: {}, body: text }
  const end = text.indexOf('\n---', 3)
  if (end === -1) return { meta: {}, body: text }
  const head = text.slice(3, end)
  const meta = {}
  let key = null
  for (const line of head.split(/\r?\n/)) {
    const match = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (match !== null) {
      key = match[1]
      meta[key] = match[2].replace(/^[|>]\s*$/, '').trim()
      continue
    }
    if (key !== null && /^\s+\S/.test(line)) meta[key] = `${meta[key]} ${line.trim()}`.trim()
  }
  return { meta, body: text.slice(end + 4) }
}

/**
 * Turn a markdown table block into compact single-line rows.
 * Separator rows are dropped; cells are joined with a full-width semicolon so the
 * header/row relationship survives without the pipe scaffolding.
 * @param {string[]} lines - table rows including the leading pipes.
 * @returns {string[]} compact rows.
 */
function compactTable(lines) {
  const rows = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (/^\|?[\s:|-]+\|?$/.test(trimmed)) continue
    const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()).filter((cell) => cell.length > 0)
    if (cells.length === 0) continue
    rows.push(cells.join('；'))
  }
  return rows
}

/**
 * Break a prose line longer than the per-line cap at natural punctuation.
 * @param {string} line - source line.
 * @param {number} cap - maximum chunk length.
 * @returns {string[]} chunks.
 */
function wrapLongLine(line, cap) {
  if (line.length <= cap) return [line]
  const chunks = []
  let rest = line
  while (rest.length > cap) {
    const window = rest.slice(0, cap)
    // prefer a sentence end, then a comma, then a space
    let cut = -1
    for (const mark of ['。', '；', '！', '？', '. ', '; ', '，', ', ', ' ']) {
      const at = window.lastIndexOf(mark)
      if (at > cap * 0.55 && at > cut) cut = at + mark.length - (mark.startsWith(' ') ? 1 : 0)
    }
    if (cut <= 0) cut = cap
    chunks.push(rest.slice(0, cut).trimEnd())
    rest = rest.slice(cut).trimStart()
  }
  if (rest.length > 0) chunks.push(rest)
  return chunks
}

/**
 * Normalise one body into lines that survive a prompt: tables compacted, fences
 * summarised, long lines wrapped, pure decoration removed.
 * @param {string} body - markdown body without front matter.
 * @param {number} [lineCap] - per-line length cap before wrapping.
 * @returns {string[]} prompt-ready lines.
 */
export function normaliseLines(body, lineCap = 420) {
  const source = String(body ?? '').split(/\r?\n/)
  const out = []
  let table = []
  let fence = null
  const flushTable = () => {
    if (table.length === 0) return
    for (const row of compactTable(table)) out.push(row)
    table = []
  }
  for (const line of source) {
    const fenceMatch = /^\s*```(.*)$/.exec(line)
    if (fenceMatch !== null) {
      if (fence === null) {
        fence = fenceMatch[1].trim()
      } else {
        if (out.length > 0 && out[out.length - 1] !== FENCE_NOTE) out.push(FENCE_NOTE)
        fence = null
      }
      continue
    }
    if (fence !== null) continue
    if (/^\s*\|/.test(line)) {
      table.push(line)
      continue
    }
    flushTable()
    if (/^\s*$/.test(line)) {
      if (out.length > 0 && out[out.length - 1] !== '') out.push('')
      continue
    }
    if (/^!\[/.test(line)) continue
    if (/^(---|\*\*\*|___)\s*$/.test(line)) continue
    const cleaned = line.replace(/\t/g, '  ').trimEnd()
    if (/^https?:\/\/\S+$/.test(cleaned.trim())) continue
    if (/^<[^>]+>$/.test(cleaned.trim())) continue
    for (const chunk of wrapLongLine(cleaned, lineCap)) out.push(chunk)
  }
  flushTable()
  return out
}

/**
 * Split a normalised document into sections at markdown headings.
 * Text before the first heading becomes its own untitled section.
 * @param {string[]} lines - normalised lines.
 * @returns {Array<{ title: string, level: number, lines: string[], chars: number }>} sections.
 */
export function splitSections(lines) {
  const sections = []
  let current = { title: '（开篇）', level: 0, lines: [] }
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading !== null) {
      if (current.lines.length > 0) sections.push(current)
      current = { title: heading[2].trim(), level: heading[1].length, lines: [] }
      continue
    }
    current.lines.push(line)
  }
  if (current.lines.length > 0) sections.push(current)
  return sections.map((section) => ({
    ...section,
    chars: section.lines.join('\n').trim().length,
  }))
}

/** Characters that carry a rule, used to weight a section without a query. */
const RULE_HINTS = [
  '必须', '禁止', '不要', '不得', '规则', '铁律', '约束', '判断', '检查', '自检', '动作',
  '替换', '改写', '删除', '保留', '阈值', '标准', 'anti-goal', 'must', 'never', 'rule',
  'pattern', 'replace', 'avoid', 'keep', 'check',
]

/** Headings that usually hold the operative part of a skill rather than its preface. */
const HEADING_BONUS = [
  ['铁律', 9], ['规则', 8], ['禁止', 8], ['动作', 7], ['执行', 7], ['检查', 6], ['自检', 6],
  ['替换', 7], ['改写', 6], ['模式', 6], ['约束', 6], ['gate', 6], ['rule', 7], ['pattern', 7],
  ['non-negotiable', 9], ['how to', 5], ['workflow', 5],
]

/** Headings that are preface, navigation or packaging: last resort only. */
const HEADING_PENALTY = [
  ['when to use', -6], ['安装', -6], ['install', -6], ['兼容', -6], ['说明', -4], ['meta', -6],
  ['changelog', -8], ['license', -8], ['贡献', -6], ['roadmap', -6], ['版本', -4],
]

/**
 * Bigram set of a text: CJK runs use character bigrams, Latin words stay whole.
 * @param {string} text - query text.
 * @returns {Set<string>} tokens.
 */
export function tokens(text) {
  const set = new Set()
  const source = String(text ?? '').toLowerCase()
  for (const match of source.matchAll(/[a-z][a-z0-9_+-]{2,}/g)) set.add(match[0])
  const cjk = source.replace(/[^\u4e00-\u9fff]/g, '')
  for (let index = 0; index + 1 < cjk.length; index += 1) set.add(cjk.slice(index, index + 2))
  return set
}

/**
 * Score one section against the query and its own headings.
 * @param {{ title: string, lines: string[], chars: number }} section - section.
 * @param {Set<string>} query - query tokens.
 * @returns {number} score; higher is more useful.
 */
export function scoreSection(section, query) {
  const body = section.lines.join('\n')
  const own = tokens(body)
  let hits = 0
  for (const token of query) if (own.has(token)) hits += 1
  const density = hits / Math.sqrt(Math.max(40, section.chars))
  let bonus = 0
  const title = section.title.toLowerCase()
  for (const [hint, weight] of HEADING_BONUS) if (title.includes(hint)) bonus += weight
  for (const [hint, weight] of HEADING_PENALTY) if (title.includes(hint)) bonus += weight
  let hints = 0
  for (const hint of RULE_HINTS) if (body.toLowerCase().includes(hint)) hints += 1
  return density * 12 + bonus + hints * 0.6
}

/**
 * Pick the most useful sections under a character budget, keeping document order.
 * Whole sections are taken; one over-budget section is trimmed rather than dropped
 * so a single long rule section still contributes.
 * @param {Array<{ title: string, lines: string[], chars: number }>} sections - sections.
 * @param {number} budget - character budget.
 * @param {Set<string>} query - query tokens.
 * @param {number} [maxSections] - section count ceiling.
 * @returns {{ text: string, picked: string[], dropped: string[], chars: number }} window.
 */
export function pickSections(sections, budget, query, maxSections = 8) {
  const ranked = sections
    .map((section, index) => ({ section, index, score: scoreSection(section, query) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
  const chosen = []
  const chosenIndex = new Set()
  let used = 0
  for (const entry of ranked) {
    if (chosen.length >= maxSections) break
    const text = entry.section.lines.join('\n').trim()
    if (text.length === 0) continue
    const room = budget - used
    if (room < 160) break
    if (text.length <= room) {
      chosen.push({ ...entry, text })
      chosenIndex.add(entry.index)
      used += text.length
      continue
    }
    // trim the section body to the remaining room, cutting at a line boundary
    const lines = []
    let local = 0
    for (const line of entry.section.lines) {
      if (local + line.length + 1 > room) break
      lines.push(line)
      local += line.length + 1
    }
    const trimmed = lines.join('\n').trim()
    if (trimmed.length >= 160) {
      chosen.push({ ...entry, text: `${trimmed}\n（本段余下从略）` })
      chosenIndex.add(entry.index)
      used += trimmed.length
    }
  }
  chosen.sort((a, b) => a.index - b.index)
  const picked = chosen.map((entry) => entry.section.title)
  const dropped = ranked
    .filter((entry) => !chosenIndex.has(entry.index))
    .map((entry) => entry.section.title)
    .slice(0, 12)
  const text = chosen.map((entry) => {
    const heading = entry.section.level > 0 ? `${'#'.repeat(Math.min(4, entry.section.level))} ${entry.section.title}` : entry.section.title
    return `${heading}\n${entry.text}`
  }).join('\n\n')
  return { text, picked, dropped, chars: text.length }
}

/**
 * Extract the rule-carrying part of one markdown document.
 * @param {string} raw - file content.
 * @param {number} budget - character budget.
 * @param {Set<string>} query - query tokens.
 * @param {{ lineCap?: number, maxSections?: number }} [options] - extraction options.
 * @returns {{ text: string, picked: string[], dropped: string[], chars: number, meta: Record<string, string> }} window.
 */
export function extractRules(raw, budget, query, options = {}) {
  const { meta, body } = splitFrontMatter(raw)
  const lines = normaliseLines(body, options.lineCap ?? 420)
  const sections = splitSections(lines)
  const window = pickSections(sections, budget, query, options.maxSections ?? 8)
  return { ...window, meta }
}

/** Reference files whose names say they carry rules rather than examples. */
const REF_WEIGHT = [
  ['replacement', 8], ['tables', 6], ['ai-patterns', 8], ['patterns', 6], ['protected', 7],
  ['detection', 5], ['style', 5], ['writing', 4], ['quality', 5], ['gate', 5], ['contract', 4],
  ['prompts', 3], ['section', 2], ['venues', 1],
]

/**
 * Reference file paths a skill points at, plus the ones that sit next to it.
 * @param {string} raw - SKILL.md content.
 * @param {string[]} available - root-relative markdown paths under the skill dir.
 * @returns {string[]} candidate reference paths, most specific first.
 */
export function referenceCandidates(raw, available) {
  const named = new Set()
  for (const match of String(raw ?? '').matchAll(/(?:\(|`|\s)((?:references|reference|docs)\/[^)`\s]+\.md)/g)) named.add(match[1])
  const rest = []
  for (const path of available) {
    const base = path.split('/').pop().toLowerCase()
    let weight = 0
    for (const [hint, value] of REF_WEIGHT) if (base.includes(hint)) weight += value
    if (weight > 0) rest.push({ path, weight })
  }
  rest.sort((a, b) => b.weight - a.weight || a.path.localeCompare(b.path))
  const ordered = [...named]
  for (const entry of rest) if (!ordered.includes(entry.path)) ordered.push(entry.path)
  return ordered
}