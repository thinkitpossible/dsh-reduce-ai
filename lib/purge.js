/**
 * History cleanup.
 *
 * A full run archives the whole artifact tree per round, so `runs/` grows by
 * hundreds of megabytes and every earlier attempt stays on disk forever. The
 * delivery page needs a single button that reclaims that space without touching
 * what the author is about to hand in: `08_final`, `09_acceptance`, the sealed
 * input, the config, the newest report and the newest round always survive.
 */
import { cpSync, existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RUNTIME_DIR } from './config.js'
import { listTags } from './engine.js'

/**
 * Directories whose contents are deliverables, not history. A finished run
 * leaves these empty in the live tree because `sop.py` moves them into
 * `runs/archive_*`; deleting that archive without moving them back would throw
 * away the only copy of the final DOCX.
 */
const DELIVERABLE_DIRS = ['08_final', '09_acceptance']

/** Single files that only exist inside a run archive once a run finishes. */
const DELIVERABLE_FILES = [
  ['08_final', '未收敛报告.md'],
]

/** Round-scoped artifact files that can be removed once a newer round exists. */
const ROUND_PATTERNS = [
  { dir: '04_plan', pattern: /^plan_v(\d+)\.json(\.ai\.json)?$/ },
  { dir: '05_draft', pattern: /^draft_v(\d+)\.json$/ },
  { dir: '06_review', pattern: /^review_v(\d+)\.json$/ },
  { dir: '07_gate', pattern: /^gate_round(\d+)\.json$/ },
]

/** Extra files under those directories that belong to a round. */
const ROUND_EXTRAS = {
  '06_review': [/^ai_review_v(\d+)\.json$/, /^conflicts\.md$/],
}

/**
 * Recursive size of one path, in bytes.
 * @param {string} path - file or directory.
 * @returns {number} bytes.
 */
function sizeOf(path) {
  if (!existsSync(path)) return 0
  let info
  try {
    info = statSync(path)
  } catch {
    return 0
  }
  if (info.isFile()) return info.size
  if (!info.isDirectory()) return 0
  let total = 0
  let entries = []
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) total += sizeOf(join(path, entry.name))
  return total
}

/**
 * Newest run archive directory, if any.
 * @param {string} root - SOP root.
 * @returns {{ name: string, absolute: string } | null} archive.
 */
function newestArchive(root) {
  const base = join(root, 'runs')
  if (!existsSync(base)) return null
  let entries = []
  try {
    entries = readdirSync(base, { withFileTypes: true })
  } catch {
    return null
  }
  const dirs = entries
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
  return dirs.length === 0 ? null : { name: dirs[0].name, absolute: dirs[0].absolute }
}

/**
 * Move the deliverables out of the newest archive and into the live tree before
 * the archive is deleted. A no-op when the live directory already holds files,
 * because then the live copy is the one the reader is looking at.
 * @param {string} root - SOP root.
 * @returns {string[]} descriptions of what was rescued.
 */
export function rescueDeliverables(root) {
  const archive = newestArchive(root)
  if (archive === null) return []
  const rescued = []
  for (const dir of DELIVERABLE_DIRS) {
    const source = join(archive.absolute, dir)
    const live = join(root, dir)
    if (!existsSync(source)) continue
    if (countFiles(live) > 0) continue
    try {
      cpSync(source, live, { recursive: true })
      rescued.push(`${dir}/ ← ${archive.name}`)
    } catch {
      /* a locked file leaves the rest of the rescue intact */
    }
  }
  for (const [dir, name] of DELIVERABLE_FILES) {
    const source = join(archive.absolute, dir, name)
    const live = join(root, dir, name)
    if (!existsSync(source) || existsSync(live)) continue
    try {
      cpSync(source, live)
      rescued.push(`${dir}/${name} ← ${archive.name}`)
    } catch {
      /* best effort */
    }
  }
  return rescued
}

/**
 * Space currently used by the paths a purge would touch.
 * @param {string} root - SOP root.
 * @returns {Record<string, number>} bytes per scope, plus a total.
 */
export function measureHistory(root) {
  const archives = sizeOf(join(root, 'runs'))
  const logs = sizeOf(join(root, 'logs')) + sizeOf(join(RUNTIME_DIR, 'host-errors.log'))
  const uploads = sizeOf(join(RUNTIME_DIR, 'uploads'))
  const intermediate = intermediateSize(root)
  return {
    archives,
    logs,
    uploads,
    intermediate,
    total: archives + logs + uploads + intermediate,
    files: {
      archives: countFiles(join(root, 'runs')),
      logs: countFiles(join(root, 'logs')),
      uploads: countFiles(join(RUNTIME_DIR, 'uploads')),
      intermediate: intermediateSize(root, true),
    },
  }
}

/**
 * Number of files under a directory.
 * @param {string} path - directory.
 * @returns {number} count.
 */
