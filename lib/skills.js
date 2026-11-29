/**
 * Rewrite skill registry.
 *
 * Two sources feed the page's skill picker:
 *  1. Skills that already exist on disk in the SOP root (`skills/polish-academic-zh`,
 *     `skills/upstream/aigc-reduce`, ...). Their `SKILL.md` is the actual instruction
 *     text, so the page executes the same skill the author wrote instead of a
 *     paraphrase of it.
 *  2. Built-in rewrite modes that ship with the plugin, for readers who have no
 *     skill directory: standard de-AI, rhythm-only, structure-only, trim-only.
 *
 * Every skill is paired with a *method* (how far the rewrite may go), because the
 * same skill used as "只改句长" and as "整段重写" produces very different text.
 *
 * What reaches the prompt is chosen by `textpack.js`: sections are ranked against
 * the paragraph being rewritten and the tables/code blocks are preserved, so a
 * 33000-character skill contributes its pattern list instead of its introduction.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { extractRules, referenceCandidates, tokens } from './textpack.js'

/** Upper bound on the rule text put into a prompt for one rewrite. */
const EXCERPT_CAP = 4200

/** Ranking query used when no paragraph is available yet (catalog listing). */
const NEUTRAL_QUERY = tokens('改写 替换 句式 句长 结构 名词链 模板 禁止 保留 检查 自检 规则 学术语体')

/** Built-in skills: always available, even when the root has no skill directory. */
const BUILTIN = [
  {
    id: 'deai-standard',
    name: '常规降痕',
    tag: '内置',
    hint: '句长节奏 + 语序 + 主被动 + 模板句，修改率控制在 15–45%',
    directive: [
      '按"定点改写"执行：逐句操作，保留原文大部分措辞与全部事实，只改信息组织方式。',
      '优先处理：三项以上并列清单、句长高度均匀的连续句、段尾元话语（"这一结论表明""上述分析说明""为后续研究提供依据"）、',
      '"首先/其次/最后""不仅…而且""值得注意的是"这类模板连接、抽象名词链（"X的Y的Z"三层嵌套）。',
      '句长要有起伏：允许 8 字短句与 60 字长句相邻，但不能写成短句串加连接词。',
      '不做同义词轮换：换词不算改写，改动幅度主要来自句法。',
    ].join('\n'),
  },
  {
    id: 'deai-rhythm',
    name: '只调节奏',
    tag: '内置',
    hint: '只动句长与停顿，不改信息顺序、不动术语',
    directive: [
      '只做一件事：调整句子长度分布与停顿位置。',
      '长句拆成两个短句时，必须保留原句的全部限定语与条件；短句合并时不得引入新的因果或递进关系。',
      '段落内的信息顺序完全不变，术语、数字、引用、专有名词原样保留。',
    ].join('\n'),
  },
  {
    id: 'deai-structure',
    name: '只改结构',
    tag: '内置',
    hint: '排比改递进、结论前置、抽象名词链变动词短语',
    directive: [
      '只改段落结构与句法角色，不改句长分布之外的表层用词。',
      '三项以上并列改成带限定条件的递进或因果；结论从段尾前置到段首时，必须保留原文的限定条件。',
      '抽象名词链改成书面动词短语；术语的字词不动，但可以改变它在句中的语法角色（主语挪到宾语是允许的）。',
    ].join('\n'),
  },
  {
    id: 'deai-trim',
    name: '只做删减',
    tag: '内置',
    hint: '删套话、膨胀词、空洞结论，不新增一个字',
    directive: [
      '只做删减：删掉没有信息量的修饰（"非常""进一步""有效地""在一定程度上"）、空洞结论句、重要性膨胀词。',
      '不得新增任何词句，不得拆分或合并句子；删完后句子必须仍然语法完整。',
      '如果删到只剩骨架已经不构成完整段落，就保留最少的必要成分，并在 reason 里说明。',
    ].join('\n'),
  },
]

/** Skills present on disk in the SOP root, in the order the picker shows them. */
const DISCOVERED = [
  { id: 'polish-academic-zh', rel: 'skills/polish-academic-zh', name: '论文润色（SOP 主笔）', tag: '自建', hint: '六条裁决 + 四条铁律的定点改写', kind: 'rewrite' },
  { id: 'aigc-reduce', rel: 'skills/upstream/aigc-reduce', name: 'AIGC 降重', tag: '降AI', hint: '扫描定位 → 确定性替换 → 句子级重构', kind: 'rewrite' },
  { id: 'cnki-aigc', rel: 'skills/upstream/cnki-aigc', name: '知网红区改写', tag: '降AI', hint: '把红区段落落出红色区间', kind: 'rewrite' },
  { id: 'blader-humanizer', rel: 'skills/upstream/blader-humanizer', name: '去机器味', tag: '降AI', hint: 'not-X-but-Y、一句话收尾、三连排比等 AI 腔', kind: 'rewrite' },
  { id: 'paper-skill', rel: 'skills/upstream/paper-skill', name: '论文写作规范', tag: '论文', hint: 'claim/evidence/citation 可追溯，禁造数据', kind: 'rewrite' },
  { id: 'k-dense-writing', rel: 'skills/upstream/k-dense-scientific-agent-skills/skills/scientific-writing', name: '科学写作（K-Dense）', tag: '论文', hint: 'IMRaD 结构、证据账本、期刊格式与可复现性', kind: 'rewrite' },
  { id: 'reviewer-aigc', rel: 'skills/reviewer-aigc', name: '审稿人视角', tag: '自建', hint: '按审稿人关注点检查改写是否成立', kind: 'review' },
]

