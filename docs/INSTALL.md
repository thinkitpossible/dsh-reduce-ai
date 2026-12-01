# 首次安装与排错

目标：`git clone` 之后，一台**没有模型、可能没有 64 位 Python**的机器，能在几分钟内跑到「能检测」。

仓库里有：插件（`client.js` / `lib/`）、检测引擎代码（`engine/`）、首装脚本（`scripts/setup.mjs`）。
仓库里没有：模型权重（约 2.2 GB）、论文正文、运行产物。后两者由首装与运行时生成。

---

## 一、最短路径

```bash
git clone https://github.com/thinkitpossible/dsh-reduce-ai.git
cd dsh-reduce-ai
npm run setup
```

`npm run setup` 依次做四件事，全部走国内源：

1. 找 64 位 Python（`SOP_PYTHON` → 设置值 → `D:\anaconda` → `C:\Python3xx` → PATH）
2. `pip install -r engine/requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple`
3. `python engine/tools/bootstrap_models.py`（`hf-mirror.com` → `huggingface.co` → `modelscope`）
4. `python engine/sop.py env` 自检

分步：

```bash
npm run setup:deps      # 只装依赖
npm run setup:models    # 只下模型
npm run setup:check     # 只体检
```

只装一个模型先试：

```bash
node scripts/setup.mjs --only d3
```

---

## 二、模型

| 通道 | 仓库 | 落地目录 | 约 |
|---|---|---|---|
| D2a | `Hello-SimpleAI/chatgpt-detector-roberta-chinese` | `engine/models/raw/d2a_roberta_fp16` | 0.8 GB |
| D2b | `AnxForever/chinese-ai-detector-bert` | `engine/models/raw/d2b_bert_fp16` | 0.8 GB |
| D3 | `Qwen/Qwen3-0.6B-Base` | `engine/models/raw/d3_qwen3_0.6b` | 1.2 GB |

- 默认镜像 `https://hf-mirror.com`，可用 `--endpoint` 或环境变量 `HF_ENDPOINT` 覆盖。
- 镜像失败会自动回退官方站与 `modelscope`；D2a/D2b 下完后会跑 `tools/convert_fp16.py` 生成 fp16 副本（磁盘减半，引擎配置指向 fp16）。
- 权重目录在 `engine/.gitignore` 里，**不会进仓库**；换机器要重新下。
- 体检：`python engine/tools/bootstrap_models.py --check`，输出 `"ok": true` 即齐。
- 手动放置：把 HF 仓库文件直接拷进上表目录，只要目录里有 `*.safetensors` 或 `*.bin` 就算就绪。

### 标定语料

`engine/calib/` 里的 `human.txt` / `ai.txt` / `mixed.txt` 来自作者自己的文档，属于用户数据，**不随仓库分发**。阈值数值已固化在 `engine/00_config/calibration.json`：

- 语料缺失时 `sop.py run` 会跳过 `calibrate` 步骤，直接沿用现有阈值；
- 想重新标定，就自备三份语料放回 `calib/`，再 `python engine/sop.py calibrate`。

---

## 三、Python 与依赖

- 必须 **64 位** Python 3.10–3.12（32 位没有 torch wheel，引擎里有 `assert calcsize("P") == 8`）。
- `engine/requirements.txt` 关键项：torch、transformers、tokenizers、safetensors、numpy、scikit-learn、python-docx、PyYAML、huggingface_hub。
- 有 CUDA 会跑 GPU；没有 CUDA 也能跑，只是慢（引擎 `device()` 自动回落 cpu）。注意 `sop.py env` 会把「CUDA 未就绪」记为错误，CPU 机器需要忽略这一条，或在插件里用 GPU 机器跑检测。

常见错误：

