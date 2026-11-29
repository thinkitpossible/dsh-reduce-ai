/**
 * The generation half of the plugin: the four steps of the SOP that need a
 * model, plus the model catalog the page offers.
 *
 * Steps and what the model is asked to do:
 *  1. `plan`   — refine the rule engine's directed prescription for one round:
 *                choose actions, complete `protected_spans`, grade strength.
 *  2. `polish` — rewrite the paragraph under four non-negotiable fidelity
 *                rules, producing `05_draft/draft_vN.json` (the engine's
 *                required input for `stage`/`review`/`gate`).
 *  3. `review` — judge fidelity of each rewritten paragraph and settle its
 *                three-state verdict; the engine's machine checks stay
 *                deterministic and are not replaced.
 *  4. `summary`— turn the metric table into a readable verdict and next step.
 *
 * Everything else (preprocessing, calibration, D1/D2a/D2b/D3 scoring, fusion,
 * gating thresholds, evidence packing) is deterministic and runs in Python.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildPlan, readParagraphs, readState, readJsonSafe, resolveBodyRange } from './engine.js'
import { RUNTIME_DIR } from './config.js'
import { resolveMethod } from './skills.js'
import { buildContextPack } from './context.js'

/**
 * The reader's per-paragraph decisions, read straight from the overrides file so
 * this module keeps no import cycle with the coaching module that writes it.
 * @returns {Record<string, { locked?: boolean, instruction?: string }>} overrides.
 */