/** Methods: how far a rewrite may go, orthogonal to which skill drives it. */
export const METHODS = [
  { id: 'rewrite', name: '整段重写', hint: '在保真前提下重排整段，改动幅度最大' },
  { id: 'sentences', name: '只改高风险句', hint: '只动检测标红的句子，其余原样保留' },
  { id: 'rhythm', name: '只调节奏', hint: '只改句长与停顿' },
  { id: 'structure', name: '只改结构', hint: '只改排比/语序/名词链' },
  { id: 'trim', name: '只删不改', hint: '只删套话与膨胀词' },
]

/** Cache of read skill files, keyed by absolute path and file identity. */
const CACHE = new Map()

/**
 * Read one skill file and keep a prompt-sized rule window.
 * @param {string} root - SOP root.
 * @param {string} rel - root-relative skill directory.
 * @param {Set<string>} [query] - tokens of the paragraph being rewritten.
 * @param {number} [budget] - character budget.
 * @returns {{ available: boolean, excerpt: string, chars: number, raw: string, path: string, dir: string, description: string, picked: string[], dropped: string[], refs: string[] }} skill text.
 */
export function readSkillFile(root, rel, query = NEUTRAL_QUERY, budget = EXCERPT_CAP) {
  const dir = join(root, rel)
  const path = join(dir, 'SKILL.md')
  if (!existsSync(path)) return { available: false, excerpt: '', chars: 0, raw: '', path, dir, description: '', picked: [], dropped: [], refs: [] }
  let info
  try {
    info = statSync(path)
  } catch {
    return { available: false, excerpt: '', chars: 0, raw: '', path, dir, description: '', picked: [], dropped: [], refs: [] }
  }
  let raw = ''
  const key = `${path}:${info.size}:${Math.floor(info.mtimeMs)}`
  const cached = CACHE.get(key)
  if (cached === undefined) {
    try {
      raw = readFileSync(path, 'utf8')
    } catch {
      return { available: false, excerpt: '', chars: 0, raw: '', path, dir, description: '', picked: [], dropped: [], refs: [] }
    }
    CACHE.set(key, { raw })
  } else {
    raw = cached.raw
  }
  const window = extractRules(raw, budget, query, { lineCap: 420, maxSections: 10 })
  return {
    available: true,
    excerpt: window.text,
    chars: raw.length,
    raw,
    path,
    dir,
    description: typeof window.meta.description === 'string' ? window.meta.description : '',
    picked: window.picked,
    dropped: window.dropped,
    refs: listReferenceFiles(dir),
  }
}

/**
 * Markdown files under one skill directory, root-relative to that directory.
 * @param {string} dir - absolute skill directory.
 * @returns {string[]} relative paths such as `references/ai-patterns.md`.
 */
export function listReferenceFiles(dir) {
  const found = []
  const walk = (current, prefix, depth) => {
    if (depth > 2) return
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const rel = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        walk(join(current, entry.name), rel, depth + 1)
        continue
      }
      if (/\.md$/i.test(entry.name) && entry.name !== 'SKILL.md') found.push(rel)
    }
  }
  walk(dir, '', 0)
  return found.sort()
}

/**
 * The skill catalog the page's breadcrumb renders.
 * @param {string} root - SOP root.
 * @returns {{ skills: Array<Record<string, any>>, methods: Array<Record<string, any>> }} catalog.
 */
export function listSkills(root) {
  const skills = BUILTIN.map((skill) => ({
    id: skill.id,
    name: skill.name,
    tag: skill.tag,
    hint: skill.hint,
    source: 'builtin',
    available: true,
    chars: skill.directive.length,
    excerptChars: skill.directive.length,
    rules: 1,
    refs: 0,
  }))
  for (const entry of DISCOVERED) {
    const file = readSkillFile(root, entry.rel)
    skills.push({
      id: entry.id,
      name: entry.name,
      tag: entry.tag,
      kind: entry.kind ?? 'rewrite',
      hint: file.available ? entry.hint : `${entry.hint}（本机没有这个 skill）`,
      source: file.available ? file.path : entry.rel,
      available: file.available,
      chars: file.chars,
      excerptChars: file.excerpt.length,
      rules: file.picked.length,
      refs: file.refs.length,
    })
  }
  return { skills, methods: METHODS.map((method) => ({ ...method })) }
}

/**
 * Resolve one picker id to the text a rewrite may use.
 * @param {string} root - SOP root.
 * @param {string} skillId - selected skill id.
 * @param {Set<string>} [query] - tokens of the paragraph being rewritten.
 * @returns {{ id: string, name: string, directive: string, source: string, rel: string, missing: boolean, requested: string, picked: string[], dropped: string[], refs: string[], available: string[] }} resolved skill.
 */
