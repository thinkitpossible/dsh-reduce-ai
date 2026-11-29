/**
 * Talking to the model about the paragraph(s) being rewritten.
 *
 * The console is dialogue-first, so the model needs a context it can argue
 * about. Three scopes exist, and they differ in what the model *sees*, not in
 * what it may change:
 *   single — one paragraph, full text;
 *   multi  — the paragraphs the reader ticked, full text;
 *   doc    — the ticked paragraphs in full plus an outline of the whole body,
 *            so a question like "这一节是不是都太整齐了" has an answer.
 * Nothing outside the chosen scope is rewritten; the scope only widens the view.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RUNTIME_DIR } from './config.js'
import { buildDocument, buildPlan } from './engine.js'
import { callModel, checkFidelity, parseLooseJson } from './ai.js'
import { buildContextPack } from './context.js'
import { resolveSkill } from './skills.js'
import { writeDraftEntry } from './draftops.js'

/** Per-paragraph reader decisions (locked). */
const OVERRIDES_FILE = join(RUNTIME_DIR, 'overrides.json')

/** Fence the coach uses for a full-paragraph candidate. */
const SUGGESTION_FENCE = /```(?:suggestion|改写|候选改写)\s*\n([\s\S]*?)```/i

/** Characters of context allowed for the selected blocks. */
const BLOCK_BUDGET = 14000

/** Characters of context allowed for the whole-document outline. */
const DIGEST_BUDGET = 5200

/** Dialogue behaviour layered on top of the skill text. */
const COACH_LAYER = `你在和作者讨论这篇学位论文该怎么改。你看到的范围由作者选择：可能是一段、几段，也可能是整篇大纲。

对话要求：
- 先直接回应作者的话，再讲怎么改；不要复述原文。
- 需要给出整段改写时，把**完整段落**放进 \`\`\`suggestion 代码块，块内只放段落正文；块外写一句理由。
- 如果作者的要求会破坏铁律（补数据、删引用、换术语），直接指出并给不破坏铁律的替代改法。
- 作者说"全部/都"时，指的是他选中的那些段落，不是整篇；整篇只在文末大纲里作为参考。
- 中文回答，简洁，不用客套话。`

/**
 * Read the reader's per-paragraph decisions.
 * @returns {Record<string, { locked?: boolean }>} overrides.
 */
export function readOverrides() {
  const raw = readJsonSafeLocal(OVERRIDES_FILE, {})
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

/**
 * Local JSON read that never throws.
 * @param {string} path - absolute path.
 * @param {unknown} fallback - value on failure.
 * @returns {any} parsed value.
 */
function readJsonSafeLocal(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return fallback
  }
}

/**
 * Merge one paragraph's decision.
 * @param {string} paraId - paragraph id.
 * @param {{ locked?: boolean }} patch - change.
 * @returns {Record<string, unknown>} stored overrides.
 */
export function writeOverride(paraId, patch) {
  const all = readOverrides()
  const current = typeof all[paraId] === 'object' && all[paraId] !== null ? all[paraId] : {}
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() }
  all[paraId] = next
  mkdirSync(RUNTIME_DIR, { recursive: true })
  writeFileSync(OVERRIDES_FILE, `${JSON.stringify(all, null, 2)}\n`, 'utf8')
  return all
}

/**
 * One paragraph's material for the conversation.
 * @param {Record<string, any>} doc - assembled document.
 * @param {string} paraId - paragraph id.
 * @param {Record<string, any> | null} plan - prescription item, if any.
 * @returns {Record<string, any> | null} block.
 */
function blockFor(doc, paraId, plan) {
  const paragraph = (doc?.paragraphs ?? []).find((item) => item.id === paraId)
  if (paragraph === undefined) return null
  const score = paragraph.score ?? {}
  return {
    paraId,
    inBody: paragraph.inBody === true,
    kind: paragraph.kind,
    chars: paragraph.original.length,
    original: paragraph.original,
    current: paragraph.text,
    fused: score.fused ?? null,
    band: score.band ?? '',
    hot: (Array.isArray(score.sentences) ? score.sentences : [])
      .filter((sentence) => Number(sentence.p) >= 0.45 && typeof sentence.text === 'string')
      .slice(0, 4),
    hits: Array.isArray(plan?.hits) ? plan.hits : [],
    protectedSpans: Array.isArray(plan?.protectedSpans) ? plan.protectedSpans : [],
    forbid: Array.isArray(plan?.forbid) ? plan.forbid : [],
    locked: false,
    state: paragraph.rewritten?.state ?? '',
  }
}

