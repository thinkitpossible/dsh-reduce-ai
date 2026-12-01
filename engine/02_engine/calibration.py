# -*- coding: utf-8 -*-
"""Step 0 标定：固定种子训练/独立验证、实际FPR、mixed误判评估。"""
from __future__ import annotations

import hashlib
import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import yaml
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score, roc_curve

sys.path.insert(0, str(Path(__file__).resolve().parent))
from d1_rules import D1Scorer
from models_util import ROOT, clear_cuda


def read_paras(path: Path) -> list[str]:
    if not path.exists():
        return []
    return [x.strip().replace("\n", "") for x in path.read_text(encoding="utf-8").split("\n\n") if len(x.strip()) >= 40]


def collect_scores(texts: list[str], cfg: dict, shared_lengths: list[int]) -> list[dict]:
    from d2a_roberta import D2aScorer
    from d2b_bert import D2bScorer
    from d3_likelihood import D3Scorer

    d1 = D1Scorer(cfg)
    rows = [{"d1_raw": d1.score(t, {"body_lengths": shared_lengths})["score_0_100"]} for t in texts]
    d2a = D2aScorer(cfg)
    for row, text in zip(rows, texts):
        row["d2a"] = d2a.score_paragraph(text)["score_0_1"]
    del d2a
    clear_cuda()
    d2b = D2bScorer(cfg)
    for row, text in zip(rows, texts):
        row["d2b"] = d2b.score_paragraph(text)["score_0_1"]
    del d2b
    clear_cuda()
    d3 = D3Scorer(cfg)
    for row, text in zip(rows, texts):
        feat = d3.score_paragraph(text)
        row.update(ppl=feat["ppl"], top10=feat["top10"], top100=feat["top100"], d3_raw=feat["score_0_1"])
        if "curvature_score" in feat:
            row["curvature"] = feat["curvature_score"]
    del d3
    clear_cuda()
    return rows


def thr_at_fpr(scores, fpr: float = 0.10) -> float:
    values = np.asarray(list(scores), dtype=float)
    if not len(values):
        return 0.5
    return round(float(np.quantile(values, 1 - fpr, method="higher")), 6)


def fit_logistic(X: np.ndarray, y: np.ndarray) -> dict:
    if len(np.unique(y)) < 2:
        raise ValueError("逻辑回归需要训练集同时包含人写与AI样本")
    lr = LogisticRegression(C=1.0, solver="lbfgs", max_iter=2000)
    lr.fit(X, y)
    return {"kind": "logistic", "coef": [float(c) for c in lr.coef_[0]], "intercept": float(lr.intercept_[0])}


def predict(model: dict, X: np.ndarray) -> np.ndarray:
    z = X @ np.asarray(model["coef"], dtype=float) + float(model["intercept"])
    return 1 / (1 + np.exp(-np.clip(z, -60, 60)))


def auc(y: np.ndarray, score: np.ndarray) -> float | None:
    return round(float(roc_auc_score(y, score)), 4) if len(np.unique(y)) >= 2 else None


def actual_fpr(y: np.ndarray, score: np.ndarray, threshold: float) -> float | None:
    human = score[y == 0]
    return round(float(np.mean(human > threshold)), 4) if len(human) else None


def split_indices(n_human: int, n_ai: int, seed: int = 20261128):
    rng = np.random.default_rng(seed)
    train_h, val_h = split_one(n_human, rng)
    train_a, val_a = split_one(n_ai, rng)
    train = [(i, 0) for i in train_h] + [(i, 1) for i in train_a]
    val = [(i, 0) for i in val_h] + [(i, 1) for i in val_a]
    return train, val


def split_one(n: int, rng) -> tuple[list[int], list[int]]:
    ids = np.arange(n)
    rng.shuffle(ids)
    val = sorted(ids[::4].tolist())
    train = sorted(set(ids.tolist()) - set(val))
    return train, val


