# -*- coding: utf-8 -*-
"""单段四路复检：纸面改完一段，立刻把这一段从 D1 到 D3 全部重算并融合。

检测链路与整篇一致，只是把评分单元收窄到这一段（含短段合并组）：
  D1 规则 11 维 → D2a HC3 判别器 → D2b 论文域判别器 → D3 似然 → fuse 融合。

两种用法：
  一次性（脚本/排障）：
    python tools/detect_one.py --para-id P178 [--tag v7] [--text-file cand.txt] [--json]
  常驻服务（插件页面走它，模型只加载一次）：
    python tools/detect_one.py --serve
    stdin 每行：{"id":1,"paraId":"P178","tag":"v7","text":"改后的段落"}
    stdout 每行：{"id":1,"ok":true,"score":{...}}
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / '02_engine'))

import yaml  # noqa: E402

import d1_rules  # noqa: E402
import fuse  # noqa: E402
import models_util  # noqa: E402


def _load_json(path: Path):
    return json.loads(path.read_text(encoding='utf-8'))


def load_cfg() -> dict:
    return yaml.safe_load((ROOT / '00_config' / 'sop.yaml').read_text(encoding='utf-8'))


def latest_tag() -> str:
    tags = []
    for path in (ROOT / '01_input').glob('stage_v*.json'):
        tail = path.stem.split('_v')[-1]
        if tail.isdigit():
            tags.append(int(tail))
    return f"v{max(tags)}" if tags else 'v0'


def load_stage(tag: str | None) -> tuple[str, dict]:
    tag = tag or latest_tag()
    path = ROOT / '01_input' / (f'stage_{tag}.json' if tag != 'v0' else 'paras.json')
    if not path.exists():
        path = ROOT / '01_input' / 'paras.json'
        tag = 'v0'
    return tag, _load_json(path)


def _refresh_spans(doc: dict) -> None:
    """文本变过之后必须重建 chars/char_span，D1 第 4 维看的是当前段长。"""
    cursor = 0
    for para in doc['paras']:
        para['chars'] = len(para.get('text', ''))
        para['char_span'] = [cursor, cursor + para['chars']]
        cursor += para['chars']
    doc['chars'] = sum(p['chars'] for p in doc['paras'] if p.get('kind') != 'empty')


_RE_PROTECTED = (
    re.compile(r'\d+(?:\.\d+)?%?'),
    re.compile(r'\[\d+(?:[-,，]\d+)*\]'),
    re.compile(r'[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*'),
    re.compile(r'[“"「『《][^”"」』》]{1,40}[”"」』》]'),
)


def _protected_ratio(para: dict) -> float:
    """受保护字段覆盖率：数值/引文/术语/引号原话 + protected_spans，区间取并集。"""
    text = para.get('text', '')
    if not text:
        return 0.0
    spans = [str(s) for s in (para.get('protected_spans') or []) if str(s).strip()]
    intervals: list[tuple[int, int]] = []
    for needle in spans:
        start = 0
        while start <= len(text) - len(needle):
            at = text.find(needle, start)
            if at < 0:
                break
            intervals.append((at, at + len(needle)))
            start = at + len(needle)
    for pattern in _RE_PROTECTED:
        for match in pattern.finditer(text):
            intervals.append((match.start(), match.end()))
    intervals.sort()
    covered = 0
    cursor = -1
    for start, end in intervals:
        begin = max(start, cursor)
        if end > begin:
            covered += end - begin
        cursor = max(cursor, end)
    return round(min(1.0, covered / len(text)), 4)


class Detector:
    """四路打分器 + 配置，模型在实例生命周期内只加载一次。"""

    def __init__(self) -> None:
        self.cfg = load_cfg()
        calib_path = ROOT / '00_config' / 'calibration.json'
        self.calib = _load_json(calib_path) if calib_path.exists() else None
        self.fuser = fuse.Fuser(self.cfg, self.calib)
        self.scorers: dict = {}
        self.loaded_at = None
        self.calls = 0

    def _scorer(self, channel: str):
        if channel in self.scorers:
            return self.scorers[channel]
        import importlib
        module, name = {
            'd2a': ('d2a_roberta', 'D2aScorer'),
            'd2b': ('d2b_bert', 'D2bScorer'),
            'd3': ('d3_likelihood', 'D3Scorer'),
        }[channel]
        scorer = getattr(importlib.import_module(module), name)(self.cfg)
        self.scorers[channel] = scorer
        return scorer

    def warm(self) -> dict:
        started = time.time()
        for channel in ('d2a', 'd2b', 'd3'):
            self._scorer(channel)
        self.loaded_at = round(time.time() - started, 2)
        return {'warm_seconds': self.loaded_at, 'device': str(models_util.device())}

    def score(self, para_id: str, tag: str | None = None, text: str | None = None,
              channels: tuple[str, ...] = ('d2a', 'd2b', 'd3')) -> dict:
        started = time.time()
        used_tag, stage = load_stage(tag)
        doc = copy.deepcopy(stage)
        target = next((p for p in doc['paras'] if p.get('para_id') == para_id), None)
        if target is None:
            return {'ok': False, 'error': f'这一篇里没有段落 {para_id}', 'tag': used_tag}
        if target.get('kind') != 'body':
            return {'ok': False, 'error': f'{para_id} 不是正文段（kind={target.get("kind")}），不参与 AI 检测',
                    'tag': used_tag}
        if text is not None and len(text.strip()) > 0:
            target['text'] = text
        _refresh_spans(doc)

        units = models_util.scoring_units(doc)
        unit = next((u for u in units if para_id in u['para_ids']), None)
        if unit is None:
            return {'ok': False, 'error': f'{para_id} 没有评分单元（受保护或跳过）', 'tag': used_tag}

        d1_all = d1_rules.score_all(doc, self.cfg, root=ROOT)
        if channels == ('d1',):
            row = {'para_id': para_id, 'd1': self.fuser.map_d1(d1_all[para_id]['score_0_100']),
                   'd1_raw': d1_all[para_id]['score_0_100'], 'd1_hits': d1_all[para_id]['hits'],
                   'primary_hit': d1_all[para_id]['hits'][0]['evidence'] if d1_all[para_id]['hits'] else '',
                   'fused': None, 'band': '仅 D1'}
        else:
            materialized = {}
            for channel in channels:
                result = self._scorer(channel).score_unit(unit)
                materialized[channel] = models_util.materialize_scores([unit], [result])[para_id]
            row = self.fuser.fuse_one(
                para_id, d1_all[para_id], materialized['d2a'], materialized['d2b'], materialized['d3'])

        allowed = fuse._judge_allowed_ids(doc, (self.cfg or {}).get('judge_scope'))
        self.calls += 1
        return {
            'ok': True,
            'tag': used_tag,
            'paraId': para_id,
            'channels': list(channels),
            'elapsedSeconds': round(time.time() - started, 2),
            'calls': self.calls,
            'text': target['text'],
            'chars': len(target['text']),
            'group': unit['unit_id'],
            'members': unit['para_ids'],
            'merged': len(unit['para_ids']) > 1,
            'inScope': allowed is None or para_id in allowed,
            'protected': bool(target.get('protected')),
            'protectedSpans': len(target.get('protected_spans') or []),
            'protectedRatio': _protected_ratio(target),
            'thresholds': {'humanMax': self.fuser.human_max, 'aiMin': self.fuser.ai_min,
                           'grayDisagree': self.fuser.gray},
            'score': {
                'fused': row['fused'],
                'band': row['band'],
                'd1': row['d1'],
                'd1Raw': row['d1_raw'],
                'd2a': row.get('d2a'),
                'd2b': row.get('d2b'),
                'd2': row.get('d2'),
                'd2Disagree': row.get('d2_disagree'),
                'd3': row.get('d3'),
                'd3Ppl': row.get('d3_ppl'),
                'd3Top10': row.get('d3_top10'),
                'disagree': row.get('disagree'),
                'primaryHit': row.get('primary_hit') or '',
                'hits': row.get('d1_hits') or [],
                'sentences': [
                    {'text': s.get('text'), 'p': s.get('p')}
                    for s in (row.get('top_sentences') or [])[:3] if isinstance(s, dict)
                ],
            },
        }


def main() -> int:
    parser = argparse.ArgumentParser(description='单段四路复检')
    parser.add_argument('--para-id', help='段落编号，如 P178')
    parser.add_argument('--tag', help='检测版本 tag，默认最新 stage')
    parser.add_argument('--text-file', help='用文件里的文本代替该段现有文本')
    parser.add_argument('--json', action='store_true', help='只输出 JSON')
    parser.add_argument('--serve', action='store_true', help='常驻服务：stdin/stdout JSON lines')
    parser.add_argument('--d1-only', action='store_true', help='只跑规则通道（不加载模型）')
    args = parser.parse_args()

    detector = Detector()
    channels = ('d1',) if args.d1_only else ('d2a', 'd2b', 'd3')

    if args.serve:
        info = {'ok': True, 'ready': True, 'root': str(ROOT), **detector.warm()}
        print(json.dumps(info, ensure_ascii=False), flush=True)
        for line in sys.stdin:
            raw = line.strip().lstrip('\ufeff')
            if not raw:
                continue
            request_id = None
            try:
                payload = json.loads(raw)
                request_id = payload.get('id')
                if payload.get('cmd') == 'ping':
                    out = {'ok': True, 'warm_seconds': detector.loaded_at, 'calls': detector.calls}
                else:
                    out = detector.score(
                        str(payload.get('paraId') or ''),
                        payload.get('tag'),
                        payload.get('text'),
                        channels,
                    )
            except Exception as error:  # 单条请求失败不能掀掉常驻进程
                out = {'ok': False, 'error': f'{type(error).__name__}: {error}'}
            out['id'] = request_id
            print(json.dumps(out, ensure_ascii=False), flush=True)
        return 0

    text = None
    if args.text_file:
        text = Path(args.text_file).read_text(encoding='utf-8')
    if not args.para_id:
        print(json.dumps({'ok': False, 'error': '需要 --para-id 或 --serve'}, ensure_ascii=False))
        return 2
    result = detector.score(args.para_id, args.tag, text, channels)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=1))
        return 0 if result.get('ok') else 1
    if not result.get('ok'):
        print(f"失败：{result.get('error')}")
        return 1
    score = result['score']
    fmt = lambda value: '—' if value is None else f'{float(value):.3f}'  # noqa: E731
    print(f"{result['paraId']} · {result['tag']} · {result['chars']} 字 · {result['elapsedSeconds']}s")
    print(f"  D1 {fmt(score['d1'])}  D2a {fmt(score.get('d2a'))}  D2b {fmt(score.get('d2b'))}  "
          f"D3 {fmt(score.get('d3'))}")
    print(f"  融合 {fmt(score['fused'])}（{score['band']}）  D2 分歧 {fmt(score.get('d2Disagree'))}  "
          f"四路分歧 {fmt(score.get('disagree'))}")
    print(f"  受保护片段 {result['protectedSpans']} 个，占比 {result['protectedRatio']:.0%}")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())