function readReaderOverrides() {
  try {
    const parsed = JSON.parse(readFileSync(join(RUNTIME_DIR, 'overrides.json'), 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** Citation markers the fidelity check must find again in the rewrite. */
export const RE_CITATION = /\[\s*\d+(?:\s*[-,]\s*\d+)*\s*\]/g
/** Numeric literals with an optional unit or percent sign. */
export const RE_NUMBER = /\d+(?:\.\d+)?\s*(?:%|‰|倍|万|亿|ms|s|MB|GB|px|次|段|篇|人|条|个)?/g
/** Latin / abbreviation tokens that must survive a rewrite. */
const RE_TERM_TOKEN = /[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*/g

/** Prompt shared by every rewriting call: the four iron rules. */
const POLISH_SYSTEM = `你是学术论文的改写顾问，只做两件事：降低文本的"机器生成感"，以及让表达更符合学术写作规范。你不做内容层面的改动。

四条铁律，违反任何一条即视为本次改写失败：
1. 不新增事实、数据、结论、案例或文献；不删除、不改动任何引用标记（形如 [4]、[12]、[4,12]）、数字、百分比、专业术语与缩略语。
2. "保护片段"里的每一个字符串必须在改写结果中原样出现，大小写与标点都不变。
3. 不得把书面语改成口语；不得使用网络用语、感叹号、设问式口语、第一人称情绪表达。
4. 不得做逐词同义替换式的"机器轮换"。要改的是信息组织方式：句长节奏、语序、主被动、指代是否显式、长句是否拆分、并列是否改成有信息量的递进。

可以使用的改写动作：
- 拆分超长句，合并碎片句，让句长有起伏
- 调整从句位置，把结论前置或后置
- 被动改主动（在不改变责任主体的前提下）
- 删掉没有信息量的修饰与套话（"非常""进一步""有效地"等）
- 把三项以上的并列清单改成带限定条件的因果或递进表达
- 补出原文隐含的指代对象（"该方法"→"基于规则的检测方法"）
- 把"本文/我们"开头的模板句改为直接陈述研究对象
- 保持原文语言：中文段落用中文改写，英文段落用英文改写，不要翻译

输出必须是一个 JSON 对象，第一个字符必须是 { ，最后一个字符必须是 } 。不要 markdown 围栏，不要在对象前后写任何解释文字：
{"rewritten":"改写后的整段文字","state":"VERIFIED","reason":"不超过40字，说明改了什么、为什么保真","actions":["拆分长句"]}

state 的取值只能是这三种之一：
- VERIFIED：改完且事实、引用、术语、数字全部保持
- AUTHOR_INPUT_NEEDED：要让这段真正降痕需要作者补充内容依据，你不替他编
- UNVERIFIED：你无法确证改写没有改变原意`

/** Prompt for prescription refinement. */
const PLAN_SYSTEM = `你是论文降痕方案的审核员。你会收到一段论文原文、这段文字命中的"AI 痕迹"，以及规则引擎给出的候选动作。你的任务是针对这段原文写出一份可直接执行的处方。

要求：
1. 只从候选动作里选，或补充同类动作；不要发明新的改写类别。
2. protected_spans 必须列出这段里所有不可改动的字符串：数字、百分比、引用标记、专业术语、缩略语、专有名词、公式片段。
3. forbid 列出这条处方的禁区，例如"新增数据""替换术语""删引用""改段落数"。
4. strength 只能是"强"或"弱"：强=必须改，弱=可改可不改。
5. 不改内容，只给方案。原文是英文就用英文写 action，是中文就用中文写。

输入一定包含原文，不要回答"缺少文本"。输出只有一个 JSON 对象，形如：
{"actions":[{"pattern":"口语化","action":"把口语词改为书面学术表达","strength":"强"}],"protected_spans":["81.7%","[4]","SUS"],"forbid":["新增数据","替换术语"],"reason":"口语词替换，其余保持"}`

/** Prompt for fidelity review. */
const REVIEW_SYSTEM = `你是论文保真复核员。给定原段与改写段，判断改写是否改变了学术内容。

判断项：事实是否新增或改变、引用标记是否缺失或改写、专业术语与缩略语是否被替换、数字与百分比是否变化、是否出现口语化表达。

输出一个 JSON 对象，不要围栏：
{"state":"VERIFIED","reason":"不超过50字","fact_drift":false,"citation_changed":false,"term_changed":false,"colloquial":false}

state 取值：VERIFIED（保真）/ UNVERIFIED（有问题）/ AUTHOR_INPUT_NEEDED（需要作者补依据）。只要任一项为 true，state 就不能是 VERIFIED。`

/** Prompt for the report digest. */
const SUMMARY_SYSTEM = `你是论文质量顾问。给定一次 AI 痕迹检测与降痕闭环的指标，你要用中文写一段不超过 220 字的判断：现在处于什么状态、最该先动哪一块、下一步具体做什么。不要复述数字表格，不要给免责声明。`

/**
 * Collect one model call into text.
 * @param {object} options - call options.
 * @param {any} options.ctx - host context exposing `llm`.
 * @param {string} options.provider - provider route.
 * @param {string} options.model - model id.
 * @param {string} options.system - system prompt.
 * @param {string} options.user - user prompt.
 * @param {number} [options.temperature] - sampling temperature.
 * @param {number} [options.maxTokens] - output cap.
 * @param {AbortSignal} [options.signal] - cancellation.
 * @param {(text: string) => void} [options.onDelta] - incremental text.
 * @returns {Promise<{ text: string, usage: Record<string, number> | null, failure: string | null }>} call outcome.
 */
export async function callModel({ ctx, provider, model, system, user, messages, temperature, maxTokens, reasoningEffort, signal, onDelta }) {
  const llm = ctx.get?.('llm') ?? ctx.llm
  if (llm === undefined || llm === null) {
    return { text: '', usage: null, failure: '当前 profile 没有可用的模型服务（ctx.llm 缺失）' }
  }
  const built = Array.isArray(messages) && messages.length > 0
    ? messages
    : [{ role: 'user', content: [{ type: 'text', text: String(user ?? '') }] }]
  let text = ''
  let usage = null
  let failure = null
  const request = {
    provider,
    model,
    system,
    messages: built,
    temperature,
    maxTokens,
    signal,
  }
  if (typeof reasoningEffort === 'string' && reasoningEffort.length > 0) request.reasoningEffort = reasoningEffort
  try {
    const stream = llm.stream(request)
    for await (const chunk of stream) {
      if (chunk === null || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta') {
        text += chunk.text
        onDelta?.(chunk.text)
      } else if (chunk.type === 'usage') {
        usage = chunk.usage ?? null
      } else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'error' || kind === 'aborted') {
          failure = chunk.reason?.failure?.code ?? kind
        }
      }
    }
  } catch (error) {
    return { text, usage, failure: error?.message ?? String(error) }
  }
  if (failure !== null) return { text, usage, failure }
  return { text, usage, failure: null }
}

/**
 * Parse a JSON object out of model output that may carry a code fence or prose.
 * @param {string} raw - raw model text.
 * @returns {Record<string, any> | null} parsed object, or null.
 */
export function parseLooseJson(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  const body = fenced !== null ? fenced[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  try {
    const parsed = JSON.parse(body.slice(start, end + 1))
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Second-chance prompt for a model answer that was not the required JSON shape.
 * @param {string} previous - the model's first answer.
 * @returns {string} repair prompt.
 */
export function repairPrompt(previous) {
  return [
    '下面是你上一条回答，它不是要求的 JSON 对象（或缺少必需字段）。',
    '请把同一次回答整理成要求的 JSON 对象，只输出该对象，不要解释：',
    '',
    previous.slice(0, 8000),
  ].join('\n')
}

/**
 * Model catalog for the page's selector.
 * @param {any} ctx - host context.
 * @returns {Promise<{ providers: any[], error: string | null }>} catalog.
 */
export async function listModelCatalog(ctx) {
  const llm = ctx.get?.('llm') ?? ctx.llm
  if (llm === undefined || llm === null) return { providers: [], error: 'ctx.llm 不可用' }
  let routes = []
  try {
    routes = llm.listProviders() ?? []
  } catch (error) {
    return { providers: [], error: error?.message ?? String(error) }
  }
  const providers = []
  for (const route of routes) {
    let models = []
    try {
      models = (await llm.listModels(route.id)) ?? []
    } catch {
      models = []
    }
    providers.push({
      id: route.id,
      name: route.name ?? route.id,
      models: models.map((entry) => ({ id: entry.id, name: entry.name ?? entry.id, description: entry.description ?? '' })),
    })
  }
  return { providers, error: null }
}

/**
 * Resolve the provider/model pair a generation step should use.
 * @param {any} ctx - host context.
 * @param {{ provider: string, model: string }} settings - configured selection.
 * @returns {Promise<{ provider: string, model: string, error: string | null }>} resolved route.
 */
export async function resolveRoute(ctx, settings) {
  const catalog = await listModelCatalog(ctx)
  if (catalog.providers.length === 0) {
    return { provider: '', model: '', error: catalog.error ?? '没有可用的模型提供方' }
  }
  const provider = catalog.providers.find((entry) => entry.id === settings.provider) ?? catalog.providers[0]
  const model = provider.models.find((entry) => entry.id === settings.model) ?? provider.models[0]
  if (model === undefined) {
    return { provider: provider.id, model: '', error: `${provider.id} 没有公布任何模型` }
  }
  return { provider: provider.id, model: model.id, error: null }
}

/**
 * Create a mutable job record the page polls.
 * @param {string} kind - job kind.
 * @param {number} total - planned units.
 * @param {Record<string, unknown>} extra - additional fields.
 * @returns {Record<string, any>} job record.
 */
export function createJob(kind, total, extra = {}) {
  return {
    id: `${kind}-${Date.now().toString(36)}`,
    kind,
    status: 'running',
    total,
    done: 0,
    failed: 0,
    step: '准备',
    current: null,
    error: null,
    items: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
    usage: { inputTokens: 0, outputTokens: 0, calls: 0 },
    ...extra,
  }
}

/**
 * Run tasks with bounded concurrency.
 * @param {Array<() => Promise<void>>} tasks - task thunks.
 * @param {number} concurrency - parallel width.
 * @returns {Promise<void>} settled when every task finished.
 */
async function runPool(tasks, concurrency) {
  let cursor = 0
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, tasks.length)) }, async () => {
    while (cursor < tasks.length) {
      const index = cursor
      cursor += 1
      await tasks[index]()
    }
  })
  await Promise.all(workers)
}

/**
 * Build the fidelity comparison used to accept or reject a rewrite.
 * @param {string} before - original paragraph.
 * @param {string} after - rewritten paragraph.
 * @param {string[]} protectedSpans - strings that must survive verbatim.
 * @returns {{ ok: boolean, reasons: string[], detail: Record<string, any> }} verdict.
 */
export function checkFidelity(before, after, protectedSpans) {
  const reasons = []
  const missingSpans = (Array.isArray(protectedSpans) ? protectedSpans : [])
    .filter((span) => typeof span === 'string' && span.length > 0 && !after.includes(span))
  if (missingSpans.length > 0) reasons.push(`保护片段缺失：${missingSpans.slice(0, 5).join('、')}`)
  const beforeCitations = new Set(before.match(RE_CITATION) ?? [])
  const afterCitations = new Set(after.match(RE_CITATION) ?? [])
  const lostCitations = [...beforeCitations].filter((marker) => !afterCitations.has(marker))
  if (lostCitations.length > 0) reasons.push(`引用标记丢失：${lostCitations.slice(0, 5).join(' ')}`)
  const beforeNumbers = new Set((before.match(RE_NUMBER) ?? []).map((value) => value.replace(/\s+/g, '')))
  const afterNumbers = new Set((after.match(RE_NUMBER) ?? []).map((value) => value.replace(/\s+/g, '')))
  const lostNumbers = [...beforeNumbers].filter((value) => !afterNumbers.has(value))
  if (lostNumbers.length > 0) reasons.push(`数字缺失：${lostNumbers.slice(0, 6).join('、')}`)
  // A term is only worth checking when it looks like an abbreviation or a
  // proper name: lowercase prose words get legitimately rephrased.
  const beforeTerms = new Set((before.match(RE_TERM_TOKEN) ?? []).filter((token) => token.length >= 3 && /[A-Z]/.test(token)))
  const lostTerms = [...beforeTerms].filter((token) => !after.includes(token))
  if (lostTerms.length > 0) reasons.push(`术语丢失：${lostTerms.slice(0, 6).join('、')}`)
  const ratio = after.length / Math.max(1, before.length)
  if (ratio < 0.62 || ratio > 1.55) reasons.push(`长度变化过大（${ratio.toFixed(2)} 倍）`)
  return {
    ok: reasons.length === 0,
    reasons,
    detail: { missingSpans, lostCitations, lostNumbers, lostTerms, lengthRatio: Number(ratio.toFixed(2)) },
  }
}

/**
 * Compose the per-paragraph rewriting prompt.
 * @param {object} options - prompt inputs.
 * @param {string} options.paraId - paragraph id.
 * @param {string} options.text - original paragraph.
 * @param {Record<string, any>} options.item - plan item.
 * @param {number} options.target - target fused score.
 * @returns {string} user prompt.
 */
function polishPrompt({ paraId, text, item, target }) {
  const hits = (item.hits ?? [])
    .map((hit) => `- ${hit.pattern}${hit.evidence ? `（${hit.evidence}）` : ''} → ${hit.action}${hit.strength ? `｜强度 ${hit.strength}` : ''}`)
    .join('\n')
  return [
    `段落编号：${paraId}`,
    `当前该段综合 AI 痕迹分：${item.riskBefore === null ? '未知' : item.riskBefore.toFixed(3)}，目标：降到 ${target.toFixed(2)} 以下`,
    '',
    '原文：',
    text,
    '',
    hits.length > 0 ? `命中的痕迹与候选动作：\n${hits}` : '命中的痕迹与候选动作：无（按通用痕迹处理）',
    '',
    item.protectedSpans.length > 0
      ? `保护片段（必须逐字保留）：${item.protectedSpans.join(' ｜ ')}`
      : '保护片段：无（仍需保留全部数字、引用与术语）',
    item.forbid.length > 0 ? `禁止：${item.forbid.join('、')}` : '',
    '',
    '请改写这一段并输出 JSON。',
  ]
    .filter((line, index, lines) => !(line === '' && lines[index - 1] === ''))
    .join('\n')
}

/**
 * Character-bigram similarity, used to reject a rewrite that only swapped words.
 * @param {string} a - source text.
 * @param {string} b - candidate text.
 * @returns {number} 0 to 1.
 */
function movementScore(a, b) {
  const norm = (value) => String(value ?? '').replace(/[\s，。；：、！？,.;:!?“”"'（）()]/g, '')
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
 * Run one AI rewriting pass and write the engine's draft file.
 * @param {object} options - pass options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {number} options.round - round index (1-based).
 * @param {Record<string, any>} options.job - job record to mutate.
 * @param {AbortSignal} [options.signal] - cancellation.
 * @returns {Promise<Record<string, any>>} pass result.
 */
export async function runPolishPass({ ctx, settings, round, job, signal }) {
  const root = settings.root
  const plan = buildPlan(root, round - 1)
  if (plan === null) throw new Error(`第 ${round} 轮还没有处方：缺少 04_plan/plan_v${round - 1}.json`)
  const paragraphs = readParagraphs(root)
  // A rewriting pass never touches front matter, references or acknowledgements.
  const bodyRange = resolveBodyRange([...paragraphs.values()], { includeAbstract: settings.includeAbstract === true })
  const inBody = new Set(bodyRange.bodyIds)
  const overrides = readReaderOverrides()
  const lockedIds = new Set(Object.entries(overrides).filter(([, entry]) => entry?.locked === true).map(([id]) => id))
  const selected = plan.items
    .filter((item) => paragraphs.has(item.paraId) && inBody.has(item.paraId) && !lockedIds.has(item.paraId))
    .slice(0, settings.maxParasPerPass)
  if (selected.length === 0) throw new Error('本轮处方没有可改写的正文段落（其余在正文范围之外、被锁定或为短段合并组）')

  const route = await resolveRoute(ctx, settings)
  if (route.error !== null) throw new Error(route.error)

  // The batch pass runs the same context loader the interactive console uses, so
  // a paragraph rewritten unattended is not styled differently from one the
  // reader approves by hand. Batch uses a smaller reference budget: it is paid
  // once and shared by every paragraph in the pass.
  const anchor = paragraphs.get(selected[0]?.paraId ?? '') ?? null
  const anchorPlan = (plan.items ?? []).find((item) => item.paraId === (selected[0]?.paraId ?? '')) ?? null
  const anchorSpans = (anchorPlan?.protectedSpans ?? anchorPlan?.protected_spans ?? []).map(String)
  const batchPack = buildContextPack({
    root,
    skillId: settings.skillId ?? 'deai-standard',
    methodId: settings.methodId ?? 'rewrite',
    paragraph: anchor,
    plan: anchorPlan,
    protectedSpans: anchorSpans,
    profile: 'batch',
  })
  const polishSystem = batchPack.system
  const method = resolveMethod(settings.methodId ?? 'rewrite')

  job.total = selected.length
  job.step = `模型 ${route.provider} / ${route.model}`
  job.route = {
    provider: route.provider,
    model: route.model,
    skill: settings.skillId ?? 'deai-standard',
    skillName: batchPack.skill.name,
    method: method.id,
    context: { chars: batchPack.chars, files: batchPack.files.map((file) => file.path), sections: batchPack.sections, notes: batchPack.notes },
  }

  const draftParas = {}
  const draftStates = {}
  const executions = []
  const unresolved = []
  const target = plan.target ?? 0.4

  const tasks = selected.map((item) => async () => {
    const paragraph = paragraphs.get(item.paraId)
    const before = typeof paragraph?.text === 'string' ? paragraph.text : ''
    job.current = {
      paraId: item.paraId,
      before,
      after: '',
      state: 'streaming',
      startedAt: Date.now(),
    }
    if (before.trim().length === 0) {
      job.done += 1
      draftStates[item.paraId] = { state: 'UNVERIFIED', changed: false, reason: '空段' }
      return
    }
    const outcome = await callModel({
      ctx,
      provider: route.provider,
      model: route.model,
      system: polishSystem,
      user: polishPrompt({
        paraId: item.paraId,
        text: before,
        item,
        target,
      }),
      temperature: settings.temperature,
      maxTokens: settings.maxTokens,
      signal,
      onDelta: (delta) => {
        if (job.current !== null && job.current.paraId === item.paraId) job.current.after += delta
      },
    })
    job.usage.calls += 1
    if (outcome.usage !== null) {
      job.usage.inputTokens += Number(outcome.usage.inputTokens ?? 0)
      job.usage.outputTokens += Number(outcome.usage.outputTokens ?? 0)
    }
    const record = { paraId: item.paraId, before, after: '', state: 'UNVERIFIED', reason: '', actions: [], riskBefore: item.riskBefore }
    if (outcome.failure !== null) {
      record.reason = `模型调用失败：${outcome.failure}`
      job.failed += 1
    } else {
      let parsed = parseLooseJson(outcome.text)
      let raw = outcome.text.slice(0, 600)
      if (parsed === null || typeof parsed.rewritten !== 'string' || parsed.rewritten.trim().length === 0) {
        // One repair call: the model answered in prose or with an unexpected
        // shape, so ask it to restate the same answer as the required object.
        const repair = await callModel({
          ctx,
          provider: route.provider,
          model: route.model,
          system: polishSystem,
          user: [
            '下面是你上一条回答，它不是要求的 JSON 对象（或缺少 rewritten 字段）。',
            '请把同一次改写整理成要求的 JSON 对象，只输出该对象：',
            '',
            outcome.text.slice(0, 8000),
          ].join('\n'),
          temperature: 0.1,
          maxTokens: settings.maxTokens,
          signal,
        })
        job.usage.calls += 1
        parsed = parseLooseJson(repair.text)
        raw = `${raw}\n--- repair ---\n${repair.text.slice(0, 600)}`
      }
      record.raw = raw
      let rewritten = typeof parsed?.rewritten === 'string' ? parsed.rewritten.trim() : ''
      // A rewrite that only swaps synonyms scores high on bigram overlap: ask
      // once more, explicitly, before the paragraph is written into the draft.
      if (rewritten.length > 0 && movementScore(before, rewritten) > 0.88) {
        const second = await callModel({
          ctx,
          provider: route.provider,
          model: route.model,
          system: polishSystem,
          user: [
            polishPrompt({ paraId: item.paraId, text: before, item, target }),
            '',
            '你上一次的改写和原文太像了（相似度超过 88%），只换了词没动句法。',
            '这次必须改变句子的组织方式：拆分长句、调整语序、把并列改成递进，并保留全部保护片段。',
            '',
            '上一次的改写：',
            rewritten,
          ].join('\n'),
          temperature: Math.min(0.8, Number(settings.temperature) + 0.25),
          maxTokens: settings.maxTokens,
          signal,
        })
        job.usage.calls += 1
        const retried = parseLooseJson(second.text)
        if (typeof retried?.rewritten === 'string' && retried.rewritten.trim().length > 0) {
          parsed = retried
          raw = `${raw}\n--- retry ---\n${second.text.slice(0, 600)}`
          record.raw = raw
          rewritten = retried.rewritten.trim()
        }
      }
      if (rewritten.length === 0) {
        record.reason = '模型没有按 JSON 返回改写结果'
        job.failed += 1
      } else {
        const fidelity = checkFidelity(before, rewritten, item.protectedSpans)
        const declaredState = ['VERIFIED', 'AUTHOR_INPUT_NEEDED', 'UNVERIFIED'].includes(parsed?.state) ? parsed.state : 'VERIFIED'
        const changed = rewritten !== before
        if (!fidelity.ok) {
          record.state = 'UNVERIFIED'
          record.reason = fidelity.reasons.join('；')
        } else if (!changed) {
          record.state = 'AUTHOR_INPUT_NEEDED'
          record.reason = typeof parsed?.reason === 'string' ? parsed.reason : '模型未改动该段'
        } else {
          record.state = declaredState
          record.reason = typeof parsed?.reason === 'string' ? parsed.reason : ''
        }
        record.after = changed ? rewritten : ''
        record.actions = Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 6) : []
        record.similarity = changed ? Number(movementScore(before, rewritten).toFixed(3)) : null
        if (record.after.length > 0) draftParas[item.paraId] = record.after
        if (record.state !== 'VERIFIED') {
          unresolved.push({ para_id: item.paraId, state: record.state, reason: record.reason })
        }
      }
    }
    draftStates[item.paraId] = {
      state: record.state,
      changed: record.after.length > 0,
      reason: record.reason,
      similarity: record.similarity ?? null,
      skill: settings.skillId ?? 'deai-standard',
      method: method.id,
      applied_actions: item.hits.map((hit) => hit.actionId).filter((id) => typeof id === 'number'),
      rollback_to_v0: item.rollbackToV0 === true,
    }
    executions.push({
      para_id: item.paraId,
      mode: 'llm',
      provider: route.provider,
      model: route.model,
      status: record.after.length > 0 ? 'applied' : 'deferred',
      state: record.state,
      reason: record.reason,
      actions: record.actions,
    })
    job.items.push(record)
    job.done += 1
    job.current = { ...job.current, ...record, state: record.state, finishedAt: Date.now() }
  })

  job.step = '逐段改写'
  await runPool(tasks, settings.concurrency)
  if (signal?.aborted) throw new Error('已停止')

  job.step = '写回 draft'
  const inputHash = plan.inputHash ?? readState(root).input_sha256 ?? ''
  const changed = Object.keys(draftParas)
  const draft = {
    round,
    plan_round: round - 1,
    base_tag: `v${round - 1}`,
    tag: `v${round}`,
    created_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
    editor: `dsh-sop-aigc/${route.provider}:${route.model}`,
    input_hash: inputHash,
    run_id: inputHash.length >= 16 ? `${inputHash.slice(0, 16)}-r${round}` : `sop-aigc-r${round}`,
    paras: draftParas,
    delta: draftParas,
    changed,
    states: draftStates,
    unresolved,
    executions,
    restored_paras: [],
  }
  const dir = join(root, '05_draft')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `draft_v${round}.json`)
  writeFileSync(file, `${JSON.stringify(draft, null, 2)}\n`, 'utf8')

  return {
    file,
    provider: route.provider,
    model: route.model,
    totals: {
      planned: selected.length,
      rewritten: changed.length,
      failed: job.failed,
      verified: Object.values(draftStates).filter((entry) => entry.state === 'VERIFIED').length,
      authorInput: Object.values(draftStates).filter((entry) => entry.state === 'AUTHOR_INPUT_NEEDED').length,
      unverified: Object.values(draftStates).filter((entry) => entry.state === 'UNVERIFIED').length,
    },
  }
}

/**
 * Run one AI prescription-refinement pass and write `plan_v{round}.json.ai.json`
 * beside the engine plan, so the deterministic plan stays the execution source
 * and the model's version is an auditable companion.
 * @param {object} options - pass options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {number} options.round - plan round index.
 * @param {Record<string, any>} options.job - job record.
 * @param {AbortSignal} [options.signal] - cancellation.
 * @returns {Promise<Record<string, any>>} pass result.
 */
export async function runPlanPass({ ctx, settings, round, job, signal }) {
  const root = settings.root
  const plan = buildPlan(root, round)
  if (plan === null) throw new Error(`缺少 04_plan/plan_v${round}.json`)
  const paragraphs = readParagraphs(root)
  const bodyRange = resolveBodyRange([...paragraphs.values()], { includeAbstract: settings.includeAbstract === true })
  const inBody = new Set(bodyRange.bodyIds)
  const selected = plan.items
    .filter((item) => paragraphs.has(item.paraId) && inBody.has(item.paraId))
    .slice(0, settings.maxParasPerPass)
  if (selected.length === 0) throw new Error('这份处方没有需要审核的正文段落')
  const route = await resolveRoute(ctx, settings)
  if (route.error !== null) throw new Error(route.error)

  job.total = selected.length
  job.step = `模型 ${route.provider} / ${route.model}`
  const results = []
  const tasks = selected.map((item) => async () => {
    const text = paragraphs.get(item.paraId)?.text ?? ''
    job.current = { paraId: item.paraId, state: 'streaming', after: '' }
    const outcome = await callModel({
      ctx,
      provider: route.provider,
      model: route.model,
      system: PLAN_SYSTEM,
      user: [
        `段落编号：${item.paraId}`,
        `综合 AI 痕迹分：${item.riskBefore ?? '未知'}（${item.band}）`,
        '',
        '原文：',
        text,
        '',
        '规则引擎的候选动作：',
        item.hits.map((hit) => `- [动作${hit.actionId}] ${hit.pattern}｜${hit.evidence}｜${hit.action}｜强度 ${hit.strength}`).join('\n') || '- 无',
        '',
        `规则引擎给出的保护片段：${item.protectedSpans.join(' ｜ ') || '无'}`,
        `规则引擎给出的禁止项：${item.forbid.join('、') || '无'}`,
        '',
        '请给出这一段的最终处方，并按要求的 JSON 对象输出。',
      ].join('\n'),
      temperature: 0.2,
      maxTokens: settings.maxTokens,
      signal,
    })
    job.usage.calls += 1
    if (outcome.usage !== null) {
      job.usage.inputTokens += Number(outcome.usage.inputTokens ?? 0)
      job.usage.outputTokens += Number(outcome.usage.outputTokens ?? 0)
    }
    let parsed = parseLooseJson(outcome.text)
    let raw = outcome.text.slice(0, 500)
    if (parsed === null && outcome.failure === null) {
      const repair = await callModel({
        ctx,
        provider: route.provider,
        model: route.model,
        system: PLAN_SYSTEM,
        user: repairPrompt(outcome.text),
        temperature: 0.1,
        maxTokens: settings.maxTokens,
        signal,
      })
      job.usage.calls += 1
      parsed = parseLooseJson(repair.text)
      raw = `${raw}\n--- repair ---\n${repair.text.slice(0, 500)}`
    }
    const record = {
      paraId: item.paraId,
      ok: parsed !== null && outcome.failure === null,
      failure: outcome.failure,
      raw,
      actions: Array.isArray(parsed?.actions) && parsed.actions.length > 0
        ? parsed.actions
        : item.hits.map((hit) => ({ pattern: hit.pattern, action: hit.action, strength: hit.strength || '强' })),
      protectedSpans: Array.isArray(parsed?.protected_spans) && parsed.protected_spans.length > 0
        ? parsed.protected_spans
        : item.protectedSpans,
      forbid: Array.isArray(parsed?.forbid) && parsed.forbid.length > 0 ? parsed.forbid : item.forbid,
      reason: typeof parsed?.reason === 'string' && parsed.reason.length > 0
        ? parsed.reason
        : '规则引擎原处方（模型未补充）',
      source: parsed === null ? 'rule-fallback' : 'model',
      riskBefore: item.riskBefore,
      band: item.band,
    }
    if (!record.ok) job.failed += 1
    results.push(record)
    job.items.push(record)
    job.done += 1
  })
  job.step = '逐段审核处方'
  await runPool(tasks, settings.concurrency)
  if (signal?.aborted) throw new Error('已停止')

  job.step = '写回处方审核结果'
  const file = join(root, '04_plan', `plan_v${round}.ai.json`)
  mkdirSync(join(root, '04_plan'), { recursive: true })
  writeFileSync(
    file,
    `${JSON.stringify({ round, provider: route.provider, model: route.model, generated_at: new Date().toISOString(), items: results }, null, 2)}\n`,
    'utf8',
  )
  return { file, provider: route.provider, model: route.model, totals: { planned: selected.length, reviewed: results.filter((item) => item.ok).length } }
}

/**
 * Run one AI fidelity-review pass and write `06_review/ai_review_v{round}.json`.
 * The deterministic machine checks stay authoritative; this pass adds the
 * three-state judgement and the readable reasons the page shows.
 * @param {object} options - pass options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {number} options.round - round index.
 * @param {Record<string, any>} options.job - job record.
 * @param {AbortSignal} [options.signal] - cancellation.
 * @returns {Promise<Record<string, any>>} pass result.
 */
export async function runReviewPass({ ctx, settings, round, job, signal }) {
  const root = settings.root
  const draft = readJsonSafe(join(root, '05_draft', `draft_v${round}.json`), null)
  if (draft === null) throw new Error(`缺少 05_draft/draft_v${round}.json`)
  const paragraphs = readParagraphs(root)
  const delta = draft.delta ?? draft.paras ?? {}
  const bodyRange = resolveBodyRange([...paragraphs.values()], { includeAbstract: settings.includeAbstract === true })
  const inBody = new Set(bodyRange.bodyIds)
  const entries = Object.entries(delta).filter(([paraId, text]) => paragraphs.has(paraId) && inBody.has(paraId) && typeof text === 'string')
  if (entries.length === 0) throw new Error('这一轮没有实际改动的段落')
  const route = await resolveRoute(ctx, settings)
  if (route.error !== null) throw new Error(route.error)

  job.total = entries.length
  job.step = `模型 ${route.provider} / ${route.model}`
  const results = []
  const tasks = entries.slice(0, settings.maxParasPerPass).map(([paraId, after]) => async () => {
    const before = paragraphs.get(paraId)?.text ?? ''
    job.current = { paraId, before, after, state: 'streaming' }
    const outcome = await callModel({
      ctx,
      provider: route.provider,
      model: route.model,
      system: REVIEW_SYSTEM,
      user: [`段落编号：${paraId}`, '', '原段：', before, '', '改写后：', after, '', '请判断这次改写是否保真，并按要求的 JSON 对象输出。'].join('\n'),
      temperature: 0.1,
      maxTokens: settings.maxTokens,
      signal,
    })
    job.usage.calls += 1
    if (outcome.usage !== null) {
      job.usage.inputTokens += Number(outcome.usage.inputTokens ?? 0)
      job.usage.outputTokens += Number(outcome.usage.outputTokens ?? 0)
    }
    let parsed = parseLooseJson(outcome.text)
    if (parsed === null && outcome.failure === null) {
      const repair = await callModel({
        ctx,
        provider: route.provider,
        model: route.model,
        system: REVIEW_SYSTEM,
        user: repairPrompt(outcome.text),
        temperature: 0.1,
        maxTokens: settings.maxTokens,
        signal,
      })
      job.usage.calls += 1
      parsed = parseLooseJson(repair.text)
    }
    const fidelity = checkFidelity(before, after, [])
    const record = {
      paraId,
      ok: parsed !== null && outcome.failure === null,
      failure: outcome.failure,
      state: ['VERIFIED', 'UNVERIFIED', 'AUTHOR_INPUT_NEEDED'].includes(parsed?.state) ? parsed.state : 'UNVERIFIED',
      reason: typeof parsed?.reason === 'string' ? parsed.reason : '',
      factDrift: parsed?.fact_drift === true,
      citationChanged: parsed?.citation_changed === true,
      termChanged: parsed?.term_changed === true,
      colloquial: parsed?.colloquial === true,
      deterministic: fidelity.ok ? [] : fidelity.reasons,
      before,
      after,
    }
    if (!fidelity.ok && record.state === 'VERIFIED') record.state = 'UNVERIFIED'
    if (record.citationChanged && record.state === 'VERIFIED') record.state = 'UNVERIFIED'
    if (!record.ok) job.failed += 1
    results.push(record)
    job.items.push(record)
    job.done += 1
  })
  job.step = '逐段复核保真'
  await runPool(tasks, settings.concurrency)
  if (signal?.aborted) throw new Error('已停止')

  job.step = '写回复核结果'
  const counts = { VERIFIED: 0, UNVERIFIED: 0, AUTHOR_INPUT_NEEDED: 0 }
  for (const item of results) counts[item.state] = (counts[item.state] ?? 0) + 1
  const file = join(root, '06_review', `ai_review_v${round}.json`)
  mkdirSync(join(root, '06_review'), { recursive: true })
  writeFileSync(
    file,
    `${JSON.stringify({ round, provider: route.provider, model: route.model, generated_at: new Date().toISOString(), counts, items: results }, null, 2)}\n`,
    'utf8',
  )
  return { file, provider: route.provider, model: route.model, totals: { reviewed: results.length, counts } }
}

/**
 * One-paragraph digest of the current run for the report page.
 * @param {object} options - digest options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {Record<string, any>} options.report - narrowed report payload.
 * @returns {Promise<{ text: string, failure: string | null }>} digest.
 */
export async function runSummary({ ctx, settings, report }) {
  const route = await resolveRoute(ctx, settings)
  if (route.error !== null) return { text: '', failure: route.error }
  const metrics = report.metrics ?? {}
  const outcome = await callModel({
    ctx,
    provider: route.provider,
    model: route.model,
    system: SUMMARY_SYSTEM,
    user: [
      `综合 AI 率：${pct(metrics.composite)}`,
      `单段最高：${pct(metrics.max_para)}（${metrics.max_para_id ?? '未知'}）`,
      `高风险段：${metrics.high_paras ?? 0} / 灰区：${metrics.gray_paras ?? 0} / 可判定段：${metrics.judgeable_paras ?? 0}`,
      `平均分歧：${Number(metrics.mean_disagree ?? 0).toFixed(3)}，双判别器高分歧段占比：${pct(metrics.d2_disagree_frac)}`,
      `可靠性：${metrics.reliability ?? '未知'}`,
      `正文修改率：${pct(metrics.change_ratio_doc)}`,
    ].join('\n'),
    temperature: 0.4,
    maxTokens: settings.maxTokens,
  })
  return { text: outcome.text.trim(), failure: outcome.failure }
}

/**
 * Format a ratio as a percentage.
 * @param {unknown} value - ratio.
 * @returns {string} text.
 */
function pct(value) {
  const numeric = Number(value)
  return Number.isFinite(numeric) ? `${(numeric * 100).toFixed(1)}%` : '未知'
}