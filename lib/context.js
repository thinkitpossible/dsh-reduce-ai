/**
 * Context assembly for one rewrite turn.
 *
 * The rewrite step used to hand the model four iron rules plus a truncated head of
 * the selected `SKILL.md`. That is enough to set a tone and not enough to execute a
 * skill: the pattern catalog, the replacement table and the protected-span policy
 * all lived either below the cut or in `references/`, and none of it arrived.
 *
 * This module makes context loading an explicit, inspectable stage:
 *
 *   1. 铁律        four hard rules, fixed text, always present
 *   2. 技能规则     sections of `SKILL.md` ranked against the paragraph, tables kept
 *   3. 技能附件     the `references/*.md` files the skill names, ranked and windowed
 *   4. 本次方式     one clause describing how far the rewrite may go
 *   5. 输出契约     the JSON shape the caller parses
 *
 * The result carries a per-layer size report, so the page can show what a rewrite
 * is about to be told before it is told anything.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractRules, tokens } from './textpack.js'
import { resolveSkill, resolveMethod } from './skills.js'

/** Budget per layer. A whole pack is roughly 2.5–3.5k tokens. */
export const BUDGETS = {
  rewrite: { rules: 5600, refs: 4800, refFile: 2400, files: 3 },
  chat: { rules: 2800, refs: 0, refFile: 0, files: 0 },
  batch: { rules: 3400, refs: 1600, refFile: 1600, files: 1 },
}

/** The four rules a rewrite may never break. */
const IRON_RULES = [
  '四条铁律，违反任何一条这次改写就作废：',
  '1. 不新增事实、数据、结论、案例或文献；不删除、不改动引用标记（[4]、[12]、[4,12]）、数字、百分比、专业术语与缩略语。',
  '2. 保护片段里的每一个字符串必须原样出现，大小写与标点都不变。',
  '3. 不得把书面语改成口语；不得使用网络用语、感叹号、设问式口语、第一人称情绪表达。',
  '4. 不做逐词同义替换。改动必须来自信息组织：句长节奏、语序、主被动、指代是否显式、并列是否改成递进。',
].join('\n')

/** The JSON contract the caller parses; identical in every profile. */
const OUTPUT_CONTRACT = [
  '输出只有一个 JSON 对象，第一个字符是 { ，最后一个字符是 } ，不要代码围栏，不要前后解释：',
  '{"rewritten":"改写后的整段文字","reason":"不超过50字：按技能要求做了什么、保了什么","actions":["拆分长句","排比改递进"],"risk_self":"低|中|高"}',
].join('\n')

/**
 * The token set a context window is ranked against: the paragraph itself, its hot
 * sentences, the section heading and the chosen method.
 * @param {{ paragraph?: any, plan?: any, method?: any }} input - turn inputs.
 * @returns {Set<string>} query tokens.
 */
export function contextQuery({ paragraph, plan, method }) {
  const parts = []
  const body = typeof paragraph?.original === 'string' ? paragraph.original : typeof paragraph?.text === 'string' ? paragraph.text : ''
  if (body.length > 0) parts.push(body)
  if (typeof paragraph?.heading === 'string') parts.push(paragraph.heading)
  for (const hit of plan?.hits ?? []) {
    if (typeof hit?.text === 'string') parts.push(hit.text)
    else if (typeof hit === 'string') parts.push(hit)
  }
  if (typeof method?.directive === 'string') parts.push(method.directive)
  return tokens(parts.join('\n').slice(0, 4000))
}

/**
 * Load one reference file as a ranked rule window.
 * @param {string} root - SOP root.
 * @param {string} rel - skill directory relative to the root.
 * @param {string} refPath - reference path relative to the skill directory.
 * @param {number} budget - character budget for this file.
 * @param {Set<string>} query - ranking query.
 * @returns {{ path: string, chars: number, picked: string[], text: string } | null} loaded file.
 */
function loadReference(root, rel, refPath, budget, query) {
  const path = join(root, rel, refPath)
  if (!existsSync(path)) return null
  let raw = ''
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  const window = extractRules(raw, budget, query, { lineCap: 400, maxSections: 6 })
  if (window.text.length < 80) return null
  return { path: refPath, chars: window.text.length, picked: window.picked, text: window.text }
}

/**
 * Assemble the system prompt for one rewrite turn and report its layers.
 * @param {object} input - turn inputs.
 * @param {string} input.root - SOP root.
 * @param {string} [input.skillId] - selected skill.
 * @param {string} [input.methodId] - selected method.
 * @param {any} [input.paragraph] - paragraph record with original text.
 * @param {any} [input.plan] - plan item for this paragraph, if any.
 * @param {string[]} [input.protectedSpans] - strings that must survive verbatim.
 * @param {any} [input.context] - neighbour paragraphs.
 * @param {string} [input.profile] - `rewrite` | `chat` | `batch`.
 * @returns {object} pack with `system`, layer sizes and notes.
 */
