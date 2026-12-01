# -*- coding: utf-8 -*-
"""模型加载、评分单元、窗口聚合与运行溯源工具。"""
from __future__ import annotations

import copy
import gc
import hashlib
import json
import re
import statistics
from pathlib import Path

import torch

# 02_engine/models_util.py -> 项目根目录；复制项目后无需机械改路径。
ROOT = Path(__file__).resolve().parent.parent
RE_SENT_SPLIT = re.compile(r"(?<=[。！？!?；;])")
DEFAULT_WINDOW = 600
DEFAULT_OVERLAP = 100


def resolve(name: str, cfg: dict) -> str:
    """优先使用本地权重目录，否则返回设计指定的 Hugging Face id。"""
    rel = cfg.get("models", {}).get(name)
    if not rel:
        return name
    p = Path(rel)
    if not p.is_absolute():
        p = ROOT / p
    if p.exists() and (any(p.glob("*.safetensors")) or any(p.glob("*.bin"))):
        return str(p.resolve())
    return {
        "d2a": "Hello-SimpleAI/chatgpt-detector-roberta-chinese",
        "d2b": "AnxForever/chinese-ai-detector-bert",
        "d3": "Qwen/Qwen3-0.6B-Base",
    }.get(name, name)


def device() -> torch.device:
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


def clear_cuda() -> None:
    gc.collect()
    if torch.cuda.is_available():
        torch.cuda.empty_cache()


def split_sentences(text: str) -> list[str]:
    out = [s.strip() for s in RE_SENT_SPLIT.split(text) if s.strip()]
    return [s for s in out if len(s) > 1]


def batch_iter(items: list, size: int):
    for i in range(0, len(items), size):
        yield items[i:i + size]


def median_max(values: list[float]) -> float:
    """SOP 规定的段分：(窗口中位数 + 窗口最大值) / 2。"""
    if not values:
        return 0.0
    return (float(statistics.median(values)) + float(max(values))) / 2.0


def scorable(para: dict) -> bool:
    return (
        para.get("kind") == "body"
        and not para.get("skip", False)
        and not para.get("protected", False)
    )


def character_windows(text: str, spans=None) -> list[tuple[int, int]]:
    """返回合法的 600/100 字符窗口；合并文本即时重建，避免沿用陈旧 span。"""
    valid = []
    for span in spans or []:
        if len(span) == 2:
            a, b = int(span[0]), int(span[1])
            if 0 <= a < b <= len(text):
                valid.append((a, b))
    if valid and valid[0][0] == 0 and valid[-1][1] == len(text):
        return valid
    if len(text) <= DEFAULT_WINDOW:
        return [(0, len(text))] if text else []
    # 延迟导入，避免模型工具与 DOCX 预处理形成模块级循环。
    from prep import make_windows

    return make_windows(text, DEFAULT_WINDOW, DEFAULT_OVERLAP)


def scoring_units(paras_doc: dict) -> list[dict]:
    """构造实际送入引擎的单元。

    prep 已写入 scoring_group/scoring_members；旧 paras.json 没有这些字段时，
    按同一规则即时补建。每个单元只评分一次，随后由 materialize_scores 回写。
    """
    paras = paras_doc.get("paras", [])
    units: list[dict] = []
    used: set[str] = set()

    # 新格式以代表段的 scoring_members 为权威。
    for p in paras:
        if not scorable(p):
            continue
        pid = p["para_id"]
        members = p.get("scoring_members")
        if members and pid not in used:
            records = [x for x in paras if x.get("para_id") in set(members) and scorable(x)]
            if records:
                text = "\n".join(x["text"] for x in records)
                ids = [x["para_id"] for x in records]
                units.append({
                    "unit_id": pid,
                    "para_ids": ids,
                    "paras": records,
                    "text": text,
                    "chars": len(text),
                    "windows": character_windows(text, p.get("windows") if len(records) == 1 else None),
                })
                used.update(ids)

    # 旧格式/未标注段：连续的普通正文形成区段；区段内短段并入邻段。
    remaining = [p for p in paras if scorable(p) and p["para_id"] not in used]
    i = 0
    while i < len(remaining):
        p = remaining[i]
        if p.get("merge_into") and any(x["para_id"] == p["merge_into"] for x in remaining):
            # 由代表段处理；代表段可能排在前面。
            i += 1
            continue
        group = [p]
        j = i + 1
        while j < len(remaining):
            q = remaining[j]
            if q.get("merge_into") == p["para_id"]:
                group.append(q)
                j += 1
            else:
                break
        text = "\n".join(x["text"] for x in group)
        units.append({
            "unit_id": p["para_id"],
            "para_ids": [x["para_id"] for x in group],
            "paras": group,
            "text": text,
            "chars": len(text),
            "windows": character_windows(text, p.get("windows") if len(group) == 1 else None),
        })
        i = j
    return units


