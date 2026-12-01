# 论文 AI 痕迹闭环 · DSH 插件

把「AI 痕迹检测 → 定向处方 → 逐段改写 → 保真复核 → 复检门禁」这条 SOP 装进 DeepSeek Harness 的侧边栏。侧边栏图标进入主面板，五个页面；门禁不再是单独一页，判据并进复核页。

插件内置了检测引擎的代码（`engine/`），但不含论文内容，也不含模型权重：它负责三件事——把引擎当子进程驱动、把产物读成页面、把需要模型的那几步交给 Harness 当前的模型。模型权重在首装时从国内镜像拉到本地。

> 下面所有截图都来自真实运行，但**论文正文、个人文件名与模型路由列表已隐去**。

![上传页](docs/screenshots/01-intake.png)

---

## 它解决什么问题

写完一篇中文论文，最怕两件事：查重过了，AI 率没过；或者为了降 AI 率把论文改得不像自己写的。

这个插件把降 AI 率做成一条可核查的流水线，而不是「整篇丢给模型重写一遍」：

- **先说清楚哪一段有问题**。三路四信号检测给出每段的融合分，标出痕迹最重的句子，而不是给一个整篇分数了事。
- **再给这一段开处方**。规则引擎先定动作骨架（拆排比 / 挪术语句法位 / 补信息密度 / 拆长句），模型只负责把动作收敛到这一段上，并标出不可改动的保护片段。
- **改写时必须守铁律**。数字、百分比、引用标记 `[n]`、专业术语、拉丁缩写一字不动——这是硬校验，不是提示词里的请求。
- **改完立刻复核**。12 项机检 + 模型三态判断（已核验 / 未通过 / 待作者补依据），过不了就不算改完。
- **最后一轮门禁**。AI 率、格式与结构、判别器一致性一起算，不达标就给出下一轮该改哪几段。

---

## 五个页面

### 00 上传 · 封存输入

拖入 `.docx` / `.md` / `.txt`，封存成引擎的唯一输入 `01_input/source.docx`。可以一键跑全链，也可以只跑检测先看分数。

![上传与运行状态](docs/screenshots/01-intake.png)

右侧实时显示流水线走到哪一步（Step 0 预处理 → Step 5 门禁），哪一步没跑、哪一步失败都直接写出来，不用猜。

### 01 报告 · 先看指标，不急着改

正文口径与引擎全篇口径分开列，避免拿两种统计方式横向比较。

![检测报告](docs/screenshots/01b-report.png)

- **正文平均 AI 率 / 正文最高 / 超阈值段数**：门禁的主线指标。
- **双判别器高分歧**：D2a 与 D2b 差得太多说明这一段判定不稳，改之前先知道。
- **段落分布**：人类 / 灰区 / AI 三段各多少段，一眼看出工作量。
- **版本表**：每一轮的综合分与修改率，看得出改到现在是进步还是原地打转。

### 02 检测与修改 · 逐段来，人决定

左边是纸面，正文段可直接编辑；右边是控制台：选技能、选方式、出候选、人决定。

![逐段改写控制台](docs/screenshots/16-console-candidate.png)

- **技能**（改什么）：常规降痕 / 只调节奏 / 只改结构 / 只做删减 / 知网红区改写 / 去机器味 / 论文写作规范 / 审稿人视角 …
- **方式**（改多大）：整段重写 / 只改高风险句 / 只调节奏 / 只改结构 / 只删不改。
- **候选卡**：并排给出「修改前 / 修改后」，逐句差异用删除线与绿底标出，同时带相似度、字数变化、保真校验结论。过不了保真的候选不会让你采纳。
- **多段模式**：勾选多段后按融合分降序排队，一段一段出候选，仍然逐段决定。

### 03 复核与门禁 · 不达标就不算改完

![保真复核](docs/screenshots/05-review.png)

- **机检 12 项**：`protected` / `numbers` / `p_values` / `citations` / `terms` / `style` / `residual` / `unsupported_claims` / `structure` / `change_ratio` / `three_states_complete` / `no_unresolved`，逐项 OK / FAIL。
- **三态分布**：已核验 / 未通过 / 待作者补依据。第三态很关键——有些段落要真正降痕必须补内容依据，插件不会替你编。
- **模型复核**：机检之外，模型给一段可读理由，说清这一段为什么过或不过。
- **两个一键按钮**：`重新检测` 重跑该轮 stage → review → gate；`一键 AI 修复机检` 挑出未过段逐段改写，只采纳 `VERIFIED` 的候选。

### 04 门禁 · 硬规则说了算

![门禁判据](docs/screenshots/06-gate.png)

阈值比较是硬规则，没有商量余地。判据逐项列出、失败项单独标红，下面直接给「下一轮范围」——告诉你该回去改哪几段，而不是只告诉你没过。

### 05 交付 · 终稿与证据包

