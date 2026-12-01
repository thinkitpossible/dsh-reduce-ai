#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""首次安装模型引导：从国内镜像拉取 D2a / D2b / D3 权重。

为什么需要它
------------
引擎的三路检测里只有 D1 是纯规则，另外三路都是本地模型：

  D2a  Hello-SimpleAI/chatgpt-detector-roberta-chinese   （HC3 基线判别器）
  D2b  AnxForever/chinese-ai-detector-bert               （2026 论文域判别器）
  D3   Qwen/Qwen3-0.6B-Base                              （似然通道）

模型合计约 2.2 GB，仓库里不放权重（GitHub 单文件 100 MB 上限也放不下），
所以首次安装时由本脚本从**国内镜像**拉到 engine/models/raw/。

镜像顺序
--------
1. HF 镜像（默认 https://hf-mirror.com，可用 --endpoint / HF_ENDPOINT 覆盖）
2. 官方 huggingface.co（镜像不通时的兜底）
3. ModelScope（前两者都失败时，按国内 repo id 再试一次）

用法
----
  python tools/bootstrap_models.py                 # 全量，缺什么补什么
  python tools/bootstrap_models.py --only d3       # 只装 Qwen3
  python tools/bootstrap_models.py --endpoint https://hf-mirror.com
  python tools/bootstrap_models.py --check         # 只体检，不下载

输出
----
面向人看的进度行之外，每个阶段还会打印一行
  @@BOOTSTRAP@@ {"key": "...", "state": "...", ...}
插件首页「环境完整性」卡片按这行显示进度，不解析普通日志。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "models" / "raw"

# 每个模型：落地目录、HF repo、ModelScope repo（可选）、fp16 目录（可选）
TARGETS = [
    {
        "key": "d2a",
        "label": "D2a · HC3 中文 RoBERTa",
        "dir": RAW / "d2a_roberta",
        "fp16": RAW / "d2a_roberta_fp16",
        "repo": "Hello-SimpleAI/chatgpt-detector-roberta-chinese",
        "modelscope": "",
        "approx_gb": 0.8,
    },
    {
        "key": "d2b",
        "label": "D2b · 论文域 BERT",
        "dir": RAW / "d2b_bert",
        "fp16": RAW / "d2b_bert_fp16",
        "repo": "AnxForever/chinese-ai-detector-bert",
        "modelscope": "",
        "approx_gb": 0.8,
    },
    {
        "key": "d3",
        "label": "D3 · Qwen3-0.6B-Base",
        "dir": RAW / "d3_qwen3_0.6b",
        "fp16": None,
        "repo": "Qwen/Qwen3-0.6B-Base",
        "modelscope": "Qwen/Qwen3-0.6B-Base",
        "approx_gb": 1.2,
    },
]

MIRRORS = ["https://hf-mirror.com", "https://huggingface.co"]


def emit(key: str, state: str, **extra) -> None:
    """Print one machine-readable progress line (the plugin parses this)."""
    payload = {"key": key, "state": state, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}
    payload.update(extra)
    print("@@BOOTSTRAP@@ " + json.dumps(payload, ensure_ascii=False), flush=True)


def size_mb(path: Path) -> float:
    if not path.exists():
        return 0.0
    return round(sum(f.stat().st_size for f in path.rglob("*") if f.is_file()) / 1024 / 1024, 1)


def has_weights(path: Path) -> bool:
    if not path.exists():
        return False
    return any(path.glob("*.safetensors")) or any(path.glob("*.bin"))


def describe(target: dict) -> dict:
    """Integrity facts for one target, without touching the network."""
    fp16_ready = target["fp16"] is not None and has_weights(target["fp16"])
    return {
        "key": target["key"],
        "label": target["label"],
        "ready": has_weights(target["dir"]) or fp16_ready,
        "raw": has_weights(target["dir"]),
        "fp16": fp16_ready,
        "bytes_mb": size_mb(target["dir"]) + (size_mb(target["fp16"]) if target["fp16"] else 0.0),
        "dir": str(target["dir"]),
    }


def try_modelscope(repo: str, dst: Path) -> bool:
    """Fallback download through ModelScope's domestic endpoint."""
    if not repo:
        return False
    try:
        from modelscope.hub.snapshot_download import snapshot_download as ms_download
    except Exception as exc:  # noqa: BLE001 - optional dependency
        print(f"[modelscope] 未安装 modelscope，跳过：{exc}", flush=True)
        return False
    try:
        print(f"[modelscope] {repo} -> {dst}", flush=True)
        ms_download(repo, cache_dir=str(dst))
        return has_weights(dst)
    except Exception as exc:  # noqa: BLE001 - network/auth failures are expected
        print(f"[modelscope] 失败：{exc}", flush=True)
        return False


