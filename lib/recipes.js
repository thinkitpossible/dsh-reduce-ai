/**
 * 配方（多技能搭配）目录 —— 实验沉淀，供"点菜"面板与 AI 挑选使用。
 *
 * 每个条目都是一段可执行工序：skillId + 该技能里被点名的部分（§模式/§小节）。
 * 实测数据来自 `tools/experiment.py` 的段落级 A/B：
 *   tools/experiment.py 05_draft/exp_recipes.json / exp_courses.json
 * 口径：Δfused 相对该段现状；负数=下降。
 */
import { join } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'

/** 三道工序的候选原料。 */
export const COURSES = [
  {
    id: 'starter',
    name: '前菜',
    hint: '先扫表层痕迹，改动最小，通常选 1 道',
    items: [
      {
        id: 'humanizer-sweep',
        name: '去机器味扫街',
        skillId: 'blader-humanizer',
        parts: ['§6 三段式排比', '§2 单句收尾', '§13 夸张与重要性膨胀'],
        note: '删三连排比、删段尾短句收束、压掉"至关重要/不可忽视"',
      },
      {
        id: 'cnki-triad',
        name: '拆顿号排比',
        skillId: 'cnki-aigc',
        parts: ['§模式5 模板段：三/四项工整排比'],
        note: '三/四项"A、B、C"一律改逗号或分句',
      },
      {
        id: 'paper-contract',
        name: '科研段落契约',
        skillId: 'paper-skill',
        parts: ['paragraph-architecture：Role / Topic sentence / Development / Exit'],
        note: '先定主题句、证据、出口；适合"一段两个论点"或段尾无推进',
      },
    ],
  },
  {
    id: 'main',
    name: '正菜',
    hint: '决定降幅的主工序，选 1–2 道；两道以上按顺序执行',
    items: [
      {
        id: 'cnki-rhythm',
        name: '知网·句法节奏',
        skillId: 'cnki-aigc',
        parts: ['§模式1 句法节奏的可预测性'],
        note: '拆长句、造句长落差（避免等长句平铺，D1 会反升）',
      },
      {
        id: 'cnki-density',
        name: '知网·信息密度',
        skillId: 'cnki-aigc',
        parts: ['§模式2 信息密度的均匀性'],
        note: '补 1–3 句口径/读法/从属说明；解释句要长短不一',
      },
      {
        id: 'cnki-connector',
        name: '知网·连接词功能化',
        skillId: 'cnki-aigc',
        parts: ['§模式4 连接词功能重叠'],
        note: '因此/从而/进而只留一个因果，其余换补充、对照、转述',
      },
      {
        id: 'cnki-termposition',
        name: '知网·术语句法位',
        skillId: 'cnki-aigc',
        parts: ['§模式3 术语的句法位置固定'],
        note: '术语字词不动，把它从主语挪到宾语或话题',
      },
      {
        id: 'aigc-sentence',
        name: 'AIGC 降重·句子级重构',
        skillId: 'aigc-reduce',
        parts: ['三轮降重协议：减法 → 加法 → 审计'],
        note: '确定性替换表 + 句子级重构；单独用几乎不动分',
      },
      {
        id: 'science-ledger',
        name: '科学写作·证据账本',
        skillId: 'k-dense-scientific-agent-skills',
        parts: ['evidence_workflow：claim ↔ evidence 对齐、口径先行'],
        note: '给每句挂上它所依据的那一条，补口径句时用它',
      },
    ],
  },
  {
    id: 'finish',
    name: '收尾',
    hint: '最后过一遍，防止拆句反升；选 1 道',
    items: [
      {
        id: 'humanizer-closer',
        name: '去机器味·复查',
        skillId: 'blader-humanizer',
        parts: ['§2 单句收尾复查', '§8 破折号', '§19 标签化'],
        note: '专门复查拆句后有没有又变成短句串或标签化',
      },
      {
        id: 'cnki-density-one',
        name: '知网·补一句密度',
        skillId: 'cnki-aigc',
        parts: ['§模式2（仅补 1 句口径）'],
        note: '收尾时只允许加 1 句，防止越改越长',
      },
      {
        id: 'aigc-replace',
        name: 'AIGC·确定性替换',
        skillId: 'aigc-reduce',
        parts: ['参考表替换（replacement-tables）'],
        note: '只换词不改句，必须放在结构改动之后',
      },
    ],
  },
]