![交付与历史](docs/screenshots/20-deliver-history.png)

`08_final` 终稿、`09_acceptance` 验收包、各阶段产物都能单独下载。「空间与历史记录」可以按范围清理：运行归档、引擎日志、上传缓存、中间轮次产物，清理前会先把终稿与验收包搬回 live 目录。

---

## 安装

三分钟，全部国内源：

```bash
git clone https://github.com/thinkitpossible/dsh-reduce-ai.git
cd dsh-reduce-ai
npm run setup        # 找 64 位 Python → 装依赖（清华源）→ 下模型（hf-mirror）→ 自检
```

`npm run setup` 只准备本机环境，不改 dsh 配置；也可分步：

| 命令 | 做什么 |
|---|---|
| `npm run setup:deps` | 只装 `engine/requirements.txt`（清华 PyPI 源） |
| `npm run setup:models` | 只下模型（hf-mirror.com，失败回退 modelscope） |
| `npm run setup:check` | 只体检：`sop.py env` + 模型清单 |

### 依赖

| 依赖 | 说明 |
|---|---|
| DeepSeek Harness | 宿主。插件挂一条 `/sop-aigc/api` 前缀路由，只接受同源请求 |
| 本地 SOP 引擎 | **已内置在 `engine/`**（`sop.py` + `00_config` … `09_acceptance` 产物树），clone 即用 |
| Python 64 位 | 引擎入口。默认自动探测 64 位解释器（32 位装不了 torch），可在「设置」页改成绝对路径 |
| 模型 | 约 2.2 GB：D2a HC3 / D2b 论文域 / D3 Qwen3-0.6B。首装由 `npm run setup` 或首页按钮从国内镜像下载 |
| 改写模型 | 用 Harness 已配置的路由；改写、处方、复核、对话都走同一个选择 |

### 挂载

把仓库目录加进 dsh profile 的 `cordis.patch.yml` insert 列表（`root` 默认就是内置的 `engine`，clone 后不用改）：

```yaml
- insert:
    - id: sop-aigc
      name: dsh-sop-aigc
      config:
        root: engine
        python: ""            # 留空 = 自动探测 64 位解释器
        apiPrefix: /sop-aigc/api
```

或者直接拷进 profile 的 `node_modules`：

```bash
cp -r dsh-reduce-ai "$HOME/.dsh/profiles/main/node_modules/dsh-sop-aigc"
```

装完重启 dsh，侧边栏出现「论文闭环」。

### 首装自检（首页第一张卡）

重启后进插件首页，第一张卡就是 **「环境完整性 · 首装引导」**，逐项体检：

| 项 | 判定 |
|---|---|
| 引擎入口 `sop.py` | 存在 / 缺失 |
| 64 位 Python | 自动探测；`python` 是 32 位时会被换成可用的 64 位路径 |
| Python 依赖 | 9 个模块真实 import 一遍（`find_spec` 会漏掉 numpy ABI 这类装坏的情况） |
| 检测模型 d2a / d2b / d3 | 权重文件存在与体积（约 2.2 GB） |
| 引擎配置 | `00_config/sop.yaml`、`terms.txt` |
| 改写技能 | `skills/**/SKILL.md` 数量 |

缺什么就点对应按钮：

- **下载缺失模型（国内镜像）** → `hf-mirror.com`，失败回退 `huggingface.co` 与 `modelscope`，进度实时刷在卡片里；
- **安装 Python 依赖** → 清华 PyPI 源装 `engine/requirements.txt`。

缺模型时页面不假装能跑：检测会明确报缺哪几路，而不是给一个空分数。

---

---

## 哪些步骤用模型

| 步骤 | 用模型 | 做什么 |
|---|---|---|
| Step 0 预处理 / 标定 | 否 | DOCX 解析、保护片段、对照集训练阈值 |
| Step 1 三路四信号检测 | 否 | D1 结构规则、D2a HC3、D2b 论文域、D3 Qwen3 似然；只推理不生成 |
| Step 2 定向处方 | 是 | 规则引擎给动作骨架，模型收敛动作、补 `protected_spans`、标强弱 |
| Step 3 逐段改写 | 是（核心） | 控制台逐段驱动：选技能 + 方式 → 出候选 → 人决定 → 写 `05_draft/draft_vN.json` |
| Step 4 保真复核 | 是 | 机检 12 项不动，模型补三态判断与可读理由 |
| Step 5 门禁 | 否 | 阈值比较是硬规则；失败后的定向处方回到 Step 2 的模型环节 |
| 报告解读 | 可选 | 把指标翻译成一段判断和下一步，不改任何产物 |

检测与门禁**不调用模型**，所以同一份文本的分数是稳定的、可复现的；只有「怎么说」交给模型。

---

## 四条铁律

