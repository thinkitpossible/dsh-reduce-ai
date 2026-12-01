#!/usr/bin/env node
/**
 * 首次安装脚本：`npm run setup`
 *
 * 一条命令把「插件能跑起来」需要的三件事做完，全部走国内镜像：
 *   1. 找到 64 位 Python（32 位装不了 torch）
 *   2. pip 安装 engine/requirements.txt（清华 PyPI 源）
 *   3. 下载 D2a / D2b / D3 权重（hf-mirror.com，失败回退 modelscope）
 *   4. `sop.py env` 自检
 *
 * 参数：
 *   --skip-deps     只下模型，不装 Python 依赖
 *   --skip-models   只装依赖，不下模型
 *   --only d2a,d2b  只下指定模型
 *   --check         只体检，不安装
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveInterpreter, is64Bit } from '../lib/python.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const ENGINE = join(PKG, 'engine')
const flags = new Set(process.argv.slice(2))
const onlyIndex = process.argv.indexOf('--only')
const only = onlyIndex !== -1 ? (process.argv[onlyIndex + 1] ?? '') : ''
const PIP_MIRROR = process.env.PIP_INDEX ?? 'https://pypi.tuna.tsinghua.edu.cn/simple'

function run(label, command, argv, cwd) {
  console.log(`\n== ${label} ==`)
  console.log(`$ ${command} ${argv.join(' ')}`)
  const result = spawnSync(command, argv, {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      PIP_DISABLE_PIP_VERSION_CHECK: '1',
      PIP_EXTRA_INDEX_URL: '',
    },
  })
  if (result.error !== undefined && result.error !== null) {
    console.error(`启动失败：${result.error.message}`)
    return false
  }
  return result.status === 0
}

function main() {
  if (!existsSync(join(ENGINE, 'sop.py'))) {
    console.error(`找不到引擎：${ENGINE}/sop.py（仓库里的 engine/ 被删了？）`)
    process.exit(2)
  }

  const python = resolveInterpreter(process.env.SOP_PYTHON ?? 'python')
  const bits = is64Bit(python)
  console.log(`解释器：${python}（${bits === true ? '64 位' : bits === false ? '32 位，装不了 torch' : '无法启动'}）`)
  if (bits !== true) {
    console.error('需要一个 64 位 Python 3.10–3.12；装好后可用 SOP_PYTHON=/path/to/python 再跑本脚本。')
    process.exit(2)
  }

  if (flags.has('--check')) {
    run('环境自检', python, [join(ENGINE, 'sop.py'), 'env'], ENGINE)
    run('模型体检', python, [join(ENGINE, 'tools', 'bootstrap_models.py'), '--check'], ENGINE)
    return
  }

  if (!flags.has('--skip-deps')) {
    run(`安装 Python 依赖（${PIP_MIRROR}）`, python, ['-m', 'pip', '--isolated', 'install', '-r', join(ENGINE, 'requirements.txt'), '-i', PIP_MIRROR], ENGINE)
  }

  if (!flags.has('--skip-models')) {
    const argv = [join(ENGINE, 'tools', 'bootstrap_models.py')]
    if (only.length > 0) argv.push('--only', only)
    run('下载模型（国内镜像）', python, argv, ENGINE)
  }

  run('引擎环境自检', python, [join(ENGINE, 'sop.py'), 'env'], ENGINE)
  console.log('\n下一步：重启 dsh，侧边栏出现「论文闭环」；进「⚙ 设置」确认引擎根目录与解释器。')
}

main()