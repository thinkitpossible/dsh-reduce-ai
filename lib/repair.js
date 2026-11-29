/**
 * One-click repair of the machine check.
 *
 * The review page shows why a round failed — a paragraph the fidelity gate
 * rejected, a residual trace, or a paragraph still above the risk line. Fixing
 * those by hand is the slowest part of the loop, so this pass does exactly what
 * the reader would do, in order:
 *
 *   review/report → pick the failed paragraphs → rewrite each one with the
 *   recipe the paragraph profile asks for → accept only VERIFIED candidates →
 *   re-run `stage` (detection) → re-run `review` → run `gate` when it can.
 *
 * Nothing is invented: a candidate that fails fidelity is dropped and recorded,
 * and the engine re-check is what decides whether the round improved.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createJob } from './ai.js'
import { buildDocument, buildReport, buildReview } from './engine.js'
import { rewriteOne } from './rewrite.js'
import { applyRewrites } from './rewrite.js'
import { pickRecipe, recipeLabel } from './recipes.js'
import { runEngine } from './python.js'

/** Paragraphs one repair pass may touch unless the page asks for more. */
const DEFAULT_MAX = 6

/**
 * Choose the paragraphs a repair pass should touch.
 * @param {{ review: Record<string, any>|null, report: Record<string, any>|null, doc: Record<string, any>|null, max: number }} input - facts.
 * @returns {Array<{ paraId: string, why: string, fused: number|null }>} targets, worst first.
 */
function pickTargets({ review, report, doc, max }) {
  const rows = new Map((report?.rows ?? []).map((row) => [row.id, row]))
  const candidates = new Map()
  const add = (paraId, why) => {
    if (typeof paraId !== 'string' || paraId.length === 0) return
    if (!candidates.has(paraId)) candidates.set(paraId, { paraId, why: new Set(), fused: rows.get(paraId)?.fused ?? null })
    candidates.get(paraId).why.add(why)
  }
  const aiMin = Number(report?.thresholds?.ai_min ?? doc?.aiMin ?? 0.55)
  for (const entry of review?.perPara ?? []) {
    if (entry.paraId === undefined) continue
    const state = String(entry.state ?? '')
    const reasons = [...(entry.issues ?? []), ...(entry.reason ? [entry.reason] : [])]
    if (state !== 'VERIFIED') add(entry.paraId, `复核未过：${state}${reasons.length > 0 ? `（${reasons.join('；').slice(0, 60)}）` : ''}`)
  }
  for (const paraId of review?.issues ?? []) add(paraId, '复核问题段')
  for (const paraId of Object.keys(review?.residual ?? {})) add(paraId, '残留痕迹')
  for (const row of report?.rows ?? []) {
    if (Number(row.fused) >= Math.max(aiMin, 0.45)) add(row.id, `融合分 ${Number(row.fused).toFixed(2)} 偏高`)
  }
  // 综合分里 0.30 的权重压在 top20 均值上：热区不降到线以下，光修"超线段"也不够。
  const judged = (report?.rows ?? []).filter((row) => row.band !== 'missing' && !row.protected && !row.skip)
  const topCount = Math.max(1, Math.ceil(judged.length * 0.2))
  for (const row of [...judged].sort((a, b) => Number(b.fused) - Number(a.fused)).slice(0, topCount)) {
    if (Number(row.fused) >= 0.30) add(row.id, `top20 热区（${Number(row.fused).toFixed(2)}）`)
  }
  const paragraphs = new Map((doc?.paragraphs ?? []).map((item) => [item.id, item]))
  const targets = []
  for (const entry of candidates.values()) {
    const paragraph = paragraphs.get(entry.paraId)
    if (paragraph === undefined) continue
    if (paragraph.inBody !== true || paragraph.kind === 'heading' || paragraph.protected === true) continue
    targets.push({ paraId: entry.paraId, why: [...entry.why].join('；'), fused: entry.fused })
  }
  targets.sort((a, b) => Number(b.fused ?? 0) - Number(a.fused ?? 0))
  return targets.slice(0, Math.max(1, max))
}