改写时这几条是硬校验，违反即判 `UNVERIFIED`，不会因为提示词写得漂亮就放过：

1. 不新增事实、数据、结论、案例或文献。
2. 不删除、不改动引用标记（`[4]`、`[12]`、`[4,12]`）、数字、百分比。
3. 不替换专业术语与缩略语。
4. 段落长度落在 0.62–1.55 倍区间内，且字符二元组相似度低于阈值（防「只换了词」）。

---

## 配方系统

单个技能只覆盖一种痕迹，实测**单用会反升**；组合才有稳定降幅，而且**顺序不可对调**（先结构、后替换）。

| 配方 | 工序 | 实测 Δfused | 适用 |
|---|---|---|---|
| **通用主力 R3** | 去机器味扫街 → 知网连词 → 复查 | 均值 **−0.107** | d1≥0.5、三连排比、单句收尾；短段首选 |
| **长论述冲刺 R1** | 拆排比 → 句法节奏 + 密度 → 复查 | **−0.283** | d3≥0.6、>150 字、数字不密集 |
| **科研契约直达 K2** | 段落契约 → 密度 → 替换 | 视段落而定 | 一段两论点、段尾无推进；短段/数值段禁用 |
| **排比清理 K3** | 拆排比 → 挪术语位 → 复查 | **−0.037** | 保守送审，波动最小 |
| **数值护栏 S1**（自动触发） | 段落契约 → 证据账本 + 密度 → 复查 | 按工序执行 | 受保护字段覆盖 ≥50%，或数值 token ≥8 |

数据主导段会**自动**切到 S1：数字撑起主干的段落，先解读数据再谈修辞，否则改完反而更假。详见 [docs/recipes.md](docs/recipes.md)。

---

## 安全边界

- 只注册一条前缀路由 `/sop-aigc/api`（可配置），仅接受同源请求（`Origin` 与 `Sec-Fetch-Site` 双校验）。
- 不写会话事件、不注入提示词、不注册 agent 工具。
- 引擎命令走白名单：`detect` `calibrate` `plan` `stage` `review` `changelog` `gate` `verify`；产物路径限制在引擎根目录内。
- 运行时状态（引擎路径、解释器、模型选择）写在包旁 `.runtime/settings.json`，已被 `.gitignore` 排除。

---

## 仓库里有什么

```
.
├── index.js            # 宿主侧入口
├── client.js           # 前端（五个页面 + 首页环境完整性卡）
├── cordis.patch.yml    # loader 行
├── package.json        # setup 脚本：npm run setup
├── scripts/
│   └── setup.mjs       # 首装：找 64 位 Python → 装依赖 → 下模型 → 自检
├── engine/             # 内置 SOP 引擎（clone 即用）
│   ├── sop.py          # 状态机：detect / plan / stage / review / gate
│   ├── webapp.py       # 独立状态台（可选）
│   ├── 02_engine/      # D1 / D2a / D2b / D3 / 融合 / 处方 / 润色 / 复核 / 门禁
│   ├── tools/          # detect_one.py、bootstrap_models.py、convert_fp16.py …
│   ├── skills/         # 改写技能（SKILL.md + references）
│   ├── 00_config/      # sop.yaml · routing.yaml · terms.txt · calibration.json
│   ├── models/         # 模型权重（.gitignore；首装下载）
│   └── 01_input … 09_acceptance   # 空目录，跑起来才写产物
├── lib/
│   ├── api.js          # /sop-aigc/api 全部路由（含 /env/integrity、/env/bootstrap）
│   ├── engine.js       # 引擎子进程与产物读取
│   ├── python.js       # 解释器桥：64 位探测、依赖体检、子进程
│   ├── rewrite.js      # 改写链路与三道闸门
│   ├── recipes.js      # 配方与自动触发规则
│   ├── repair.js       # 一键修复机检
│   ├── purge.js        # 空间与历史清理
│   ├── skills.js       # 技能扫描与摘录装载
│   ├── context.js      # 上下文预算
│   ├── coach.js        # 对话层
│   ├── ai.js           # 模型调用与保真判断
│   ├── textpack.js     # 文本打包与预算裁切
│   ├── draftops.js     # draft 读写
│   ├── config.js       # 配置解析
│   ├── intake.py       # 上传封存
│   └── layout.py       # DOCX 文档顺序导出
├── docs/
│   ├── DETAIL.md       # 实现细节、接口清单、实测记录
│   ├── INSTALL.md      # 首装与排错
│   ├── recipes.md      # 配方系统与实测降幅
│   └── screenshots/    # README 截图（正文已隐去）
└── locale/             # 中英文案
```

## 文档

- [docs/DETAIL.md](docs/DETAIL.md) — 实现细节、接口清单、实测记录
- [docs/recipes.md](docs/recipes.md) — 配方系统与实测降幅

## 许可

MIT，见 [LICENSE](LICENSE)。
