# SOP v3.1 · 论文检测、定向润色与复核闭环

把「AI 痕迹检测 → 定向处方 → 逐段改写 → 保真复核 → 复检门禁」做成一条可核查的本地流水线。
引擎本身是纯 Python（`sop.py` + `02_engine/`），没有服务端依赖，所有数据留在本机。

> 这个目录是 `dsh-reduce-ai` 仓库内置的引擎副本（`engine/`）。DSP 插件 `dsh-sop-aigc`
> 默认就指向它，所以 `git clone` 之后不需要再单独找引擎。

## 首次安装（三件事）

```bash
# 1) 依赖：64 位 Python 3.10–3.12，然后（国内建议加清华源）
python -m pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple

# 2) 模型：约 2.2 GB，从国内镜像下载（hf-mirror.com，失败回退 modelscope）
python tools/bootstrap_models.py

# 3) 自检：解释器 64 位、依赖齐全、三路模型就位
python sop.py env
```

模型也可以只装一个先试：

```bash
python tools/bootstrap_models.py --only d3      # 只装 Qwen3-0.6B-Base
python tools/bootstrap_models.py --check        # 只体检，不下载
```

模型落地位置：

| 通道 | 目录 | 来源 |
|---|---|---|
| D2a | `models/raw/d2a_roberta_fp16` | Hello-SimpleAI/chatgpt-detector-roberta-chinese |
| D2b | `models/raw/d2b_bert_fp16` | AnxForever/chinese-ai-detector-bert |
| D3 | `models/raw/d3_qwen3_0.6b` | Qwen/Qwen3-0.6B-Base |

> 权重不进仓库（单文件超 GitHub 100 MB 上限），所以每个新机器都要跑一次第 2 步。
> 装好后 `python tools/bootstrap_models.py --check` 应输出 `"ok": true`。

## 快速开始

全部命令使用当前 64 位 Python（也可用环境变量 `SOP_PYTHON` 指定解释器）：

```powershell
cd engine

# 环境检查
python sop.py env

# 自动模式：标定 → 检测 → 处方 → 规则润色 → 全文复核 → 门禁（最多三轮）
python sop.py run --mode auto --fresh

# 打开状态台
python webapp.py --open
```

状态台默认地址：**http://127.0.0.1:8765**。也可运行 `python sop.py dashboard --open`。

状态台提供六步进度、当前轮次、实时日志、各轮指标、运行/停止、报告查看以及 final DOCX、证据包和验收报告下载。服务仅默认绑定本机回环地址。

### 网页上传文章

状态台顶部有「00 / INTAKE 输入封存」区：可直接拖入或选择 `.docx` / `.md` / `.txt`（≤ 8 MB），点击「封存输入」，再点「启动实验」，六步流程就会以这篇新文章为唯一输入完整跑一遍，过程实时可见。

- `.docx` 原样进入流程；`.md` / `.txt` 先由 `tools/make_input_docx.py` 转成版式正常的 Word，因为 Step 0 只解析 DOCX，`08_final/final.docx` 也以 `01_input/source.docx` 为骨架。
- 封存即替换 `01_input/source.docx`，原文件留档到 `01_input/uploads/`，元信息写入 `00_config/upload.json`（文件名、sha256、字数、段数、封存时间）。
- 一次只挂一份输入：运行中的实验不允许换文章（接口返回 409）。换文章后旧的 `03_report`～`09_acceptance` 会在 `--fresh` 启动时归档到 `runs/`。
- 纯文本转换只做格式转换，不改写内容；标题层级按 `#`/`##`、`一、`、`（一）`、`第X章` 等原有记号保留。

命令行等价操作：

```powershell
python tools\make_input_docx.py --src 文章.md --out 01_input\source.docx --title "文章标题"
python sop.py run --mode auto --fresh
```

## 两种润色模式

### auto

只执行确定性、可保真的局部规则改写。受保护片段先占位、后恢复；不能安全自动完成的动作写入 `unresolved`，需要作者判断的内容标为 `AUTHOR_INPUT_NEEDED` 或 `UNVERIFIED`。系统不会为凑修改率进行无意义重写。

### manual

```powershell
python sop.py run --mode manual --fresh
```

