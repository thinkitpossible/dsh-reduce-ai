# -*- coding: utf-8 -*-
"""段落级 A/B 实验台：同一段的多版本候选，一次加载模型算出三通道与融合分。

用法：python tools/experiment.py 05_draft/exp_variants.json [--channels d2a,d2b,d3]
输出：每个候选的 d1/d2a/d2b/d3/fused 与相对基线（同段 label 以 A 开头者）的差值。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / '02_engine'))

import yaml  # noqa: E402
import models_util  # noqa: E402
import d1_rules  # noqa: E402
import fuse  # noqa: E402


def build_doc(pid: str, text: str) -> dict:
    return {
        "source": "probe",
        "chars": len(text),
        "paragraphs_total": 1,
        "paragraphs_nonempty": 1,
        "paragraphs_body": 1,
        "paras": [{
            "para_id": pid, "kind": "body", "chars": len(text), "text": text,
            "skip": False, "protected": False, "protected_spans": [],
            "windows": [[0, len(text)]], "merge_into": None, "r6": False, "r6_reason": None,
            "section": "", "scoring_group": pid, "scoring_members": [],
        }],
        "tables": [], "terms": [], "window": {"size": 600, "overlap": 100},
        "short_para_threshold": 80,
    }


def main() -> int:
    cfg = yaml.safe_load((ROOT / '00_config' / 'sop.yaml').read_text(encoding='utf-8'))
    calib = json.loads((ROOT / '00_config' / 'calibration.json').read_text(encoding='utf-8'))
    fuser = fuse.Fuser(cfg, calib)
    items = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))['items']

    prepared = []
    for it in items:
        doc = build_doc(it['pid'], it['text'])
        d1 = d1_rules.score_all(doc, cfg, root=ROOT)
        unit = models_util.scoring_units(doc)[0]
        prepared.append({"pid": it['pid'], "label": it['label'], "text": it['text'],
                         "unit": unit, "d1": d1, "res": {}})

    for channel, cls in (("d2a", "d2a_roberta:D2aScorer"),
                         ("d2b", "d2b_bert:D2bScorer"),
                         ("d3", "d3_likelihood:D3Scorer")):
        mod, name = cls.split(":")
        import importlib
        scorer = getattr(importlib.import_module(mod), name)(cfg)
        for row in prepared:
            row["res"][channel] = scorer.score_unit(row["unit"])
        del scorer
        models_util.clear_cuda()
        print(f"[{channel}] scored {len(prepared)} variants")

    out = []
    for row in prepared:
        pid = row['pid']
        d1 = row['d1'][pid]
        m = {ch: models_util.materialize_scores([row['unit']], [row['res'][ch]])[pid] for ch in ('d2a', 'd2b', 'd3')}
        fused = fuser.fuse_one(pid, d1, m['d2a'], m['d2b'], m['d3'])
        comp = fuser.fuse_one(pid, d1, m['d2a'], m['d2b'], m['d3'])
        out.append({"pid": pid, "label": row['label'], "chars": len(row['text']),
                    "d1": round(comp["d1"], 3), "d2a": round(comp["d2a"], 3),
                    "d2b": round(comp["d2b"], 3), "d2": round(comp["d2"], 3),
                    "d3": round(comp["d3"], 3), "fused": round(comp["fused"], 3),
                    "band": comp["band"], "text": row['text']})

    base = {}
    for r in out:
        if r['label'].startswith('A'):
            base[r['pid']] = r['fused']
    for r in out:
        b = base.get(r['pid'])
        r['delta_vs_A'] = None if b is None else round(r['fused'] - b, 3)
    out.sort(key=lambda r: (r['pid'], r['label']))
    for r in out:
        d = '' if r['delta_vs_A'] is None else f"  Δ{r['delta_vs_A']:+.3f}"
        print(f"{r['pid']} {r['label']:<10} chars {r['chars']:>4}  d1 {r['d1']:.2f} d2a {r['d2a']:.2f} "
              f"d2b {r['d2b']:.2f} d3 {r['d3']:.2f}  fused {r['fused']:.3f} {r['band']}{d}")
    (ROOT / '05_draft' / 'experiment_results.json').write_text(
        json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print('->', ROOT / '05_draft' / 'experiment_results.json')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())