/**
 * Run one repair pass and then re-check the round with the engine.
 * @param {object} options - pass options.
 * @param {any} options.ctx - host context.
 * @param {Record<string, any>} options.settings - effective settings.
 * @param {number} options.round - round index the page is on.
 * @param {string} [options.tag] - detection tag; defaults to `v{round}`.
 * @param {number} [options.maxParas] - cap.
 * @param {Record<string, any>} options.job - job record to mutate.
 * @param {AbortSignal} [options.signal] - cancellation.
 * @param {(line: string) => void} [options.log] - engine line sink.
 * @returns {Promise<Record<string, any>>} the same job record.
 */
export async function runRepairPass({ ctx, settings, round, tag, maxParas, job, signal, log }) {
  const root = settings.root
  const effectiveTag = typeof tag === 'string' && /^v\d+$/.test(tag) ? tag : `v${round}`
  job.step = '读取复核与检测结果'
  const review = buildReview(root, round)
  const report = buildReport(root, effectiveTag)
  const doc = buildDocument(root, { tag: effectiveTag, round, includeAbstract: settings.includeAbstract === true })
  const targets = pickTargets({ review, report, doc, max: Number(maxParas) || DEFAULT_MAX })
  job.total = targets.length
  job.plan = targets.map((item) => ({ paraId: item.paraId, why: item.why, fused: item.fused }))
  if (targets.length === 0) {
    job.step = '没有需要修复的段落'
    job.status = 'done'
    job.finishedAt = new Date().toISOString()
    return job
  }

  for (const target of targets) {
    if (signal?.aborted === true) {
      job.status = 'stopped'
      break
    }
    job.current = target.paraId
    job.step = `改写 ${target.paraId}`
    const picked = pickRecipe(root, { tag: effectiveTag, paraId: target.paraId })
    const outcome = await rewriteOne({
      ctx,
      settings,
      paraId: target.paraId,
      round,
      tag: effectiveTag,
      skillId: settings.skillId,
      methodId: settings.methodId,
      instruction: '',
      recipe: picked.recipe,
    })
    if (outcome.ok !== true) {
      job.failed += 1
      job.items.push({ paraId: target.paraId, accepted: false, why: target.why, error: outcome.error ?? '模型没有给出候选' })
    } else if (outcome.state !== 'VERIFIED') {
      job.failed += 1
      job.items.push({
        paraId: target.paraId,
        accepted: false,
        why: target.why,
        error: `候选未过保真/幅度：${(outcome.fidelity?.reasons ?? []).join('；').slice(0, 80)}`,
      })
    } else {
      applyRewrites({
        root,
        round,
        items: [{
          paraId: target.paraId,
          text: outcome.after,
          parts: Array.isArray(outcome.parts) ? outcome.parts : null,
          insert: typeof outcome.insert === 'string' ? outcome.insert : null,
          state: 'ACCEPTED',
          reason: `一键修复：${recipeLabel(picked.recipe)}`,
          source: 'repair',
          skill: outcome.skill ?? null,
          method: outcome.method ?? null,
          similarity: outcome.similarity ?? null,
          fidelity: { ok: outcome.fidelity?.ok, reasons: outcome.fidelity?.reasons ?? [] },
        }],
      })
      job.items.push({
        paraId: target.paraId,
        accepted: true,
        why: target.why,
        recipe: recipeLabel(picked.recipe),
        structural: outcome.structural === true,
        similarity: outcome.similarity,
        chars: outcome.chars,
      })
    }
    job.done += 1
    if (typeof ctx?.logger?.info === 'function') {
      ctx.logger.info(`repair ${target.paraId}: ${job.items[job.items.length - 1].accepted ? 'accepted' : 'rejected'}`)
    }
  }
  job.current = null
  if (job.status === 'stopped') return job

  job.step = '重跑检测（stage）'
  const stageOutcome = await runEngine({
    python: settings.python,
    root,
    args: ['stage', '--tag', effectiveTag],
    onLine: (line) => log?.(line),
    signal,
    timeoutMs: 45 * 60 * 1000,
  })
  job.engine = { stage: stageOutcome.code }
  if (stageOutcome.code !== 0) {
    job.status = 'failed'
    job.error = `stage 失败（exit ${stageOutcome.code}）：${String(stageOutcome.stdout ?? '').split('\n').slice(-3).join(' ')}`
    job.finishedAt = new Date().toISOString()
    return job
  }

  job.step = '重跑复核（review）'
  const reviewOutcome = await runEngine({
    python: settings.python,
    root,
    args: ['review', '--round', String(round)],
    onLine: (line) => log?.(line),
    signal,
    timeoutMs: 20 * 60 * 1000,
  })
  job.engine.review = reviewOutcome.code
  if (reviewOutcome.code !== 0) {
    job.status = 'failed'
    job.error = `review 失败（exit ${reviewOutcome.code}）：${String(reviewOutcome.stdout ?? '').split('\n').slice(-3).join(' ')}`
    job.finishedAt = new Date().toISOString()
    return job
  }

  const planPath = join(root, '04_plan', `plan_v${Math.max(0, round - 1)}.json`)
  if (existsSync(planPath)) {
    job.step = '读回复核裁判'
  const verdicts = buildReview(root, round)
  if (verdicts !== null) {
    job.reviewPass = verdicts.machinePass === true
    const failed = new Set([...(verdicts.issues ?? []), ...(verdicts.perPara ?? [])
      .filter((entry) => entry.state !== 'VERIFIED')
      .map((entry) => entry.paraId)])
    for (const item of job.items) {
      if (failed.has(item.paraId)) {
        const row = (verdicts.perPara ?? []).find((entry) => entry.paraId === item.paraId)
        item.reviewRejected = true
        item.reviewReason = row === undefined
          ? '复核仍判未过'
          : `${row.state}${(row.issues ?? []).length > 0 ? `：${(row.issues ?? []).slice(0, 3).join('、')}` : ''}${row.reason ? `：${String(row.reason).slice(0, 40)}` : ''}`
      }
    }
    if (verdicts.machinePass !== true) {
      job.gateNote = `复核仍未通过（${[...failed].slice(0, 5).join('、') || '有未过段'}），门禁不会给 PASS`
    }
  }

  job.step = '跑门禁（gate）'
    const gateOutcome = await runEngine({
      python: settings.python,
      root,
      args: ['gate', '--round', String(round), '--tag', effectiveTag],
      onLine: (line) => log?.(line),
      signal,
      timeoutMs: 20 * 60 * 1000,
    })
    job.engine.gate = gateOutcome.code
    if (gateOutcome.code !== 0) job.gateNote = `gate 失败（exit ${gateOutcome.code}）：${String(gateOutcome.stdout ?? '').split('\n').slice(-3).join(' ')}`
  } else {
    job.gateNote = `缺 plan_v${Math.max(0, round - 1)}.json，跳过门禁；先跑处方或手工建占位计划`
  }

  job.status = 'done'
  job.step = '完成'
  job.finishedAt = new Date().toISOString()
  return job
}

/**
 * Start a repair job and hand it back for polling.
 * @param {object} options - start options.
 * @returns {Record<string, any>} job record.
 */
export function startRepairJob({ ctx, settings, round, tag, maxParas, log }) {
  const job = createJob('repair', 0, { round, tag: tag ?? `v${round}` })
  void runRepairPass({ ctx, settings, round, tag, maxParas, job, log }).catch((error) => {
    job.status = 'failed'
    job.error = error?.message ?? String(error)
    job.finishedAt = new Date().toISOString()
  })
  return job
}