def _session():
    import requests
    session = requests.Session()
    session.headers.update({"User-Agent": "dsh-sop-aigc-bootstrap/1.1 (+https://github.com/thinkitpossible/dsh-reduce-ai)"})
    return session


def _get_json(session, url: str, tries: int = 4):
    """GET a JSON document with backoff; mirrors rate-limit with 429."""
    last = None
    for attempt in range(tries):
        try:
            response = session.get(url, timeout=(10, 60))
            if response.status_code == 429:
                wait = float(response.headers.get("Retry-After") or (2 * (attempt + 1)))
                print(f"[retry] 429 限流，等 {wait:.0f}s", flush=True)
                time.sleep(min(wait, 30))
                continue
            response.raise_for_status()
            return response.json()
        except Exception as exc:  # noqa: BLE001 - network flakiness is expected
            last = exc
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"列目录失败：{url}（{last}）")


def _download_file(session, url: str, dest: Path, expected: int | None, tries: int = 5) -> bool:
    """Stream one file to disk, resuming from whatever is already there."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    for attempt in range(tries):
        have = dest.stat().st_size if dest.exists() else 0
        if expected is not None and have == expected:
            return True
        headers = {"Range": f"bytes={have}-"} if have > 0 else {}
        try:
            with session.get(url, headers=headers, stream=True, timeout=(10, 180), allow_redirects=True) as response:
                if response.status_code == 429:
                    wait = float(response.headers.get("Retry-After") or (2 * (attempt + 1)))
                    print(f"[retry] 429 限流，等 {wait:.0f}s", flush=True)
                    time.sleep(min(wait, 60))
                    continue
                if response.status_code == 416 and expected is not None and have == expected:
                    return True
                if response.status_code not in (200, 206):
                    raise RuntimeError(f"HTTP {response.status_code}")
                mode = "ab" if response.status_code == 206 else "wb"
                with dest.open(mode) as handle:
                    for chunk in response.iter_content(chunk_size=1024 * 1024):
                        if chunk:
                            handle.write(chunk)
            size = dest.stat().st_size
            if expected is None or size == expected:
                return True
            print(f"[retry] {dest.name} 大小 {size}/{expected}，继续断点续传", flush=True)
        except Exception as exc:  # noqa: BLE001 - retry, then give up on this mirror
            print(f"[warn] {dest.name} 第 {attempt + 1} 次失败：{exc}", flush=True)
            time.sleep(2 * (attempt + 1))
    return dest.exists() and (expected is None or dest.stat().st_size == expected)


def direct_download(repo: str, dst: Path, endpoint: str) -> bool:
    """Download a HF repo through a mirror's tree API + plain GET.

    为什么要绕开 huggingface_hub：它在下载前先发 HEAD 读 ``X-Repo-Commit``/
    ``ETag`` 做校验，而 hf-mirror 对 HEAD 常常回 308 重定向到 huggingface.co
    （国内不可达），于是 snapshot_download 直接报“not on huggingface.co”。
    这里改成「树接口列文件 + GET 流式下载」，不依赖任何 HEAD。
    """
    from urllib.parse import quote

    session = _session()
    tree_url = f"{endpoint.rstrip('/')}/api/models/{repo}/tree/main?recursive=true"
    entries = _get_json(session, tree_url)
    files = [entry for entry in entries if entry.get("type") == "file"]
    if not files:
        raise RuntimeError(f"树接口没有文件：{repo}")
    total = sum(int(entry.get("size") or 0) for entry in files)
    print(f"[direct] {len(files)} 个文件 / {total / 1024 / 1024:.1f} MB", flush=True)

    done = 0
    for entry in files:
        path = str(entry.get("path") or "")
        if path in ("", ".gitattributes"):
            continue
        expected = int(entry["size"]) if entry.get("size") else None
        target = Path(dst) / path
        if target.exists() and expected is not None and target.stat().st_size == expected:
            done += expected
            continue
        url = f"{endpoint.rstrip('/')}/{repo}/resolve/main/{quote(path)}"
        if not _download_file(session, url, target, expected):
            raise RuntimeError(f"下载失败：{path}")
        done += expected or 0
        print(f"[direct] {path}  {done / 1024 / 1024:.1f}/{total / 1024 / 1024:.1f} MB", flush=True)

    return has_weights(Path(dst))


def download_one(target: dict, endpoint: str) -> bool:
    """Download one model in turn from each mirror. Returns True on success."""
    dst = Path(target["dir"])
    if has_weights(dst):
        emit(target["key"], "skip", dir=str(dst), mb=size_mb(dst))
        print(f"[skip] {target['label']} 已存在 {size_mb(dst)} MB", flush=True)
        return True

    endpoints = [endpoint] + [mirror for mirror in MIRRORS if mirror != endpoint]
    for candidate in endpoints:
        emit(target["key"], "download", endpoint=candidate, dir=str(dst), approx_gb=target["approx_gb"])
        print(f"[dl] {target['label']}  {target['repo']}  via {candidate}", flush=True)
        started = time.time()
        try:
            if direct_download(target["repo"], dst, candidate):
                print(f"[ok] {target['label']}  {size_mb(dst)} MB  {time.time() - started:.0f}s", flush=True)
                emit(target["key"], "downloaded", mb=size_mb(dst), seconds=round(time.time() - started, 1))
                return True
        except Exception as exc:  # noqa: BLE001 - try the next source
            print(f"[warn] {candidate} 失败：{exc}", flush=True)
            emit(target["key"], "mirror-failed", endpoint=candidate, reason=str(exc)[:300])

    if try_modelscope(target["modelscope"], dst) and has_weights(dst):
        emit(target["key"], "downloaded", source="modelscope", mb=size_mb(dst))
        return True

    # 官方站只对海外网络有意义；国内通常前面两步就成功了。
    try:
        os.environ["HF_ENDPOINT"] = "https://huggingface.co"
        from huggingface_hub import snapshot_download
        print(f"[dl] {target['label']}  {target['repo']}  via huggingface.co", flush=True)
        snapshot_download(repo_id=target["repo"], local_dir=str(dst), max_workers=4)
        if has_weights(dst):
            emit(target["key"], "downloaded", source="huggingface", mb=size_mb(dst))
            return True
    except Exception as exc:  # noqa: BLE001 - last resort
        print(f"[warn] huggingface.co 失败：{exc}", flush=True)

    emit(target["key"], "error", reason="所有镜像均失败；可手动放到 " + str(dst))
    print(f"[error] {target['label']} 所有镜像都失败。可手动把权重放到 {dst}", flush=True)
    return False


def convert_fp16(targets: list[dict]) -> None:
    """Build the fp16 copies the engine config points at (halves disk + RAM)."""
    script = ROOT / "tools" / "convert_fp16.py"
    if not script.exists():
        return
    pending = [t for t in targets if t["fp16"] is not None and not has_weights(t["fp16"])]
    if not pending:
        return
    print("[fp16] 生成 fp16 权重…", flush=True)
    for t in pending:
        emit(t["key"], "converting", dir=str(t["fp16"]))
    try:
        result = subprocess.run([sys.executable, str(script)], cwd=str(ROOT))
    except Exception as exc:  # noqa: BLE001 - conversion is best effort
        print(f"[warn] fp16 转换启动失败：{exc}", flush=True)
        return
    for t in pending:
        ok = has_weights(t["fp16"])
        emit(t["key"], "converted" if ok else "convert-failed")
        print(f"[fp16] {t['key']} {'ok' if ok else '失败'}", flush=True)
    if result.returncode != 0:
        print(f"[warn] convert_fp16.py exit={result.returncode}", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="SOP 模型首装引导（国内镜像）")
    parser.add_argument("--endpoint", default=os.environ.get("HF_ENDPOINT") or MIRRORS[0], help="首选镜像地址")
    parser.add_argument("--only", default="", help="只处理这些 key，逗号分隔：d2a,d2b,d3")
    parser.add_argument("--skip-fp16", action="store_true", help="不生成 fp16 副本")
    parser.add_argument("--check", action="store_true", help="只体检，不下载")
    args = parser.parse_args()

    wanted = {k.strip() for k in args.only.split(",") if k.strip()}
    targets = [t for t in TARGETS if not wanted or t["key"] in wanted]
    if not targets:
        print(f"[error] --only 没匹配到任何模型：{args.only}", flush=True)
        return 2

    if args.check:
        facts = [describe(t) for t in targets]
        print(json.dumps({"ok": all(f["ready"] for f in facts), "models": facts}, ensure_ascii=False, indent=2))
        return 0 if all(f["ready"] for f in facts) else 1

    print(f"SOP 模型引导 · 镜像 {args.endpoint}", flush=True)
    raw_dir = RAW
    raw_dir.mkdir(parents=True, exist_ok=True)

    failed = []
    for target in targets:
        if not download_one(target, args.endpoint):
            failed.append(target["key"])

    downloaded = [t for t in targets if t["key"] not in failed]
    if downloaded and not args.skip_fp16:
        convert_fp16(downloaded)

    facts = [describe(t) for t in targets]
    ready = [f for f in facts if f["ready"]]
    print("\n=== 结果 ===", flush=True)
    for f in facts:
        print(f"  {f['key']:4s} {'就绪' if f['ready'] else '缺失'}  {f['bytes_mb']} MB  {f['dir']}", flush=True)
    emit("all", "done", ready=len(ready), total=len(facts), failed=failed)
    if failed:
        print(f"[exit] 缺 {len(failed)} 个：{', '.join(failed)}", flush=True)
        return 1
    print("[exit] 全部就绪", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())