def materialize_scores(units: list[dict], unit_results: list[dict]) -> dict:
    """把合并单元结果复制到每个原 para_id，且各段保留独立 JSON 对象。"""
    out: dict = {}
    for unit, result in zip(units, unit_results):
        for pid in unit["para_ids"]:
            row = copy.deepcopy(result)
            row["scoring_group"] = unit["unit_id"]
            row["scoring_members"] = list(unit["para_ids"])
            row["merged"] = len(unit["para_ids"]) > 1
            row["scoring_chars"] = unit["chars"]
            out[pid] = row
    return out


def runtime_info() -> dict:
    """记录本次实际运行时，而非设计稿中的硬件字符串。"""
    info = {
        "torch": torch.__version__,
        "cuda_available": bool(torch.cuda.is_available()),
        "cuda_runtime": torch.version.cuda,
        "device": "cpu",
    }
    try:
        if torch.cuda.is_available() and torch.cuda.device_count() > 0:
            idx = torch.cuda.current_device()
            props = torch.cuda.get_device_properties(idx)
            info.update({
                "device": f"cuda:{idx}",
                "gpu": torch.cuda.get_device_name(idx),
                "compute_capability": ".".join(map(str, torch.cuda.get_device_capability(idx))),
                "total_memory_bytes": int(props.total_memory),
            })
    except (AssertionError, RuntimeError) as exc:
        # 单元测试会模拟 CUDA 状态；不可用时保留可读降级信息而不是中断报告。
        info["runtime_warning"] = str(exc)
    return info


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def _local_revision(path: Path) -> str | None:
    candidates = [path]
    if path.name.endswith("_fp16"):
        candidates.append(path.with_name(path.name[:-5]))
    for base in candidates:
        metadata = base / ".cache" / "huggingface" / "download" / "config.json.metadata"
        if metadata.exists():
            lines = metadata.read_text(encoding="utf-8").splitlines()
            if lines and re.fullmatch(r"[0-9a-fA-F]{40}", lines[0].strip()):
                return lines[0].strip()
    return None


def model_provenance(source: str, model=None) -> dict:
    """采集实际 config、revision、权重哈希；本地无 commit 时保持 null。"""
    config = getattr(model, "config", None)
    cfg_dict = config.to_dict() if config is not None and hasattr(config, "to_dict") else {}
    info = {
        "source": source,
        "name_or_path": getattr(config, "_name_or_path", source),
        "revision": getattr(config, "_commit_hash", None),
        "model_type": cfg_dict.get("model_type"),
        "architectures": cfg_dict.get("architectures"),
        "transformers_config_version": cfg_dict.get("transformers_version"),
        "torch_dtype": str(getattr(model, "dtype", cfg_dict.get("torch_dtype", cfg_dict.get("dtype")))),
        "config_sha256": None,
        "weights": [],
    }
    path = Path(source)
    if not path.exists():
        return info
    path = path.resolve()
    info["local_path"] = str(path)
    info["revision"] = info["revision"] or _local_revision(path)
    config_path = path / "config.json"
    if config_path.exists():
        info["config_sha256"] = _sha256(config_path)
        # 以磁盘 config 为准补充实际字段。
        disk_cfg = json.loads(config_path.read_text(encoding="utf-8"))
        info["model_type"] = disk_cfg.get("model_type", info["model_type"])
        info["architectures"] = disk_cfg.get("architectures", info["architectures"])
    weights = sorted(path.glob("*.safetensors")) + sorted(path.glob("*.bin"))
    for weight in weights:
        info["weights"].append({"file": weight.name, "bytes": weight.stat().st_size, "sha256": _sha256(weight)})
    return info