/**
 * 实验验证过的整套配方。measured 为段落级 Δfused（P222 长论述 / P108 短段 / P247 数值密集）。
 */
export const RECOMMENDED = [
  {
    id: 'combo-R3',
    name: '通用主力：去机器味 → 知网连词',
    starter: ['humanizer-sweep'],
    main: ['cnki-connector'],
    finish: ['humanizer-closer'],
    measured: { P222: -0.166, P108: -0.198, P247: 0.044 },
    mean: -0.107,
    useWhen: 'd1 ≥0.50，或段落里三连排比、单句收尾、夸张词明显；短段首选',
  },
  {
    id: 'combo-R1',
    name: '长论述冲刺：拆句节奏 → 补密度',
    starter: ['cnki-triad'],
    main: ['cnki-rhythm', 'cnki-density'],
    finish: ['humanizer-closer'],
    measured: { P222: -0.283, P108: 0.018, P247: 0.132 },
    mean: -0.044,
    useWhen: 'd3 ≥0.60、单段 >150 字、数字不密集；单段降幅最大',
  },
  {
    id: 'combo-K2',
    name: '科研契约直达：重排 → 补密度 → 替换',
    starter: ['paper-contract'],
    main: ['cnki-density'],
    finish: ['aigc-replace'],
    measured: { P222: -0.063, P108: 0.173, P247: 0.087 },
    mean: 0.066,
    useWhen: '段落有两个论点、段尾没有推进；短段与数值段禁用（实测会反升）',
  },
  {
    id: 'combo-K3',
    name: '排比清理：拆排比 → 挪术语位 → 复查',
    starter: ['cnki-triad'],
    main: ['cnki-termposition'],
    finish: ['humanizer-closer'],
    measured: { P222: -0.010, P108: -0.015, P247: -0.037 },
    mean: -0.021,
    useWhen: '三处实测全负、波动最小；适合保守送审，降幅不大但不冒反升风险',
  },
  {
    id: 'combo-S1',
    name: '数值护栏：科研解读 → 补口径 → 复查',
    starter: ['paper-contract'],
    main: ['science-ledger', 'cnki-density'],
    finish: ['humanizer-closer'],
    measured: null,
    mean: null,
    useWhen: '受保护字段（数值/百分比/引文/术语/引号）覆盖 ≥50% 的段落自动走这条：先把数据讲成口径与读法，再补一句解释',
  },
]

const ALL_ITEMS = COURSES.flatMap((course) => course.items.map((item) => ({ ...item, course: course.id })))
const ITEM_BY_ID = new Map(ALL_ITEMS.map((item) => [item.id, item]))
const COMBO_BY_ID = new Map(RECOMMENDED.map((combo) => [combo.id, combo]))

export function itemById(id) {
  return ITEM_BY_ID.get(id) ?? null
}

export function comboById(id) {
  return COMBO_BY_ID.get(id) ?? null
}

export function normalizeRecipe(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const pick = (value, course) => (Array.isArray(value) ? value : [])
    .map(String)
    .filter((id) => ITEM_BY_ID.get(id) !== undefined && ITEM_BY_ID.get(id).course === course)
    .slice(0, course === 'main' ? 3 : 2)
  const recipe = {
    comboId: typeof raw.comboId === 'string' ? raw.comboId : null,
    starter: pick(raw.starter, 'starter'),
    main: pick(raw.main, 'main'),
    finish: pick(raw.finish, 'finish'),
  }
  if (recipe.starter.length + recipe.main.length + recipe.finish.length === 0) return null
  return recipe
}