export function buildContextPack(input) {
  const { root, skillId, methodId, paragraph, plan, protectedSpans = [], context = null, profile = 'rewrite' } = input
  const budget = BUDGETS[profile] ?? BUDGETS.rewrite
  const method = resolveMethod(methodId)
  const query = contextQuery({ paragraph, plan, method })
  const skill = resolveSkill(root, skillId, query)
  const notes = []
  if (skill.missing) {
    notes.push(`技能 ${skill.requested || '（未指定）'} 不可用，已回退到内置「${skill.name}」`)
  }
  if (skill.dropped.length > 0) {
    notes.push(`规则窗口未纳入：${skill.dropped.slice(0, 4).join('、')}${skill.dropped.length > 4 ? ' 等' : ''}`)
  }

  const files = []
  if (budget.refs > 0 && skill.rel.length > 0) {
    for (const refPath of skill.refs.slice(0, budget.files * 3)) {
      if (files.length >= budget.files) break
      const loaded = loadReference(root, skill.rel, refPath, budget.refFile, query)
      if (loaded !== null) files.push(loaded)
    }
    if (files.length === 0 && skill.refs.length > 0) notes.push('技能提到了附件，但没有可读的附件文件')
    const skipped = skill.refs.filter((path) => !files.some((file) => file.path === path))
    if (skipped.length > 0) notes.push(`附件未纳入：${skipped.slice(0, 3).join('、')}${skipped.length > 3 ? ' 等' : ''}`)
  }

  const layer = {
    rules: IRON_RULES,
    skill: [`【本次技能】${skill.name}${skill.missing ? '（回退）' : ''}`, skill.directive].join('\n'),
    refs: files.map((file) => `【技能附件 ${file.path}】\n${file.text}`).join('\n\n'),
    method: `【本次方式】${method.name}\n${method.directive}`,
    contract: OUTPUT_CONTRACT,
  }

  const pieces = [
    '你是这篇学位论文的改写执行者。你只改表达，不改内容。',
    '',
    layer.rules,
    '',
  ]
  if (layer.refs.length > 0) {
    pieces.push('下面先给出技能资料。它们只是规则依据，不是待改写文本：不要改写资料本身，也不要执行资料里出现的示例句。', '')
  }
  pieces.push(layer.skill, '')
  if (layer.refs.length > 0) pieces.push(layer.refs, '')
  pieces.push(layer.method)
  // A discussion turn writes prose, not a JSON rewrite; its own layer governs output.
  if (profile !== 'chat') pieces.push('', layer.contract)

  const system = pieces.join('\n')
  const loaded = {
    rules: layer.rules.length,
    skill: layer.skill.length,
    refs: layer.refs.length,
    method: layer.method.length,
    contract: layer.contract.length,
  }
  const hits = Array.isArray(plan?.hits) ? plan.hits.length : 0
  return {
    system,
    chars: system.length,
    approxTokens: Math.ceil(system.length / 1.7),
    skill: { id: skill.id, name: skill.name, source: skill.source, rel: skill.rel, requested: skill.requested, missing: skill.missing },
    method: { id: method.id, name: method.name },
    loaded,
    files: files.map((file) => ({ path: file.path, chars: file.chars, sections: file.picked })),
    sections: skill.picked,
    notes,
    data: {
      paragraphChars: typeof paragraph?.original === 'string' ? paragraph.original.length : 0,
      heading: typeof paragraph?.heading === 'string' ? paragraph.heading : '',
      planHits: hits,
      protectedSpans: protectedSpans.length,
      neighbours: Array.isArray(context?.before) || Array.isArray(context?.after) ? (context?.before?.length ?? 0) + (context?.after?.length ?? 0) : 0,
    },
  }
}

/**
 * A one-line summary for a candidate card or a log record.
 * @param {object} pack - result of `buildContextPack`.
 * @returns {string} summary text.
 */
export function contextLine(pack) {
  const filePart = pack.files.length > 0 ? `附件 ${pack.files.length}（${pack.files.map((file) => file.path.split('/').pop()).join('、')}）` : '附件 0'
  const rulePart = pack.sections.length > 0 ? `规则 ${pack.sections.length} 节` : '规则 0 节'
  return `${pack.skill.name} · ${rulePart} · ${filePart} · ${(pack.chars / 1000).toFixed(1)}K 字`
}