| 现象 | 原因 | 处理 |
|---|---|---|
| `必须用 64 位 Python` | PATH 上是 32 位 python | 设 `SOP_PYTHON` 指向 64 位，或在「设置」页填绝对路径；插件默认会自动探测并换成 64 位 |
| `解释器不可用：python` | 旧版本用 `existsSync('python')` 判断裸命令 | 已修：裸命令改为真实启动探测 |
| `A module that was compiled using NumPy 1.x … NumPy 2.x` | conda 里的 bottleneck/numexpr 是 numpy1 编译的，pandas 一 import 就崩，连带 sklearn 崩 | `pip install -U bottleneck numexpr -i https://pypi.tuna.tsinghua.edu.cn/simple`；`requirements.txt` 已钉 `bottleneck>=1.4`、`numexpr>=2.10` |
| `sklearn: …` 自检失败 | 同上，或 sklearn 太旧 | `pip install -U scikit-learn -i <清华源>` |
| `huggingface_hub 未安装` | 依赖没装 | `npm run setup:deps` |
| 下载卡住 / SSL EOF | pip 配了不可达的 extra index（如 `pypi.ngc.nvidia.com`） | 脚本用 `--isolated` 并清空 `PIP_EXTRA_INDEX_URL`；手动装时加 `--isolated` |

---

## 四、首页自检卡

重启 dsh 后，插件首页第一张卡是「环境完整性 · 首装引导」，六项：

- 引擎入口 `sop.py`
- 64 位 Python
- Python 依赖（真实 import 一遍，能抓到「装坏」而不只是「没装」）
- 检测模型 d2a / d2b / d3
- 引擎配置 `sop.yaml` / `terms.txt`
- 改写技能 `SKILL.md` 数量

缺模型时点 **下载缺失模型（国内镜像）**；缺依赖点 **安装 Python 依赖**。进度直接刷在卡片里，不用去终端看。

对应接口：

- `GET  /sop-aigc/api/env/integrity` — 体检报告（含 `hints`、逐模型 `ready/mb`）
- `GET  /sop-aigc/api/env/bootstrap` — 首装任务状态与日志尾部
- `POST /sop-aigc/api/env/bootstrap` — `{ models: true }` / `{ deps: true }` / `{ only: "d3" }` / `{ endpoint, pipMirror }`

---

## 五、挂载到 dsh

profile 的 `cordis.patch.yml`：

```yaml
- insert:
    - id: sop-aigc
      name: dsh-sop-aigc
      config:
        root: engine          # 仓库内置引擎；外部引擎写绝对路径
        python: ""            # 留空 = 自动探测 64 位解释器
        apiPrefix: /sop-aigc/api
```

或把整个仓库目录拷/软链到 `profiles/<name>/node_modules/dsh-sop-aigc`。改完重启 dsh。

运行时状态写在包旁 `.runtime/settings.json`（已被 `.gitignore` 排除）；删掉它即回到默认（内置 `engine/` + 自动解释器）。

---

## 六、验证清单（发布前）

```bash
# 1. 引擎语法与依赖
python -m compileall -q engine

# 2. 引擎自检（64 位、torch、CUDA）
cd engine && python sop.py env

# 3. 模型齐备
python tools/bootstrap_models.py --check

# 4. 端到端：样例文章 → 检测
python tools/make_input_docx.py --src <样例.md> --out 01_input/source.docx --title "自检"
python sop.py init
python sop.py detect --rebuild
```

第 4 步会在 `engine/03_report/` 生成 `report_v0.json` 与一路 `d1/d2a/d2b/d3` 分数文件；这些目录都在 `.gitignore` 里，发布前清空即可。

---

## 七、仓库体积与 GitHub

- GitHub 单文件上限 100 MB：模型权重、`证据包.zip` 这类大文件都不入库。
- 仓库里可发布的部分约 2 MB（插件 + 引擎代码 + 技能 + 截图）。
- 如果 `github.com` 在当前网络不可达（DNS 解析失败），用 Gitee 镜像推送：
  `git push gitee main`，GitHub 侧在网络可达处再 `git push origin main`。