def file_sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    cfg = yaml.safe_load((ROOT / "00_config/sop.yaml").read_text(encoding="utf-8"))
    human = read_paras(ROOT / "calib/human.txt")
    ai = read_paras(ROOT / "calib/ai.txt")
    mixed = read_paras(ROOT / "calib/mixed.txt")
    print(f"calib: human={len(human)} ai={len(ai)} mixed={len(mixed)}")
    if len(human) < 30 or len(ai) < 30:
        raise SystemExit("标定集不足：human/ai 各至少30段")
    if len(mixed) < 10:
        raise SystemExit("标定集不足：mixed 至少10段")

    t0 = time.time()
    shared_lengths = [len(x) for x in human + ai + mixed]
    rh = collect_scores(human, cfg, shared_lengths)
    ra = collect_scores(ai, cfg, shared_lengths)
    rm = collect_scores(mixed, cfg, shared_lengths)
    train_pairs, val_pairs = split_indices(len(rh), len(ra))
    for i, row in enumerate(rh):
        row["split"] = "validation" if (i, 0) in val_pairs else "train"
    for i, row in enumerate(ra):
        row["split"] = "validation" if (i, 1) in val_pairs else "train"
    for row in rm:
        row["split"] = "mixed"

    def rows_for(pairs):
        return [rh[i] if label == 0 else ra[i] for i, label in pairs]

    tr, va = rows_for(train_pairs), rows_for(val_pairs)
    ytr = np.array([label for _, label in train_pairs], dtype=int)
    yva = np.array([label for _, label in val_pairs], dtype=int)

    def arr(rows, key):
        return np.asarray([r[key] for r in rows], dtype=float)

    # D1 映射与阈值。
    d1_model = fit_logistic(arr(tr, "d1_raw").reshape(-1, 1), ytr)
    d1_tr = predict(d1_model, arr(tr, "d1_raw").reshape(-1, 1))
    d1_va = predict(d1_model, arr(va, "d1_raw").reshape(-1, 1))
    d1_thr = thr_at_fpr(d1_tr[ytr == 0], 0.10)

    # D2a/D2b 与内部权重。
    auc_a = auc(ytr, arr(tr, "d2a")) or 0.5
    auc_b = auc(ytr, arr(tr, "d2b")) or 0.5
    wa = auc_a / max(auc_a + auc_b, 1e-9)
    d2_tr = wa * arr(tr, "d2a") + (1 - wa) * arr(tr, "d2b")
    d2_va = wa * arr(va, "d2a") + (1 - wa) * arr(va, "d2b")
    d2a_thr = thr_at_fpr(arr(tr, "d2a")[ytr == 0], 0.10)
    d2b_thr = thr_at_fpr(arr(tr, "d2b")[ytr == 0], 0.10)
    d2_thr = thr_at_fpr(d2_tr[ytr == 0], 0.10)

    # D3 GLTR+PPL（曲率开启时加入第四特征）。
    use_curvature = bool(cfg.get("models", {}).get("curvature", False)) and all("curvature" in r for r in tr + va)

    def d3x(rows):
        cols = [arr(rows, "top10"), arr(rows, "top100"), np.log(np.maximum(arr(rows, "ppl"), 1e-3))]
        if use_curvature:
            cols.append(arr(rows, "curvature"))
        return np.column_stack(cols)

    d3_model = fit_logistic(d3x(tr), ytr)
    d3_tr = predict(d3_model, d3x(tr))
    d3_va = predict(d3_model, d3x(va))
    d3_thr = thr_at_fpr(d3_tr[ytr == 0], 0.10)

    # 融合模型与阈值。
    xtr = np.column_stack([d1_tr, d2_tr, d3_tr])
    xva = np.column_stack([d1_va, d2_va, d3_va])
    fusion_model = fit_logistic(xtr, ytr)
    ftr = predict(fusion_model, xtr)
    fva = predict(fusion_model, xva)
    human_max = thr_at_fpr(ftr[ytr == 0], 0.10)
    fpr, tpr, thresholds = roc_curve(ytr, ftr)
    eligible = np.where(fpr <= 0.05)[0]
    ai_min = float(thresholds[eligible[np.argmax(tpr[eligible])]]) if len(eligible) else 0.60
    ai_min = max(ai_min, human_max + 0.05)
    if not 0.01 <= human_max <= 0.60:
        human_max = float(cfg.get("bands", {}).get("human_max", 0.40))
    if not human_max < ai_min <= 0.99:
        ai_min = min(0.99, max(float(cfg.get("bands", {}).get("ai_min", 0.60)), human_max + 0.05))

    def val_entry(scores, threshold):
        return {"auc": auc(yva, scores), "actual_fpr": actual_fpr(yva, scores, threshold), "threshold": round(float(threshold), 6), "n_validation": len(scores)}

    # mixed 全程不参与拟合，作为最难的人改AI稿误判检查。
    d1_m = predict(d1_model, arr(rm, "d1_raw").reshape(-1, 1))
    d2_m = wa * arr(rm, "d2a") + (1 - wa) * arr(rm, "d2b")
    d3_m = predict(d3_model, d3x(rm))
    fm = predict(fusion_model, np.column_stack([d1_m, d2_m, d3_m]))
    mixed_eval = {
        "n": len(rm),
        "false_positive_rate": round(float(np.mean(fm > human_max)), 4),
        "ai_rate": round(float(np.mean(fm > ai_min)), 4),
        "mean_fused": round(float(np.mean(fm)), 4),
        "max_fused": round(float(np.max(fm)), 4),
    }
    coefs = np.asarray(fusion_model["coef"], dtype=float)
    weights = np.abs(coefs) / max(float(np.abs(coefs).sum()), 1e-9)
    calib = {
        "meta": {
            "created": time.strftime("%Y-%m-%d %H:%M:%S"),
            "seed": 20261128,
            "n_human": len(rh), "n_ai": len(ra), "n_mixed": len(rm),
            "n_train": len(tr), "n_validation": len(va),
            "seconds": round(time.time() - t0, 1),
            "calib_sha256": {name: file_sha(ROOT / "calib" / name) for name in ("human.txt", "ai.txt", "mixed.txt")},
            "note": "固定种子分层拆分；所有validation/mixed均未参与拟合。",
        },
        "engines": {
            "d1": {"map": d1_model, "threshold": d1_thr, "auc": auc(ytr, d1_tr), "fpr_target": 0.10, "validation": val_entry(d1_va, d1_thr)},
            "d2a": {"threshold": d2a_thr, "auc": round(float(auc_a), 4), "fpr_target": 0.10, "validation": val_entry(arr(va, "d2a"), d2a_thr)},
            "d2b": {"threshold": d2b_thr, "auc": round(float(auc_b), 4), "fpr_target": 0.10, "validation": val_entry(arr(va, "d2b"), d2b_thr)},
            "d2": {"threshold": d2_thr, "auc": auc(ytr, d2_tr), "fpr_target": 0.10, "validation": val_entry(d2_va, d2_thr)},
            "d3": {"map": d3_model, "threshold": d3_thr, "auc": auc(ytr, d3_tr), "fpr_target": 0.10, "validation": val_entry(d3_va, d3_thr)},
        },
        "d2_weights": {"d2a": round(wa, 6), "d2b": round(1 - wa, 6)},
        "fusion": {
            "logistic": fusion_model,
            "weights": {"d1": round(float(weights[0]), 6), "d2": round(float(weights[1]), 6), "d3": round(float(weights[2]), 6)},
            "auc": auc(ytr, ftr),
            "threshold": human_max,
            "bands": {"human_max": round(float(human_max), 6), "ai_min": round(float(ai_min), 6), "gray_disagree": cfg.get("bands", {}).get("gray_disagree", 0.35)},
            "validation": val_entry(fva, human_max),
            "mixed": mixed_eval,
        },
        "raw": {"human": rh, "ai": ra, "mixed": rm},
    }
    out = ROOT / "00_config/calibration.json"
    out.write_text(json.dumps(calib, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "train_auc": {"d1": calib["engines"]["d1"]["auc"], "d2a": calib["engines"]["d2a"]["auc"], "d2b": calib["engines"]["d2b"]["auc"], "d3": calib["engines"]["d3"]["auc"], "fused": calib["fusion"]["auc"]},
        "validation": {k: v["validation"] for k, v in calib["engines"].items()},
        "fusion_validation": calib["fusion"]["validation"],
        "mixed": mixed_eval,
        "bands": calib["fusion"]["bands"],
    }, ensure_ascii=False, indent=2))
    print(f"-> {out}")


if __name__ == "__main__":
    main()