export function resolveSkill(root, skillId, query = NEUTRAL_QUERY) {
  const requested = typeof skillId === 'string' ? skillId.trim() : ''
  const builtin = BUILTIN.find((entry) => entry.id === requested)
  if (builtin !== undefined) {
    return {
      id: builtin.id, name: builtin.name, directive: builtin.directive, source: 'builtin', rel: '',
      missing: false, requested, picked: ['内置'], dropped: [], refs: [], available: [],
    }
  }
  const entry = DISCOVERED.find((item) => item.id === requested)
  if (entry === undefined) {
    // An unknown id must not silently run a different skill: fall back to the
    // built-in standard and report the miss so the page can say so.
    const fallback = BUILTIN[0]
    return {
      id: fallback.id, name: fallback.name, directive: fallback.directive, source: 'builtin-fallback',
      rel: '', missing: true, requested, picked: ['内置'], dropped: [], refs: [], available: [],
    }
  }
  const file = readSkillFile(root, entry.rel, query)
  if (!file.available) {
    const fallback = BUILTIN[0]
    return {
      id: fallback.id, name: fallback.name, directive: fallback.directive, source: 'builtin-fallback',
      rel: entry.rel, missing: true, requested, picked: ['内置'], dropped: [], refs: [], available: [],
    }
  }
  return {
    id: entry.id,
    name: entry.name,
    directive: file.excerpt,
    source: file.path,
    rel: entry.rel,
    missing: false,
    requested,
    picked: file.picked,
    dropped: file.dropped,
    refs: referenceCandidates(file.raw, file.refs),
    available: file.refs,
  }
}

/**
 * The method clause appended to the skill directive.
 * @param {string} methodId - selected method id.
 * @returns {{ id: string, name: string, directive: string }} resolved method.
 */
export function resolveMethod(methodId) {
  const id = typeof methodId === 'string' && methodId.length > 0 ? methodId : 'rewrite'
  const method = METHODS.find((entry) => entry.id === id) ?? METHODS[0]
  const directive = {
    rewrite: '方式：整段重写。可以在保留全部事实与保护片段的前提下重排整段句法。',
    sentences: '方式：只改被标记为高风险的句子。其余句子一字不动，改完段落的衔接词可以微调。',
    rhythm: '方式：只调整句长与停顿，信息顺序与用词尽量保持不变。',
    structure: '方式：只改段落结构与句法角色（排比转递进、结论前置、名词链转动词短语），表层用词尽量少动。',
    trim: '方式：只删不加。删除套话、膨胀词、空洞结论，不得引入任何新词句。',
  }[method.id]
  return { id: method.id, name: method.name, directive }
}

/**
 * Whether a picker id may drive a rewrite. Review skills only inspect a rewrite,
 * so they are kept out of the style picker and out of the batch pass.
 * @param {string} skillId - candidate id.
 * @returns {boolean} true when the id styles text.
 */
export function isRewriteSkill(skillId) {
  const id = typeof skillId === 'string' ? skillId.trim() : ''
  if (id.length === 0) return false
  if (BUILTIN.some((entry) => entry.id === id)) return true
  const entry = DISCOVERED.find((item) => item.id === id)
  return entry !== undefined && (entry.kind ?? 'rewrite') !== 'review'
}

/**
 * Compose a plain system prompt for one rewrite call without the reference layer.
 * Kept for callers that only need the rules; `context.js` builds the full pack.
 * @param {string} root - SOP root.
 * @param {string} skillId - skill id.
 * @param {string} methodId - method id.
 * @returns {{ system: string, skill: Record<string, any>, method: Record<string, any> }} prompt parts.
 */
export function buildRewriteSystem(root, skillId, methodId) {
  const skill = resolveSkill(root, skillId)
  const method = resolveMethod(methodId)
  const system = [
    '你是这篇学位论文的改写执行者。你只改表达，不改内容。',
    '',
    '四条铁律，违反任何一条这次改写就作废：',
    '1. 不新增事实、数据、结论、案例或文献；不删除、不改动引用标记（[4]、[12]、[4,12]）、数字、百分比、专业术语与缩略语。',
    '2. 保护片段里的每一个字符串必须原样出现，大小写与标点都不变。',
    '3. 不得把书面语改成口语；不得使用网络用语、感叹号、设问式口语、第一人称情绪表达。',
    '4. 不做逐词同义替换。改动必须来自信息组织：句长节奏、语序、主被动、指代是否显式、并列是否改成递进。',
    '',
    `【本次技能】${skill.name}`,
    skill.directive,
    '',
    `【本次方式】${method.name}`,
    method.directive,
    '',
    '输出只有一个 JSON 对象，第一个字符是 { ，最后一个字符是 } ，不要代码围栏，不要前后解释：',
    '{"rewritten":"改写后的整段文字","reason":"不超过50字：按技能要求做了什么、保了什么","actions":["拆分长句","排比改递进"],"risk_self":"低|中|高"}',
  ].join('\n')
  return { system, skill, method }
}