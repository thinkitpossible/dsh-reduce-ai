# -*- coding: utf-8 -*-
"""段落级手法路由：按画像给出技能/手法组合，供改写方（人或模型）直接照做。

用法：
    python tools/router.py --tag v4            # 列出本轮所有中高风险段的路由建议
    python tools/router.py --tag v4 --json     # 机读
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / '02_engine'))

import yaml  # noqa: E402
import fuse  # noqa: E402


def load_cfg() -> tuple[dict, dict]:
    cfg = yaml.safe_load((ROOT / '00_config' / 'sop.yaml').read_text(encoding='utf-8'))
    routing = yaml.safe_load((ROOT / '00_config' / 'routing.yaml').read_text(encoding='utf-8'))
    return cfg, routing


def profiles(tag: str = 'v4') -> list[dict]:
    cfg, routing = load_cfg()
    th = routing['thresholds']
    doc = json.loads((ROOT / '01_input' / 'paras.json').read_text(encoding='utf-8'))
    paras = {p['para_id']: p for p in doc['paras']}
    allowed = fuse._judge_allowed_ids(doc, cfg.get('judge_scope'))
    stage = json.loads((ROOT / '01_input' / f'stage_{tag}.json').read_text(encoding='utf-8'))
    text = {p['para_id']: p['text'] for p in stage['paras']}
    rep = json.loads((ROOT / '03_report' / f'report_{tag}.json').read_text(encoding='utf-8'))
    rows = {r['para_id']: r for r in rep['rows']}
    hm = rep['thresholds']['human_max']

    out = []
    for pid, r in rows.items():
        if pid not in allowed or paras[pid]['kind'] != 'body':
            continue
        if r['fused'] is None or paras[pid].get('skip') or r.get('protected'):
            continue
        if r['fused'] <= hm:
            continue
        t = text[pid]
        feats = {
            "chars": len(t),
            "protected": len(paras[pid]['protected_spans']),
            "digits": len(re.findall(r'\d', t)),
            "dunhao": len(re.findall(r'、', t)),
            "long_sentences": len([s for s in re.split(r'(?<=[。；])', t) if len(s) >= th['long_sentence_chars']]),
            "d1": r['d1'], "d2b": r['d2b'], "d3": r['d3'], "fused": r['fused'],
        }
        matched = []
        for rule in routing['rules']:
            cond = rule['when']
            ok = all([
                not cond.startswith('protected') or feats['protected'] >= th['numeric_protected'],
            ])
            if cond == 'protected>=6 or digits>=8':
                ok = feats['protected'] >= th['numeric_protected'] or feats['digits'] >= th['numeric_digits']
            elif cond == 'dunhao>=2':
                ok = feats['dunhao'] >= th['enumeration_dunhao']
            elif cond == 'chars>180 or long_sentences>=2':
                ok = feats['chars'] > th['long_para_chars'] or feats['long_sentences'] >= 2
            elif cond == 'chars<60':
                ok = feats['chars'] < th['short_para_chars']
            elif cond == 'd3>=0.60':
                ok = feats['d3'] >= th['d3_high']
            elif cond == 'd1>=0.50':
                ok = feats['d1'] >= th['d1_high']
            elif cond == 'd2b>=0.90':
                ok = feats['d2b'] >= th['d2b_high']
            if ok:
                matched.append(rule)
        techs = sorted({t for rule in matched for t in rule['techniques']}) or routing['default']['techniques']
        out.append({
            "para_id": pid, "fused": round(r['fused'], 3), "features": feats,
            "rules": [rule['id'] for rule in matched] or ['default'],
            "techniques": techs,
            "name": ' + '.join(dict.fromkeys(rule['name'] for rule in matched)) or routing['default']['name'],
        })
    out.sort(key=lambda x: -x['fused'])
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--tag', default='v4')
    ap.add_argument('--json', action='store_true')
    args = ap.parse_args()
    items = profiles(args.tag)
    if args.json:
        print(json.dumps(items, ensure_ascii=False, indent=1))
        return 0
    print(f'{len(items)} 段高于人类阈，按路由建议：')
    for it in items:
        print(f"{it['para_id']} fused {it['fused']:.3f}  {it['techniques']}  {it['name']}  (rules={','.join(it['rules'])})")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())