function countFiles(path) {
  if (!existsSync(path)) return 0
  let total = 0
  let entries = []
  try {
    entries = readdirSync(path, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) total += countFiles(child)
    else total += 1
  }
  return total
}

/**
 * Rounds that are no longer the newest one.
 * @param {string} root - SOP root.
 * @returns {number[]} removable round numbers.
 */
function staleRounds(root) {
  const rounds = new Set()
  for (const { dir, pattern } of ROUND_PATTERNS) {
    let names = []
    try {
      names = readdirSync(join(root, dir))
    } catch {
      continue
    }
    for (const name of names) {
      const match = pattern.exec(name)
      if (match !== null) rounds.add(Number(match[1]))
    }
  }
  const sorted = [...rounds].sort((a, b) => a - b)
  if (sorted.length <= 1) return []
  const newest = sorted[sorted.length - 1]
  return sorted.filter((round) => round !== newest)
}

/**
 * Size (or file count) of the removable round artifacts.
 * @param {string} root - SOP root.
 * @param {boolean} [countOnly] - return a file count instead of bytes.
 * @returns {number} bytes or count.
 */
function intermediateSize(root, countOnly) {
  let total = 0
  const stale = new Set(staleRounds(root))
  for (const { dir, pattern } of ROUND_PATTERNS) {
    let names = []
    try {
      names = readdirSync(join(root, dir))
    } catch {
      continue
    }
    for (const name of names) {
      const extra = (ROUND_EXTRAS[dir] ?? []).some((re) => re.test(name))
      const match = pattern.exec(name)
      const round = match === null ? null : Number(match[1])
      const removable = extra || (round !== null && stale.has(round))
      if (!removable) continue
      const path = join(root, dir, name)
      total += countOnly === true ? 1 : sizeOf(path)
    }
  }
  // Older report tags beyond the newest one are history too: the page only ever
  // reads the newest tag unless the reader explicitly switches, and the switch
  // list is rebuilt from what remains.
  const tags = listTags(root)
  for (const tag of tags.slice(0, Math.max(0, tags.length - 1))) {
    const path = join(root, '03_report', `report_${tag}.json`)
    total += countOnly === true ? 1 : sizeOf(path)
  }
  return total
}

/**
 * Delete the chosen history scopes.
 * @param {string} root - SOP root.
 * @param {{ archives?: boolean, logs?: boolean, uploads?: boolean, intermediate?: boolean }} scopes - what to remove.
 * @returns {{ freedBytes: number, removed: string[], kept: string[] }} outcome.
 */
export function purgeHistory(root, scopes) {
  const before = measureHistory(root)
  const removed = []
  const kept = []
  // Deliverables first: `08_final` / `09_acceptance` live inside the run
  // archive once a run finishes, so they are copied into the live tree before
  // the archive that holds them is deleted.
  const rescued = scopes.archives === true ? rescueDeliverables(root) : []
  const removePath = (path, label) => {
    if (!existsSync(path)) return
    try {
      rmSync(path, { recursive: true, force: true })
      removed.push(label)
    } catch {
      /* a locked file leaves the rest of the purge intact */
    }
  }
  if (scopes.archives === true) removePath(join(root, 'runs'), 'runs/ 运行归档')
  if (scopes.logs === true) {
    removePath(join(root, 'logs'), 'logs/ 引擎日志')
    removePath(join(RUNTIME_DIR, 'host-errors.log'), 'host-errors.log')
    removePath(join(RUNTIME_DIR, 'rewrite-attempts.jsonl'), 'rewrite-attempts.jsonl')
  }
  if (scopes.uploads === true) removePath(join(RUNTIME_DIR, 'uploads'), '.runtime/uploads 上传缓存')
  if (scopes.intermediate === true) {
    const stale = new Set(staleRounds(root))
    for (const { dir, pattern } of ROUND_PATTERNS) {
      let names = []
      try {
        names = readdirSync(join(root, dir))
      } catch {
        continue
      }
      for (const name of names) {
        const extra = (ROUND_EXTRAS[dir] ?? []).some((re) => re.test(name))
        const match = pattern.exec(name)
        const round = match === null ? null : Number(match[1])
        if (!extra && (round === null || !stale.has(round))) continue
        removePath(join(root, dir, name), `${dir}/${name}`)
      }
    }
    const tags = listTags(root)
    for (const tag of tags.slice(0, Math.max(0, tags.length - 1))) {
      removePath(join(root, '03_report', `report_${tag}.json`), `03_report/report_${tag}.json`)
    }
  }
  kept.push('08_final/ 终稿', '09_acceptance/ 验收', '01_input/ 封存原文', '00_config/ 配置', '最新一轮的 report / plan / draft / review / gate')
  const after = measureHistory(root)
  return {
    freedBytes: Math.max(0, before.total - after.total),
    removed,
    rescued,
    kept,
    usage: after,
  }
}