/**
 * Composition of the context message.
 * @param {object} options - context inputs.
 * @param {Array<Record<string, any>>} options.blocks - selected paragraphs.
 * @param {'single'|'multi'|'doc'} options.scope - chosen scope.
 * @param {Array<Record<string, any>>} options.outline - body outline for doc scope.
 * @param {string} options.skillName - selected skill name.
 * @param {string} options.methodName - selected method name.
 * @param {number} options.maxTokens - model output budget, echoed to the model.
 * @returns {string} message text.
 */
function contextMessage({ blocks, scope, outline, skillName, methodName, maxTokens }) {
  const lines = []
  const scopeLabel = scope === 'single' ? '单段' : scope === 'multi' ? `多段（${blocks.length} 段）` : `全文（大纲可见，逐段改写只针对选中的 ${blocks.length} 段）`
  lines.push(`【当前范围】${scopeLabel}`)
  lines.push(`【当前技能】${skillName}　【当前方式】${methodName}`)
  lines.push('')
  let budget = BLOCK_BUDGET
  for (const block of blocks) {
    const header = [
      `=== 段落 ${block.paraId}`,
      `（${block.inBody ? '正文' : '正文之外'}．${block.kind}．${block.chars} 字`,
      block.fused === null ? '' : `．综合痕迹 ${Number(block.fused).toFixed(3)} ${block.band}`,
      block.state.length > 0 ? `．当前状态 ${block.state}` : '',
      '）',
    ].join('')
    lines.push(header)
    lines.push('原文：')
    const original = String(block.original ?? '')
    const slice = original.length > budget ? `${original.slice(0, budget)}\n……（这一段太长，已截断 ${original.length - budget} 字）` : original
    budget -= slice.length
    lines.push(slice)
    if (block.current !== block.original) {
      lines.push('当前版本（已经改过）：')
      lines.push(String(block.current).slice(0, Math.min(2000, Math.max(0, budget))))
      budget -= Math.min(2000, block.current.length)
    }
    if (block.hot.length > 0) {
      lines.push('被判为机器痕迹最重的句子：')
      for (const sentence of block.hot) lines.push(`- ${Number(sentence.p).toFixed(2)}｜${sentence.text}`)
    }
    if (block.hits.length > 0) {
      lines.push(`规则引擎命中：${block.hits.map((hit) => `${hit.pattern}→${hit.action}`).join('；')}`)
    }
    lines.push(`保护片段（必须逐字保留）：${block.protectedSpans.length === 0 ? '无' : block.protectedSpans.join(' ｜ ')}`)
    if (block.forbid.length > 0) lines.push(`禁止：${block.forbid.join('、')}`)
    lines.push('')
    if (budget <= 400) {
      lines.push('（上下文预算已用完，后面的段落不再展开）')
      break
    }
  }
  if (scope === 'doc' && outline.length > 0) {
    lines.push('【整篇正文大纲】（只作参考：判断上下文是否连贯、有没有整节都一个腔调）')
    let left = DIGEST_BUDGET
    for (const item of outline) {
      const head = `${item.paraId}${item.heading ? ` 〔${item.heading}〕` : ''}｜${item.fused === null ? '—' : Number(item.fused).toFixed(2)}｜${item.heading ? '' : `${item.preview}`}`
      if (head.length > left) break
      lines.push(head)
      left -= head.length + 1
    }
    lines.push('')
  }
  lines.push(`作者接下来会和你讨论。你的输出预算上限 ${maxTokens} tokens。`)
  return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n')
}

/**
 * Body outline for document scope.
 * @param {Record<string, any>} doc - assembled document.
 * @returns {Array<Record<string, any>>} outline rows.
 */