export function recipeLabel(recipe) {
  if (recipe === null || recipe === undefined) return '未点菜'
  const combo = recipe.comboId === null ? null : comboById(recipe.comboId)
  if (combo !== null) return combo.name
  const names = ['starter', 'main', 'finish']
    .flatMap((course) => (recipe[course] ?? []).map((id) => itemById(id)?.name ?? id))
  return names.length === 0 ? '未点菜' : names.join(' + ')
}

/**
 * 受保护字段占比的触发线：超过这条线，段落里能改的字已经不到一半，
 * 再按普通配方改只会让数值与引文被拆散，必须改走科研写作的解读方式。
 */
export const PROTECTED_FORCE_RATIO = 0.5

/**
 * 科研解读的触发判定。
 *
 * 两条线都指向同一件事：这一段的主干是数据，不是叙述。
 *  1) 受保护字段覆盖 ≥50%：能自由改的字不到一半（作者给的硬规则）；
 *  2) 数值 token ≥8：数据本身撑起这一段，普通配方会把它拆成流水账。
 * @param {{ text?: string, protected_spans?: string[], protectedSpans?: string[] }} para 段落
 * @returns {{ forced: boolean, why: string, ratio: number, covered: number, chars: number, spans: number, digits: number }}
 */
export function scienceTrigger(para) {
  const profile = protectedProfile(para)
  const digits = (String(para?.text ?? '').match(/\d+(?:\.\d+)?/g) ?? []).length
  const percent = Math.round(profile.ratio * 100)
  if (profile.ratio >= PROTECTED_FORCE_RATIO) {
    return { ...profile, digits, forced: true, why: `受保护字段覆盖 ${percent}%（${profile.covered}/${profile.chars} 字，${profile.spans} 个片段，超过 50%）` }
  }
  if (digits >= 8) {
    return { ...profile, digits, forced: true, why: `数值 ${digits} 个、受保护覆盖 ${percent}%：这一段的主干是数据` }
  }
  return { ...profile, digits, forced: false, why: `受保护覆盖 ${percent}%、数值 ${digits} 个` }
}
 /**
 * 一个段落的受保护覆盖率：数值、百分比、[n] 引文、拉丁术语、引号原话，
 * 加上引擎标出来的 protected_spans，合起来占多少字（区间取并集，不重复计）。
 * @param {{ text?: string, protected_spans?: string[], protectedSpans?: string[] }} para 段落
 * @returns {{ ratio: number, covered: number, chars: number, spans: number }}
 */
