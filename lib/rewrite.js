/**
 * Paragraph-level rewriting with quality gates.
 *
 * The batch pass in `ai.js` rewrites whatever the deterministic prescription
 * lists — usually two or three paragraphs — and that is why the page used to
 * look like nothing happened. This module drives the interactive path instead:
 * the page asks for one paragraph at a time, sees before/after, and decides.
 *
 * Three gates run on every candidate before it is offered to the reader:
 *  1. fidelity  — protected spans, citations, numbers, Latin terms, length band;
 *  2. movement — character-bigram similarity against the source, so a
 *     synonym-swap that "looks rewritten" is rejected and retried;
 *  3. evidence  — the prompt carries the actual risky sentences and the rule
 *     engine's hit list, not just "make it less like a machine".
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { recipeClause as recipeClauseFn, scienceTrigger, comboById, normalizeRecipe } from './recipes.js'
import { RUNTIME_DIR } from './config.js'
import { buildDocument, buildPlan, readParagraphs, resolveBodyRange } from './engine.js'
import { callModel, checkFidelity, parseLooseJson, RE_CITATION, RE_NUMBER } from './ai.js'
import { buildContextPack, contextLine } from './context.js'
import { currentText, writeDraftEntry, writeDraftStructure } from './draftops.js'

/** Latin/abbreviation tokens that must survive a rewrite verbatim. */
const RE_TERM = /[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*/g

/** Similarity above which a candidate counts as "not really rewritten". */
const MOVEMENT_LIMIT = 0.86

/** Accepted length change band, relative to the source paragraph. */
const LENGTH_BAND = [0.70, 1.38]

/** Paragraphs shorter than this are not worth a rewrite call. */
const MIN_CHARS = 60

/**
 * Character-bigram Jaccard similarity of two texts.
 * @param {string} a - source text.
 * @param {string} b - candidate text.
 * @returns {number} 0 (fully different) to 1 (identical).
 */
export function similarity(a, b) {
  const norm = (value) => String(value ?? '').replace(/[\s，。；：、！？,.;:!?“”"'（）()《》【】—…·]/g, '')
  const left = norm(a)
  const right = norm(b)
  if (left.length === 0 || right.length === 0) return 0
  if (left === right) return 1
  const grams = (value) => {
    const set = new Set()
    for (let index = 0; index + 1 < value.length; index += 1) set.add(value.slice(index, index + 2))
    return set
  }
  const first = grams(left)
  const second = grams(right)
  let shared = 0
  for (const gram of first) if (second.has(gram)) shared += 1
  const union = first.size + second.size - shared
  return union === 0 ? 0 : shared / union
}

/**
 * Everything a rewrite must keep: the prescription's spans plus citations,
 * numbers and Latin terms found in the source.
 * @param {string} text - source paragraph.
 * @param {Record<string, any> | null} plan - prescription item.
 * @returns {string[]} protected spans, longest first.
 */
export function collectProtected(text, plan) {
  const spans = new Set()
  for (const span of Array.isArray(plan?.protectedSpans) ? plan.protectedSpans : []) {
    if (typeof span === 'string' && span.trim().length > 0) spans.add(span.trim())
  }
  for (const match of String(text ?? '').match(RE_CITATION) ?? []) spans.add(match)
  for (const match of String(text ?? '').match(RE_NUMBER) ?? []) {
    const trimmed = match.trim()
    if (trimmed.length > 0) spans.add(trimmed)
  }
  for (const match of String(text ?? '').match(RE_TERM) ?? []) {
    if (match.length >= 3 && /[A-Z]/.test(match)) spans.add(match)
  }
  return [...spans].filter((span) => span.length <= 60).sort((a, b) => b.length - a.length).slice(0, 60)
}

/**
 * Locate one paragraph in the assembled document.
 * @param {Record<string, any>} doc - payload from `buildDocument`.
 * @param {string} paraId - paragraph id.
 * @returns {Record<string, any> | null} paragraph record.
 */
function findParagraph(doc, paraId) {
  return (doc?.paragraphs ?? []).find((item) => item.id === paraId) ?? null
}

/**
 * The neighbouring text that keeps a rewrite anchored to its section.
 * @param {Record<string, any>} doc - assembled document.
 * @param {string} paraId - paragraph id.
 * @returns {{ heading: string, previous: string, next: string }} context.
 */
function neighbours(doc, paraId) {
  const paragraphs = doc?.paragraphs ?? []
  const index = paragraphs.findIndex((item) => item.id === paraId)
  if (index === -1) return { heading: '', previous: '', next: '' }
  let heading = ''
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    if (paragraphs[cursor].kind === 'heading') {
      heading = paragraphs[cursor].text
      break
    }
  }
  const tail = (text) => (typeof text === 'string' ? `${text.slice(0, 32)}${text.length > 32 ? '…' : ''}` : '')
  return {
    heading,
    previous: index > 0 ? tail(paragraphs[index - 1].text) : '',
    next: index + 1 < paragraphs.length ? tail(paragraphs[index + 1].text) : '',
  }
}

/**
 * The risky sentences the prompt should point at.
 * @param {Record<string, any> | null} paragraph - paragraph record.
 * @returns {Array<{ text: string, p: number }>} up to four sentence scores.
 */
function hotSentences(paragraph) {
  const sentences = Array.isArray(paragraph?.score?.sentences) ? paragraph.score.sentences : []
  return sentences
    .filter((sentence) => typeof sentence?.text === 'string' && Number(sentence.p) >= 0.45 && sentence.text.length >= 6)
    .slice(0, 4)
    .map((sentence) => ({ text: sentence.text, p: Number(sentence.p) }))
}

/**
 * User message for one rewrite call.
 * @param {object} options - prompt inputs.
 * @param {Record<string, any>} options.paragraph - paragraph record.
 * @param {Record<string, any> | null} options.plan - prescription item.
 * @param {string[]} options.protectedSpans - spans to preserve.
 * @param {{ heading: string, previous: string, next: string }} options.context - neighbours.
 * @param {string} options.instruction - the reader's own sentence, possibly empty.
 * @param {number} options.attempt - retry counter.
 * @param {string[]} options.previousIssues - why the last attempt was rejected.
 * @returns {string} prompt.
 */
/**
 * 结构改写的边界（与 00_config/sop.yaml 的 structure 段同值）。
 * 数据主导段允许拆段 / 段间插解释，但数字、引文、术语的多重集合必须整体守恒。
 */
const STRUCTURE = { maxParts: 3, minPartChars: 40, insertMaxChars: 150, ratio: [0.85, 2.2] }

/**
 * 多重集合计数（数字/引文这类必须逐次出现的元素）。
 * @param {string} text - source text.
 * @param {RegExp} pattern - token pattern.
 * @returns {Map<string, number>} counts.
 */
function countTokens(text, pattern) {
  const counts = new Map()
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
  let match = re.exec(text)
  while (match !== null) {
    const token = match[0].replace(/\s+/g, '')
    counts.set(token, (counts.get(token) ?? 0) + 1)
    match = re.exec(text)
  }
  return counts
}

/**
 * 段组级保真：把拆开的多段与插段合起来和原文比。
 * @param {string} before - original paragraph.
 * @param {string[]} parts - split parts.
 * @param {string} insert - inserted explanation paragraph.
 * @param {string[]} protectedSpans - spans to preserve verbatim.
 * @returns {{ ok: boolean, reasons: string[], detail: Record<string, any> }} verdict.
 */
function checkGroupFidelity(before, parts, insert, protectedSpans) {
  const merged = [...parts, insert ?? ''].filter((item) => item.length > 0).join('\n')
  const reasons = []
  const missingSpans = (Array.isArray(protectedSpans) ? protectedSpans : [])
    .filter((span) => typeof span === 'string' && span.length > 0 && !merged.includes(span))
  if (missingSpans.length > 0) reasons.push(`保护片段缺失：${missingSpans.slice(0, 5).join('、')}`)

  const numberDiff = []
  const beforeNumbers = countTokens(before, RE_NUMBER)
  const afterNumbers = countTokens(merged, RE_NUMBER)
  for (const [token, count] of beforeNumbers) {
    const got = afterNumbers.get(token) ?? 0
    if (got !== count) numberDiff.push(`${token}×${count}→${got}`)
  }
  for (const [token, count] of afterNumbers) {
    if (!beforeNumbers.has(token)) numberDiff.push(`新增 ${token}×${count}`)
  }
  if (numberDiff.length > 0) reasons.push(`数字多重集不一致：${numberDiff.slice(0, 6).join('、')}`)

  const insertNumbers = countTokens(insert ?? '', RE_NUMBER).size
  if (insertNumbers > 0) reasons.push('插段里出现了原文没有的数字：解释句不许带数据')

  const citationDiff = []
  const beforeCitations = countTokens(before, RE_CITATION)
  const afterCitations = countTokens(merged, RE_CITATION)
  for (const [token, count] of beforeCitations) {
    const got = afterCitations.get(token) ?? 0
    if (got !== count) citationDiff.push(`${token}×${count}→${got}`)
  }
  for (const [token] of afterCitations) {
    if (!beforeCitations.has(token)) citationDiff.push(`新增 ${token}`)
  }
  if (citationDiff.length > 0) reasons.push(`引用多重集不一致：${citationDiff.slice(0, 6).join('、')}`)

  const beforeTerms = new Set((before.match(RE_TERM) ?? []).filter((token) => token.length >= 3 && /[A-Z]/.test(token)))
  const lostTerms = [...beforeTerms].filter((token) => !merged.includes(token))
  if (lostTerms.length > 0) reasons.push(`术语丢失：${lostTerms.slice(0, 6).join('、')}`)

  const ratio = merged.length / Math.max(1, before.length)
  if (ratio < STRUCTURE.ratio[0] || ratio > STRUCTURE.ratio[1]) {
    reasons.push(`段组字数变化 ${ratio.toFixed(2)} 倍，超出 ${STRUCTURE.ratio[0]}–${STRUCTURE.ratio[1]} 倍`)
  }
  return { ok: reasons.length === 0, reasons, detail: { numberDiff, citationDiff, lostTerms, missingSpans, lengthRatio: Number(ratio.toFixed(2)) } }
}

/** 单段改写 / 结构改写的用户提示词。 */
function buildPrompt({ paragraph, plan, protectedSpans, context, instruction, attempt, previousIssues, recipeClauseText, autoScience, structural }) {
  const score = paragraph.score ?? {}
  const hits = Array.isArray(plan?.hits) ? plan.hits : []
  const hot = hotSentences(paragraph)
  const lines = [
    structural !== null && structural !== false
      ? `【结构改写模式：${structural === 'split' ? '可拆段' : '只插解释，不许拆'}】输出必须是 {"parts": [...], "insert": "插在最后的解释段（可空）", "reason": "..."}；不要输出 rewritten 字段。`
      : '',
    `段落编号：${paragraph.id}　字数：${paragraph.original.length}`,
    context.heading.length > 0 ? `所在小节：${context.heading}` : '',
    context.previous.length > 0 ? `上一段开头：${context.previous}` : '',
    context.next.length > 0 ? `下一段开头：${context.next}` : '',
    '',
    autoScience ? '只改下面这一段原文；技能与参考文件里的范文只是文体参考，不能用它们的内容替换原文的研究对象、数据或结论。' : '',
    '原文：',
    paragraph.original,
    '',
    `检测：综合痕迹分 ${score.fused === null || score.fused === undefined ? '未知' : Number(score.fused).toFixed(3)}（${score.band ?? '未分档'}）`,
  ]
  if (hot.length > 0) {
    lines.push('', '被判为机器痕迹最重的句子（优先拆开它们的句式）：')
    for (const sentence of hot) lines.push(`- ${Number(sentence.p).toFixed(2)}｜${sentence.text}`)
  }
  if (hits.length > 0) {
    lines.push('', '规则引擎命中的痕迹与建议动作：')
    for (const hit of hits) lines.push(`- ${hit.pattern}${hit.evidence ? `（${hit.evidence}）` : ''} → ${hit.action}`)
  }
  lines.push('', `保护片段（必须逐字保留）：${protectedSpans.length === 0 ? '无' : protectedSpans.join(' ｜ ')}`)
  if (Array.isArray(plan?.forbid) && plan.forbid.length > 0) lines.push(`禁止：${plan.forbid.join('、')}`)
  if (typeof recipeClauseText === 'string' && recipeClauseText.trim().length > 0) {
    lines.push('', recipeClauseText.trim(), '配方是工序顺序，不是替换要求：每一步只做它点名的那件事，做完自检有没有引入新的短句串或标签化。')
  }
  if (instruction.length > 0) lines.push('', `作者的要求（优先满足，但不能违反四条铁律）：${instruction}`)
  if (attempt > 1 && previousIssues.length > 0) {
    lines.push('', `上一次尝试不合格，原因：${previousIssues.join('；')}。这次必须避开这些问題，并把改动做够。`)
  }
  if (structural !== null && structural !== false) {
    lines.push(
      '',
      structural === 'split'
        ? '这一段属于数据主导段，允许改结构（SOP 已放开）：'
        : '这一段属于数据主导段，但原文不够长、拆了会更热（实测），所以本轮只插解释、不许拆段：',
    )
    if (structural === 'split') {
      lines.push(
        '- 把它拆成 2–3 个自然段（parts），每段 ≥ 40 字，且承载数字的那一段 ≥ 120 字；'
          + '数字、百分比、引文、术语、引号原话逐字保留，拆开后所有段合起来的出现次数必须与原文完全一致；',
      )
    } else {
      lines.push('- parts 只写 1 段（等于原文改写），不许拆；改写幅度控制在 1.3 倍以内；')
    }
    lines.push(
      '- 再插 1 段解释（insert，可空）：只写这一段数据是什么量（口径）、在什么条件下成立（条件）、'
        + '这组取值意味着什么（读法）；不许出现任何新的数字或引用，≤ 150 字；不许编造原文没有的结论；',
      '- 不要加小标题、不要换研究对象；',
      '',
      structural === 'split'
        ? '输出 JSON：{"parts": ["第一段", "第二段"], "insert": "插在最后的解释段（可空字符串）", "reason": "为什么这样拆", "actions": ["结构动作"]}。'
        : '输出 JSON：{"parts": ["改写后的整段"], "insert": "插在段后的解释段（可空字符串）", "reason": "为什么这样插", "actions": ["结构动作"]}。',
    )
    return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n')
  }
  lines.push('', '请按本次技能与方式改写这一段，输出要求的 JSON 对象。')
  return lines.filter((line, index, all) => !(line === '' && all[index - 1] === '')).join('\n')
}

/**
 * Compose one rewriting pass for a single paragraph, without writing anything.
 * @param {object} options - call options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {string} options.paraId - paragraph id.
 * @param {number} [options.round] - draft round the reader is working in.
 * @param {string} [options.tag] - detection tag to read scores from.
 * @param {string} [options.skillId] - selected skill.
 * @param {string} [options.methodId] - selected method.
 * @param {string} [options.instruction] - the reader's own sentence.
 * @returns {Promise<Record<string, any>>} candidate record.
 */
export async function rewriteOne({ ctx, settings, paraId, round, tag, skillId, methodId, instruction, recipe, forcePlain }) {
  const root = settings.root
  const doc = buildDocument(root, { tag, round, includeAbstract: settings.includeAbstract === true })
  const paragraph = findParagraph(doc, paraId)
  if (paragraph === null) return { ok: false, error: `找不到段落 ${paraId}` }
  if ((paragraph.original ?? '').trim().length === 0) return { ok: false, error: '这一段是空的，没有可改写的内容' }

  const plan = buildPlan(root, Math.max(0, (round ?? 1) - 1))?.items?.find((item) => item.paraId === paraId)
    ?? buildPlan(root, round ?? 1)?.items?.find((item) => item.paraId === paraId)
    ?? null
  const protectedSpans = collectProtected(paragraph.original, plan)
  // 数据主导的段落（受保护字段过半或数值撑起主干）强制走科研写作解读，
  // 不论页面上点了哪套菜：普通配方会把数字串和引文拆散。
  const trigger = scienceTrigger({
    text: paragraph.original,
    protected_spans: readParagraphs(root).get(paraId)?.protected_spans ?? [],
  })
  const autoScience = trigger.forced
  // 结构改写的两种模式（2026-11-29 实测）：
  //   split  原文 ≥300 字才允许拆——拆短了数字段会让 D1/D3 反升（P178 116 字时 d1 0.78、fused 0.80）
  //   insert 其余数据段只插解释（稀释判分字数），不动段落本身
  const splitAllowed = paragraph.original.length >= 300 || trigger.digits < 8
  const structural = forcePlain === true
    ? null
    : autoScience === true ? (splitAllowed ? 'split' : 'insert') : null
  const effectiveRecipe = autoScience
    ? normalizeRecipe(comboById('combo-S1')) ?? recipe ?? null
    : recipe ?? null
  const context = neighbours(doc, paraId)
  // Context loading is its own stage: the rules window, the skill's reference
  // files and the method clause are assembled and measured before the model runs.
  const pack = buildContextPack({
    root,
    skillId,
    methodId,
    paragraph,
    plan,
    protectedSpans,
    context,
    profile: 'rewrite',
  })
  const system = pack.system
  const skill = pack.skill
  const method = pack.method
  const recipeClauseText = typeof recipeClauseFn === 'function'
    ? recipeClauseFn(effectiveRecipe, { autoScience })
    : ''
  const route = await resolveRoute(ctx, settings)
  if (route.error !== null) return { ok: false, error: route.error }

  const started = Date.now()
  let attempt = 0
  let issues = []
  let best = null
  while (attempt < 2) {
    attempt += 1
    const outcome = await callModel({
      ctx,
      provider: route.provider,
      model: route.model,
      system,
      user: buildPrompt({
        paragraph,
        plan,
        protectedSpans,
        context,
        instruction: String(instruction ?? '').trim(),
        attempt,
        previousIssues: issues,
        recipeClauseText,
        autoScience,
        structural,
      }),
      temperature: attempt === 1 ? settings.temperature : Math.min(0.75, Number(settings.temperature) + 0.2),
      maxTokens: settings.maxTokens,
    })
    if (outcome.failure !== null) return { ok: false, error: outcome.failure }
    let parsed = parseLooseJson(outcome.text)
    if (parsed === null || typeof parsed.rewritten !== 'string' || parsed.rewritten.trim().length === 0) {
      parsed = await repairOnce({ ctx, route, system, raw: outcome.text, settings })
    }
    const rewritten = typeof parsed?.rewritten === 'string' ? parsed.rewritten.trim() : ''
    const rawParts = Array.isArray(parsed?.parts)
      ? parsed.parts.map((item) => String(item ?? '').trim()).filter((item) => item.length > 0).slice(0, STRUCTURE.maxParts)
      : []
    // 结构模式下模型常顺手给 rewritten；若它用空行分了段，就按空行还原成 parts。
    if (structural !== null && structural !== false && rawParts.length === 0 && rewritten.includes('\n\n')) {
      const derived = rewritten.split(/\n{2,}/).map((item) => item.trim()).filter((item) => item.length > 0)
      if (derived.length > 1 && derived.length <= STRUCTURE.maxParts) rawParts.push(...derived)
    }
    if (structural === 'insert' && rawParts.length > 1) {
      issues = ['这一段只允许插解释、不许拆段（原文不够长，拆了会更热）']
      if (attempt >= 2) break
      continue
    }
    if (structural === 'split' && rawParts.length < 2) {
      // 只有 split 模式要求真的拆开；insert 模式允许只给整段 rewritten + 一段解释。
      issues = ['拆段模式下必须给 2–3 段 parts']
      if (attempt >= 2) break
      continue
    }
    const insertText = typeof parsed?.insert === 'string' ? parsed.insert.trim() : ''
    const splitMode = rawParts.length > 1
    const insertMode = !splitMode && insertText.length > 0
    const singlePart = rawParts.length === 1 ? rawParts[0] : ''
    if (rewritten.length === 0 && rawParts.length === 0) {
      issues = ['模型没有按 JSON 返回改写结果']
      continue
    }
    const baseText = splitMode ? rawParts.join('\n\n') : (singlePart.length > 0 ? singlePart : rewritten)
    const structuralOk = !splitMode || rawParts.every((part) => part.length >= STRUCTURE.minPartChars)
    const insertOk = insertText.length === 0 || insertText.length <= STRUCTURE.insertMaxChars
    const mergedText = insertText.length > 0 ? `${baseText}\n\n${insertText}` : baseText
    const grouped = splitMode || insertMode
    const fidelity = grouped
      ? checkGroupFidelity(paragraph.original, splitMode ? rawParts : [baseText], insertText, protectedSpans)
      : checkFidelity(paragraph.original, baseText, protectedSpans)
    if (!structuralOk) fidelity.reasons.push(`拆出的段太短（每段需 ≥ ${STRUCTURE.minPartChars} 字）`)
    if (!insertOk) fidelity.reasons.push(`插段 ${insertText.length} 字，超过 ${STRUCTURE.insertMaxChars} 字上限`)
    if (!structuralOk || !insertOk) fidelity.ok = false
    const movement = similarity(paragraph.original, mergedText.replace(/\n+/g, ''))
    const ratio = mergedText.length / Math.max(1, paragraph.original.length)
    const tooSimilar = movement > MOVEMENT_LIMIT
    const band = grouped ? STRUCTURE.ratio : LENGTH_BAND
    const tooFar = ratio < band[0] || ratio > band[1]
    const candidate = {
      ok: true,
      paraId,
      before: paragraph.original,
      after: mergedText,
      structural: splitMode,
      insertOnly: insertMode,
      parts: splitMode ? rawParts : null,
      insert: insertText.length > 0 ? insertText : null,
      reason: typeof parsed?.reason === 'string' ? parsed.reason : '',
      actions: Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 6).map(String) : [],
      riskSelf: typeof parsed?.risk_self === 'string' ? parsed.risk_self : '',
      fidelity,
      similarity: Number(movement.toFixed(3)),
      lengthRatio: Number(ratio.toFixed(2)),
      tooSimilar,
      state: fidelity.ok && !tooSimilar && !tooFar ? 'VERIFIED' : 'UNVERIFIED',
      skill: { id: skill.id, name: skill.name, source: skill.source, fallback: skill.missing === true },
    recipe: effectiveRecipe,
      autoScience,
      protectedRatio: Number(trigger.ratio.toFixed(3)),
      method: { id: method.id, name: method.name },
      context: {
        line: contextLine(pack),
        chars: pack.chars,
        loaded: pack.loaded,
        sections: pack.sections,
        files: pack.files,
        notes: pack.notes,
        data: pack.data,
      },
      provider: route.provider,
      model: route.model,
      attempt,
      fusedBefore: paragraph.score?.fused ?? null,
      bandBefore: paragraph.score?.band ?? '',
      chars: { before: paragraph.original.length, after: mergedText.length },
      elapsedMs: Date.now() - started,
      usage: outcome.usage,
    }
    if (best === null || candidate.state === 'VERIFIED') best = candidate
    if (candidate.state === 'VERIFIED') return best
    issues = [
      ...fidelity.reasons,
      tooSimilar ? `改动幅度太小（相似度 ${Math.round(movement * 100)}%，要求 ≤ ${Math.round(MOVEMENT_LIMIT * 100)}%）` : '',
      tooFar ? `字数变化 ${candidate.lengthRatio} 倍，超出 ${band[0]}–${band[1]} 倍区间` : '',
    ].filter((item) => item.length > 0)
    if (attempt >= 2) break
  }
  if (best !== null) return { ...best, retried: best.attempt > 1, issues }
  // 结构模式两次都没拿到合法对象时，退回普通整段改写再试一次：宁可少拆一段，
  // 也不要让"一键修复"在格式不合上原地失败。
  if (structural !== null && forcePlain !== true) {
    const plain = await rewriteOne({ ctx, settings, paraId, round, tag, skillId, methodId, instruction, recipe, forcePlain: true })
    return { ...plain, structuralFallback: true }
  }
  return { ok: false, error: issues.length > 0 ? issues.join('；') : '两次尝试都没有得到可用改写' }
}

/**
 * Ask the model to restate a non-JSON answer as the required object.
 * @param {object} options - repair inputs.
 * @param {any} options.ctx - host context.
 * @param {{ provider: string, model: string }} options.route - resolved route.
 * @param {string} options.system - the same system prompt.
 * @param {string} options.raw - the model's first answer.
 * @param {Record<string, any>} options.settings - effective settings.
 * @returns {Record<string, any> | null} parsed object.
 */
async function repairOnce({ ctx, route, system, raw, settings }) {
  // A correct object wrapped in prose needs no second call: `parseLooseJson`
  // already cuts the object out of the answer.
  const direct = parseLooseJson(raw)
  if (direct !== null && typeof direct.rewritten === 'string') return direct
  const outcome = await callModel({
    ctx,
    provider: route.provider,
    model: route.model,
    system,
    user: [
      '下面是你上一条回答，它不是要求的 JSON 对象（或缺少 rewritten 字段）。',
      '请把同一次改写整理成要求的 JSON 对象，只输出该对象：',
      '',
      String(raw ?? '').slice(0, 8000),
    ].join('\n'),
    temperature: 0.1,
    maxTokens: settings.maxTokens,
  })
  return parseLooseJson(outcome.text ?? '')
}

/**
 * Which paragraphs a pass should touch, ordered by where it pays off first.
 * @param {object} options - selection options.
 * @param {string} options.root - SOP root.
 * @param {number} [options.round] - draft round.
 * @param {string} [options.tag] - detection tag.
 * @param {'single'|'multi'|'doc'} [options.scope] - selection scope.
 * @param {string[]} [options.paraIds] - explicit ids, used by single/multi.
 * @param {number} [options.limit] - cap for document scope.
 * @param {number} [options.floor] - minimum fused score for document scope.
 * @param {boolean} [options.includeAbstract] - count the abstract as body.
 * @returns {Record<string, any>} target list and the reasons behind it.
 */
export function rewriteTargets({ root, round, tag, scope, paraIds, limit, floor, includeAbstract }) {
  const doc = buildDocument(root, { tag, round, includeAbstract: includeAbstract === true })
  if (doc === null) return { ok: false, error: '还没有段落表', targets: [] }
  const paragraphs = doc.paragraphs ?? []
  const byId = new Map(paragraphs.map((item) => [item.id, item]))
  const overrides = readOverrides()
  const locked = (id) => overrides[id]?.locked === true
  const eligible = (item) => item !== null
    && item.inBody === true
    && item.kind === 'body'
    && item.protected !== true
    && item.skip !== true
    && !locked(item.id)
    && (item.text ?? '').length >= MIN_CHARS

  const describe = (item) => ({
    paraId: item.id,
    chars: (item.text ?? '').length,
    fused: item.score?.fused ?? null,
    band: item.score?.band ?? '',
    hot: hotSentences(item).length,
    hasDraft: item.rewritten !== null,
    state: item.rewritten?.state ?? '',
  })

  if (scope === 'single' || scope === 'multi') {
    const ids = Array.isArray(paraIds) ? paraIds.filter((id) => typeof id === 'string' && id.length > 0) : []
    const targets = []
    const rejected = []
    for (const id of ids) {
      const item = byId.get(id)
      if (item === undefined) {
        rejected.push({ paraId: id, reason: '这一篇里没有这个段落编号' })
        continue
      }
      if (item.inBody !== true) rejected.push({ paraId: id, reason: '不在正文范围（封面/摘要/目录/参考文献）' })
      else if (item.protected === true) rejected.push({ paraId: id, reason: '受保护片段，不改' })
      else if (locked(id)) rejected.push({ paraId: id, reason: '你锁定了这一段' })
      else if (item.kind !== 'body') rejected.push({ paraId: id, reason: `${item.kind} 段落不改写` })
      else if ((item.text ?? '').length < MIN_CHARS) rejected.push({ paraId: id, reason: `只有 ${(item.text ?? '').length} 字，太短` })
      else targets.push(describe(item))
    }
    return {
      ok: true,
      scope: scope ?? 'single',
      targets,
      rejected,
      total: targets.length,
      candidates: paragraphs.filter(eligible).length,
      bodyCount: doc.metrics?.bodyParagraphs ?? 0,
    }
  }

  const threshold = Number.isFinite(Number(floor)) ? Number(floor) : 0
  const pool = paragraphs
    .filter(eligible)
    .filter((item) => Number(item.score?.fused ?? 0) >= threshold)
    .sort((a, b) => Number(b.score?.fused ?? 0) - Number(a.score?.fused ?? 0))
  const capped = pool.slice(0, Math.max(1, Math.min(Number(limit) || 40, 200)))
  return {
    ok: true,
    scope: 'doc',
    targets: capped.map(describe),
    rejected: [],
    total: capped.length,
    candidates: pool.length,
    bodyCount: doc.metrics?.bodyParagraphs ?? 0,
    floor: threshold,
  }
}

/**
 * Apply one or more accepted rewrites to the round draft.
 * @param {object} options - apply options.
 * @param {string} options.root - SOP root.
 * @param {number} options.round - round index.
 * @param {Array<Record<string, any>>} options.items - accepted paragraphs.
 * @returns {{ changed: string[], round: number, applied: number }} summary.
 */
export function applyRewrites({ root, round, items }) {
  const list = Array.isArray(items) ? items : []
  let changed = []
  let applied = 0
  for (const item of list) {
    const paraId = String(item?.paraId ?? '')
    const declared = Array.isArray(item?.parts)
      ? item.parts.map((value) => String(value ?? '')).filter((value) => value.trim().length > 0)
      : []
    const insertText = typeof item?.insert === 'string' ? item.insert.trim() : ''
    const textValue = String(item?.text ?? '')
    // 只有插段、不拆段：parts 以整段文本代替，仍写 structure.insert。
    const parts = declared.length > 1
      ? declared
      : (insertText.length > 0 && textValue.trim().length > 0 ? [textValue.trim()] : declared)
    if (paraId.length === 0) continue
    if (parts.length > 1 || (insertText.length > 0 && parts.length === 1)) {
      // 结构改写：写 structure.split / structure.insert，不写 plain delta。
      const result = writeDraftStructure({
        root,
        round,
        paraId,
        parts,
        insert: insertText,
        reason: typeof item.reason === 'string' && item.reason.length > 0 ? item.reason : '结构改写：拆段 / 段间插解释',
        extra: {
          source: typeof item.source === 'string' ? item.source : 'skill',
          skill: item.skill ?? null,
          method: item.method ?? null,
          similarity: item.similarity ?? null,
          fidelity: item.fidelity ?? null,
        },
      })
      changed = result.changed
      applied += 1
      continue
    }
    const text = String(item?.text ?? '')
    if (text.trim().length === 0) continue
    const result = writeDraftEntry({
      root,
      round,
      paraId,
      text,
      state: typeof item.state === 'string' ? item.state : 'VERIFIED',
      reason: typeof item.reason === 'string' && item.reason.length > 0 ? item.reason : '采纳的改写',
      extra: {
        source: typeof item.source === 'string' ? item.source : 'skill',
        skill: item.skill ?? null,
        method: item.method ?? null,
        similarity: item.similarity ?? null,
        fidelity: item.fidelity ?? null,
      },
    })
    changed = result.changed
    applied += 1
  }
  return { changed, round, applied }
}

/** Reader decisions, read straight from the overrides file to avoid a cycle. */
function readOverrides() {
  try {
    const raw = readFileSync(join(RUNTIME_DIR, 'overrides.json'), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * Resolve the provider/model pair without the heavier catalog helper.
 * @param {any} ctx - host context.
 * @param {Record<string, any>} settings - effective settings.
 * @returns {Promise<{ provider: string, model: string, error: string | null }>} route.
 */
async function resolveRoute(ctx, settings) {
  const llm = ctx.get?.('llm') ?? ctx.llm
  if (llm === undefined || llm === null) return { provider: '', model: '', error: 'ctx.llm 不可用' }
  let providers = []
  try {
    providers = llm.listProviders() ?? []
  } catch (error) {
    return { provider: '', model: '', error: error?.message ?? String(error) }
  }
  if (providers.length === 0) return { provider: '', model: '', error: '没有可用的模型提供方' }
  const provider = providers.find((entry) => entry.id === settings.provider) ?? providers[0]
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

/** Fence the assistant may use for a candidate rewrite inside a chat reply. */
const SUGGESTION_FENCE = /```(?:suggestion|改写|候选改写)\s*\n([\s\S]*?)```/i

/** One-sentence operator prompt. */
const INTENT_SYSTEM = `你在操作一个论文改写工作台。作者会给一句话指令，你要把它翻译成一个动作。

可选动作（action）：
- accept_current：采纳当前候选改写
- accept_all：采纳全部已生成的候选
- skip：跳过当前候选，继续下一段
- stop：停止连续修改
- regenerate：重写当前这一段（换个改法）
- select：把队列限定为他指定的段落（paraIds 里填段落编号）
- run：开始/继续连续修改
- explain：只是回答问题，不改任何状态

输出只有一个 JSON 对象，不要围栏：
{"action":"accept_current","paraIds":[],"reply":"一句话说明你要做什么，中文，不超过40字"}`

/**
 * Translate the reader's one-sentence command into an action for the console.
 * @param {object} options - intent options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {string} options.text - the reader's sentence.
 * @param {Record<string, any>} [options.state] - queue facts: pending ids, applied count, current paraId.
 * @returns {Promise<{ action: string, paraIds: string[], reply: string, failure: string | null }>} intent.
 */
export async function rewriteIntent({ ctx, settings, text, state }) {
  const snapshot = state !== null && typeof state === 'object' ? state : {}
  const route = await resolveRoute(ctx, settings)
  if (route.error !== null) return { action: 'explain', paraIds: [], reply: route.error, failure: route.error }
  const outcome = await callModel({
    ctx,
    provider: route.provider,
    model: route.model,
    system: INTENT_SYSTEM,
    user: [
      `作者的话：${String(text ?? '').slice(0, 400)}`,
      '',
      `当前候选段落：${snapshot.currentParaId ?? '无'}`,
      `队列剩余：${Array.isArray(snapshot.pending) ? snapshot.pending.slice(0, 40).join('、') : '无'}`,
      `已采纳：${snapshot.applied ?? 0} 段，已跳过：${snapshot.skipped ?? 0} 段`,
      `正在连续修改：${snapshot.running === true ? '是' : '否'}`,
      '',
      '请输出动作 JSON。',
    ].join('\n'),
    temperature: 0.1,
    maxTokens: 400,
  })
  if (outcome.failure !== null) {
    return { action: fallbackAction(text), paraIds: [], reply: `模型调用失败，按关键词理解为：${fallbackAction(text)}`, failure: outcome.failure }
  }
  const parsed = parseLooseJson(outcome.text)
  const allowed = new Set(['accept_current', 'accept_all', 'skip', 'stop', 'regenerate', 'select', 'run', 'explain'])
  const action = allowed.has(parsed?.action) ? parsed.action : fallbackAction(text)
  return {
    action,
    paraIds: Array.isArray(parsed?.paraIds) ? parsed.paraIds.map(String).filter((id) => /^P\d+$/i.test(id)).slice(0, 40) : [],
    reply: typeof parsed?.reply === 'string' && parsed.reply.length > 0 ? parsed.reply : actionLabel(action),
    failure: null,
  }
}

/**
 * Keyword reading of a command, used when the model answer is unusable.
 * @param {string} text - the reader's sentence.
 * @returns {string} action id.
 */
function fallbackAction(text) {
  const value = String(text ?? '')
  if (/全部(采纳|采用|接受|应用)|都(采纳|采用|接受)/.test(value)) return 'accept_all'
  if (/(采纳|采用|接受|用这个|就这个|可以)/.test(value)) return 'accept_current'
  if (/(跳过|不要|下一个|下一段)/.test(value)) return 'skip'
  if (/(停|暂停|先停)/.test(value)) return 'stop'
  if (/(重写|再改|换个|不好)/.test(value)) return 'regenerate'
  if (/(开始|继续|跑|往下)/.test(value)) return 'run'
  return 'explain'
}

/**
 * Human label for an action, shown in the console's transcript.
 * @param {string} action - action id.
 * @returns {string} Chinese label.
 */
export function actionLabel(action) {
  return {
    accept_current: '采纳当前候选',
    accept_all: '采纳全部候选',
    skip: '跳过当前候选',
    stop: '停止连续修改',
    regenerate: '重写当前段落',
    select: '收窄队列',
    run: '开始连续修改',
    explain: '只回答，不改状态',
  }[action] ?? action
}

/**
 * Read the current text of a paragraph, for the page's revert button.
 * @param {{ root: string, paraId: string, round?: number }} options - lookup facts.
 * @returns {string} current text.
 */
export function readCurrent({ root, paraId, round }) {
  return currentText({ root, paraId, round })
}

/** Where the console keeps its per-paragraph attempt log, for later inspection. */
export const ATTEMPT_LOG = join(RUNTIME_DIR, 'rewrite-attempts.jsonl')

/**
 * Append one attempt record so a bad rewrite can be inspected after the fact.
 * @param {Record<string, any>} record - attempt facts.
 */
export function logAttempt(record) {
  try {
    mkdirSync(RUNTIME_DIR, { recursive: true })
    writeFileSync(ATTEMPT_LOG, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, { encoding: 'utf8', flag: 'a' })
  } catch {
    /* the log is best-effort */
  }
}

/** Re-export the paragraph table reader so the API layer keeps one import site. */
export { readParagraphs, resolveBodyRange }

/** Whether a paragraph table exists at all. */
export function hasParagraphs(root) {
  return existsSync(join(root, '01_input', 'paras.json'))
}