function bodyOutline(doc) {
  const rows = []
  let heading = ''
  for (const paragraph of doc?.paragraphs ?? []) {
    if (paragraph.kind === 'heading') {
      heading = paragraph.text
      continue
    }
    if (paragraph.inBody !== true || paragraph.kind !== 'body') continue
    rows.push({
      paraId: paragraph.id,
      heading,
      fused: paragraph.score?.fused ?? null,
      preview: `${paragraph.text.slice(0, 26)}${paragraph.text.length > 26 ? '…' : ''}`,
    })
  }
  return rows
}

/**
 * Run one conversation turn with the chosen scope.
 * @param {object} options - call options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {string[]} options.paraIds - paragraphs in scope.
 * @param {'single'|'multi'|'doc'} [options.scope] - scope label.
 * @param {number} [options.round] - round whose draft supplies current text.
 * @param {string} [options.tag] - detection tag.
 * @param {string} [options.skillId] - selected skill.
 * @param {string} [options.methodId] - selected method.
 * @param {Array<{ role: string, text: string }>} options.messages - conversation so far.
 * @returns {Promise<{ reply: string, suggestion: string | null, scope: string, seen: string[], failure: string | null, usage: Record<string, number> | null }>} outcome.
 */
export async function coachTurn({ ctx, settings, paraIds, scope, round, tag, skillId, methodId, messages }) {
  const root = settings.root
  const ids = Array.isArray(paraIds) ? paraIds.filter((id) => typeof id === 'string' && id.length > 0) : []
  if (ids.length === 0) {
    return { reply: '', suggestion: null, scope: scope ?? 'single', seen: [], failure: '先在文档里选一段', usage: null }
  }
  const doc = buildDocument(root, { tag, round, includeAbstract: settings.includeAbstract === true })
  if (doc === null) return { reply: '', suggestion: null, scope: scope ?? 'single', seen: [], failure: '还没有段落表', usage: null }
  const planRound = Math.max(0, (round ?? 1) - 1)
  const plan = buildPlan(root, planRound)
  const planMap = new Map((plan?.items ?? []).map((item) => [item.paraId, item]))
  const blocks = ids
    .map((id) => blockFor(doc, id, planMap.get(id) ?? null))
    .filter((block) => block !== null)
  if (blocks.length === 0) return { reply: '', suggestion: null, scope: scope ?? 'single', seen: [], failure: '选中的段落不在这一篇里', usage: null }
  const overrides = readOverrides()
  for (const block of blocks) block.locked = overrides[block.paraId]?.locked === true

  const skill = resolveSkill(root, skillId ?? 'polish-academic-zh')
  const methodName = methodId === 'rhythm' ? '只调节奏' : methodId === 'structure' ? '只改结构' : methodId === 'trim' ? '只删不改' : methodId === 'sentences' ? '只改高风险句' : '整段重写'
  const route = await resolveRouteSafe(ctx, settings)
  if (route.error !== null) return { reply: '', suggestion: null, scope: scope ?? 'single', seen: [], failure: route.error, usage: null }
  const { system: packSystem, chars: packChars, files: packFiles } = buildContextPack({
    root,
    skillId: skill.id,
    methodId: methodId ?? 'rewrite',
    paragraph: { original: blocks.map((block) => block.text ?? '').join('\n'), heading: blocks[0]?.heading ?? '' },
    plan: planMap.get(blocks[0].paraId) ?? null,
    context: null,
    profile: 'chat',
  })
  const system = packSystem
  const history = [
    {
      role: 'user',
      content: [{
        type: 'text',
        text: contextMessage({
          blocks,
          scope: scope === 'doc' ? 'doc' : blocks.length > 1 ? 'multi' : 'single',
          outline: scope === 'doc' ? bodyOutline(doc) : [],
          skillName: skill.name,
          methodName,
          maxTokens: Math.min(Number(settings.maxTokens) || 1600, 2000),
        }),
      }],
    },
    ...messages.map((message) => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: [{ type: 'text', text: String(message.text ?? '') }],
    })),
  ]
  const outcome = await callModel({
    ctx,
    provider: route.provider,
    model: route.model,
    system: `${system}\n\n${COACH_LAYER}`,
    messages: history,
    temperature: Math.min(0.65, Number(settings.temperature) + 0.15),
    maxTokens: Math.min(Number(settings.maxTokens) || 1600, 2200),
  })
  if (outcome.failure !== null) {
    return { reply: outcome.text ?? '', suggestion: null, scope: scope ?? 'single', seen: ids, failure: outcome.failure, usage: outcome.usage }
  }
  const match = SUGGESTION_FENCE.exec(outcome.text ?? '')
  const suggestion = match === null ? null : match[1].trim()
  return {
    reply: (outcome.text ?? '').trim(),
    suggestion,
    scope: scope ?? 'single',
    seen: blocks.map((block) => block.paraId),
    context: { chars: packChars, files: packFiles.map((file) => file.path) },
    failure: null,
    usage: outcome.usage,
  }
}