export function protectedProfile(para) {
  const text = String(para?.text ?? '')
  const spans = Array.isArray(para?.protected_spans)
    ? para.protected_spans
    : Array.isArray(para?.protectedSpans) ? para.protectedSpans : []
  if (text.length === 0) return { ratio: 0, covered: 0, chars: 0, spans: spans.length }
  const intervals = []
  const add = (start, length) => {
    if (length > 0) intervals.push([start, start + length])
  }
  for (const raw of spans) {
    const needle = String(raw ?? '')
    if (needle.length === 0) continue
    let from = 0
    while (from <= text.length - needle.length) {
      const at = text.indexOf(needle, from)
      if (at < 0) break
      add(at, needle.length)
      from = at + needle.length
    }
  }
  for (const pattern of [/\d+(?:\.\d+)?%?/g, /\[\d+(?:[-,，]\d+)*\]/g, /[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*/g, /[“"「『《][^”"」』》]{1,40}[”"」』》]/g]) {
    pattern.lastIndex = 0
    let match = pattern.exec(text)
    while (match !== null) {
      add(match.index, match[0].length)
      match = pattern.exec(text)
    }
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let covered = 0
  let cursor = -1
  for (const [start, end] of intervals) {
    const from = Math.max(start, cursor)
    if (end > from) covered += end - from
    cursor = Math.max(cursor, end)
  }
  return {
    ratio: Math.min(1, covered / text.length),
    covered,
    chars: text.length,
    spans: spans.length,
  }
}

/** 段落被判定为"受保护字段过半"时，写给模型的科研解读工序。 */
const SCIENCE_READING = [
  '这一段受保护字段占比过半，能自由改写的字不到一半，按科研写作的证据账本方式来解读数据：',
  '- 只在下面给出的这段原文内部改写：研究对象、场景、条件、结论都必须来自原文，不得换成别的领域或另一项研究；',
  '- 技能文件里的范文、示例段落只是文体参考，不得把范文的研究对象、数据、结论或术语搬进这一段；',
  '- 数字、百分比、p 值、[n] 引文、术语、引号内原话逐字保留，出现次数、顺序与位置都不变，少一个即判失败；',
  '- 每个数值只做三件事：说清它是什么量（口径）、在什么条件下成立（条件与边界）、这组取值意味着什么（读法）；',
  '- 解释写成陈述句，一句只承担一个判断，句长长短交错，不列条目、不排比、不用"显著/大幅/至关重要"这类空话；',
  '- 不新增数值、文献与实验条件；字数控制在原文的 0.9–1.3 倍，不加小标题、不换段；',
  '- 写完自检：新增的每一句都能指回原文的某一个数或某一条条件。',
].join('\n')

/**
 * 把配方写成给模型看的工序清单（按前菜→正菜→收尾排序）。
 * @param {Record<string, any>|null} recipe 配方
 * @param {{ autoScience?: boolean }} [options] 是否追加科研解读段（受保护字段过半时）
 * @returns {string} 提示词片段
 */
export function recipeClause(recipe, options = {}) {
  if (recipe === null || recipe === undefined) return ''
  const lines = []
  const dump = (course, label) => {
    for (const id of recipe[course] ?? []) {
      const item = itemById(id)
      if (item === null) continue
      lines.push(`${label} · ${item.name}（${item.skillId}｜${item.parts.join('；')}）：${item.note}`)
    }
  }
  dump('starter', '① 前菜')
  dump('main', '② 正菜')
  dump('finish', '③ 收尾')
  if (lines.length === 0) return ''
  const combo = recipe.comboId === null ? null : comboById(recipe.comboId)
  const head = combo === null
    ? '本次配方（多技能搭配，按 ①→②→③ 顺序执行，顺序不可对调）：'
    : combo.measured === null || combo.measured === undefined
      ? `本次配方「${combo.name}」（${combo.useWhen}），按 ①→②→③ 执行：`
      : `本次配方「${combo.name}」（${combo.useWhen}；实测 Δfused P222 ${combo.measured.P222} / P108 ${combo.measured.P108} / P247 ${combo.measured.P247}），按 ①→②→③ 执行：`
  const science = options.autoScience === true
    || (recipe.main ?? []).includes('science-ledger')
  return [head, ...lines.map((line) => `- ${line}`), ...(science ? ['', SCIENCE_READING] : [])].join('\n')
}

/**
 * 从引擎检测结果里取段落画像，按实测规则挑配方。
 * @param {string} root 引擎根目录
 * @param {{tag?: string, paraId: string}} options
 * @returns {{recipe: object|null, reason: string, profile: object|null}}
 */
export function pickRecipe(root, { tag, paraId } = {}) {
  const read = (path) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      return null
    }
  }
  const parasPath = join(root, '01_input', 'paras.json')
  const paras = existsSync(parasPath) ? read(parasPath) : null
  const tags = [tag, 'v7', 'v6', 'v5', 'v4', 'v3', 'v2', 'v1', 'v0'].filter((value) => typeof value === 'string' && value.length > 0)
  let row = null
  let rowTag = null
  for (const value of tags) {
    const report = existsSync(join(root, '03_report', `report_${value}.json`))
      ? read(join(root, '03_report', `report_${value}.json`))
      : null
    row = report?.rows?.find((item) => item.para_id === paraId) ?? null
    if (row !== null) {
      rowTag = value
      break
    }
  }
  // 画像用那版 stage 的文本，不是 v0 原文：受保护覆盖率必须跟着作者正在改的版本走。
  const stagePath = rowTag === null || rowTag === 'v0'
    ? parasPath
    : join(root, '01_input', `stage_${rowTag}.json`)
  const stageDoc = existsSync(stagePath) ? read(stagePath) : paras
  const para = stageDoc?.paras?.find((item) => item.para_id === paraId) ?? null
  if (para === null || row === null) {
    return { recipe: normalizeRecipe(RECOMMENDED[0]), reason: '没有检测数据，默认用最稳的通用主力配方', profile: null, autoScience: false }
  }
  // 统计“数值 token”而不是数字字符：一串 0.25/0.45 在不同段落里不能按位数比。
  const numberTokens = ((para.text ?? '').match(/\d+(?:\.\d+)?/g) ?? []).length
  const digits = numberTokens
  const chars = (para.text ?? '').length
  const trigger = scienceTrigger({ text: para.text, protected_spans: para.protected_spans })
  const profile = {
    fused: row.fused, d1: row.d1, d2b: row.d2b, d3: row.d3,
    digits, numbers: numberTokens, chars, protected: trigger.spans,
    protectedRatio: Number(trigger.ratio.toFixed(3)), protectedCovered: trigger.covered,
  }
  // 数据主导的段落：受保护字段过半，或数值撑起主干。普通配方会拆散数字串与引文，
  // 直接触发科研写作的解读方式，先把数据讲成口径与读法。
  if (trigger.forced) {
    return {
      recipe: normalizeRecipe(comboById('combo-S1')),
      reason: `${trigger.why}。改走科研写作解读：逐项说清它是什么量、在什么条件下成立、这组取值意味着什么，数字与引文一个字都不动。`,
      profile,
      autoScience: true,
    }
  }
  // 数值密集看“每 100 字有多少个数”，而不是受保护片段条数（引号、术语也算 protected）。
  const per100 = chars === 0 ? 0 : (digits * 100) / chars
  const numericDense = digits >= 8 || (digits >= 5 && per100 >= 6) || profile.protected >= 10
  if (numericDense) {
    const hot = profile.fused !== null && profile.fused !== undefined && profile.fused >= 0.45
    return {
      recipe: hot
        ? { comboId: null, starter: [], main: ['cnki-density'], finish: ['humanizer-closer'] }
        : normalizeRecipe(comboById('combo-K3')),
      reason: hot
        ? `数值密集段（数值 ${digits} 个、受保护片段 ${profile.protected} 个，fused=${Number(profile.fused).toFixed(2)}）：整配方实测都会让它反升，只做一次“数值逐项判定 + 一句口径”，做完停手。`
        : `数值密集段（数值 ${digits} 个、受保护片段 ${profile.protected} 个，fused=${Number(profile.fused).toFixed(2)}）：已不在高位，改用 K3 做小幅清理，不要动数字串。`,
      profile,
    }
  }
  if (chars < 60) {
    return { recipe: normalizeRecipe(comboById('combo-R3')), reason: `短段（${chars} 字）：用 R3 只补一句 + 去单句收尾，实测 −0.198`, profile }
  }
  if (profile.d1 >= 0.50) {
    return { recipe: normalizeRecipe(comboById('combo-R3')), reason: `规则通道主导（d1=${profile.d1.toFixed(2)}）：R3 实测 −0.166 / −0.198`, profile }
  }
  if (profile.d3 >= 0.60 && chars >= 150) {
    return { recipe: normalizeRecipe(comboById('combo-R1')), reason: `似然通道主导（d3=${profile.d3.toFixed(2)}，${chars} 字）：R1 实测 −0.283`, profile }
  }
  if (profile.fused !== null && profile.fused !== undefined && profile.fused < 0.25) {
    return { recipe: normalizeRecipe(comboById('combo-K3')), reason: `已属低分区间（fused=${Number(profile.fused).toFixed(2)}）：用 K3，三处实测全负、波动最小`, profile }
  }
  return { recipe: normalizeRecipe(comboById('combo-K2')), reason: `中低分论述段（d1=${profile.d1.toFixed(2)}，d3=${profile.d3.toFixed(2)}）：K2 实测 −0.024~−0.066`, profile }
}