等待时按 `00_config/state.json` 的 `waiting_for` 找到本轮 plan 和应生成的 `05_draft/draft_vN.json`。draft 是**相对上一轮的本轮增量**，格式：

```json
{
  "round": 1,
  "editor": "external-session",
  "paras": {"P025": "仅写本轮实际修改的段落全文"},
  "states": {
    "P025": {
      "state": "VERIFIED",
      "reason": "仅结构调整，事实、引用与术语保持",
      "evidence_ids": ["source:P025"]
    }
  }
}
```

生成后续跑：`python sop.py run --mode manual --resume`。

## 运行结果

| 状态 | 含义 | 退出/交付 |
|---|---|---|
| `running` | 正在执行 | 查看当前步骤、轮次与日志 |
| `waiting` | 等待人工 draft | CLI 返回 2；补稿后 `--resume` |
| `completed` | 某轮完整门禁 PASS | 冻结 final、SOP_RUN 与证据包 |
| `unconverged` | 三轮后仍有未达标项 | 输出合格最优版、未收敛报告与证据包 |
| `failed` | 环境或程序异常 | 保留错误与日志，修复后可重新运行 |

**流程完成不等于门禁通过。** 判别器分歧、正文修改率、全文语体、事实/结构守恒等任一硬指标未过，都不会以降级名义写成 PASS。

## 单步命令

```powershell
python sop.py calibrate
python sop.py detect --rebuild
python sop.py plan --round 0 --base-tag v0
python sop.py polish --round 1 --base-tag v0
python sop.py stage --tag v1
python sop.py review --round 1
python sop.py changelog --round 1
python sop.py gate --round 1 --tag v1
python sop.py status --json
```

正确顺序是 `stage → review → changelog → gate`。`run` 会自动处理后续轮次、回归段恢复和最终分支。

## 增量与血缘

- 第 N 轮稿件 = 前一轮 stage + 本轮真实 delta。
- `regressed_paras` 先恢复 v0，再应用本轮 delta。
- D2a/D2b/D3 只重算真实 delta 和明确允许的相邻段；D1 可低成本全量重算。
- diff 比较紧邻前版，不再把 `diff_v1_v2` 写成 v0/v2。
- run_id 和 SOP_RUN 由输入、配置、标定、阶段文本及轮次哈希形成。
- 证据包包含源输入、各轮报告/处方/draft/diff/台账/review/gate、final、代码与配置、模型元数据以及验收产物；模型权重以哈希溯源，不重复打包。

## 测试与验收

```powershell
# 单元与对抗测试
python -m unittest discover -s tests -p "test_*.py" -v

# 14 项独立验收：真实产物 + 上述对抗测试 + 全链哈希
python sop.py verify
```

覆盖范围包括：空 protected、高风险处方、重复引用/数字/术语、全文口语、机器复核失败禁止 PASS、真实增量 scope、regressed 回滚、第三轮未收敛、长/短段、滑窗去重、复杂 DOCX、API 路径穿越与前端状态。

## 目录

- `00_config/`：配置、标定结果、terms、共享运行状态。
- `01_input/`：源 DOCX、段落表、逐轮 stage、上传留档（`uploads/`）。
- `02_engine/`：预处理、D1/D2a/D2b/D3、融合、处方、润色、复核、门禁。
- `03_report/`～`09_acceptance/`：各阶段产物与验收。
- `calib/`：标定语料（来自作者自己的文档，**不随仓库分发**）。阈值数值已固化在
  `00_config/calibration.json`；语料缺失时 `run` 会跳过 `calibrate`，直接沿用现有阈值。
  要重新标定就自备 `human.txt` / `ai.txt` / `mixed.txt` 三份语料放进 `calib/`。
- `models/raw/`：本地模型权重（首次安装由 `tools/bootstrap_models.py` 下载）。
- `runs/`：fresh 运行前的历史产物归档。
- `webapp.py`、`web/`：本地状态台。
- `tests/`：单元与对抗测试。
- `docs/ADR-001-state-and-dashboard.md`：关键架构决策。

本地 AI 分数始终是代理指标，只用于同篇文档版本间比较，不代表任何外审平台结果。

## 许可

MIT，见仓库根目录 `LICENSE`。