/**
 * Accept one candidate into the round draft (kept for the API's single-item path).
 * @param {object} options - accept options.
 * @param {string} options.root - SOP root.
 * @param {number} options.round - round index.
 * @param {string} options.paraId - paragraph id.
 * @param {string} options.text - accepted text.
 * @param {string} [options.state] - verification state.
 * @param {string} [options.reason] - why it changed.
 * @returns {Record<string, any>} updated draft summary.
 */
export function acceptRewrite({ root, round, paraId, text, state, reason }) {
  return writeDraftEntry({
    root,
    round,
    paraId,
    text,
    state: state ?? 'VERIFIED',
    reason: reason ?? '作者在插件里采纳的改写',
    extra: { source: 'coach' },
  })
}

/**
 * Fidelity check re-exported so `api.js` can gate a candidate it received instead
 * of asking the model twice.
 * @param {string} before - source text.
 * @param {string} after - candidate text.
 * @param {string[]} spans - protected spans.
 * @returns {Record<string, any>} verdict.
 */
export function verifyCandidate(before, after, spans) {
  return checkFidelity(before, after, spans)
}

/**
 * Parse a JSON object out of a chat reply, for the console's "just give me the
 * text" path.
 * @param {string} raw - model text.
 * @returns {Record<string, any> | null} parsed object.
 */
export function parseReplyJson(raw) {
  return parseLooseJson(raw)
}

/**
 * Resolve the provider/model pair without importing the heavier catalog helper.
 * @param {any} ctx - host context.
 * @param {Record<string, any>} settings - effective settings.
 * @returns {Promise<{ provider: string, model: string, error: string | null }>} route.
 */
async function resolveRouteSafe(ctx, settings) {
  const llm = ctx.get?.('llm') ?? ctx.llm
  if (llm === undefined || llm === null) return { provider: '', model: '', error: 'ctx.llm 不可用' }
  let routes = []
  try {
    routes = llm.listProviders() ?? []
  } catch (error) {
    return { provider: '', model: '', error: error?.message ?? String(error) }
  }
  if (routes.length === 0) return { provider: '', model: '', error: '没有可用的模型提供方' }
  const provider = routes.find((entry) => entry.id === settings.provider) ?? routes[0]
  let models = []
  try {
    models = (await llm.listModels(provider.id)) ?? []
  } catch {
    models = []
  }
  const model = models.find((entry) => entry.id === settings.model) ?? models[0]
  if (model === undefined) return { provider: provider.id, model: '', error: `${provider.id} 没有公布任何模型` }
  return { provider: provider.id, model: model.id, error: null }
}

/**
 * Whether a paragraph is locked by the reader.
 * @param {string} paraId - paragraph id.
 * @returns {boolean} locked.
 */
export function isLocked(paraId) {
  return readOverrides()[paraId]?.locked === true
}

/** Whether an override file exists at all. */
export function hasOverrides() {
  return existsSync(OVERRIDES_FILE)
}

/** Absolute path of the overrides document, for diagnostics. */
export const OVERRIDES_PATH = OVERRIDES_FILE

/**
 * Read the raw override document text (kept for diagnostics).
 * @returns {string} file content or an empty string.
 */
export function readOverridesRaw() {
  try {
    return readFileSync(OVERRIDES_FILE, 'utf8')
  } catch {
    return ''
  }
}