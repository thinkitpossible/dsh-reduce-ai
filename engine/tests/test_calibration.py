# -*- coding: utf-8 -*-
from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "02_engine"))
import calibration
from fuse import Fuser


class CalibrationTests(unittest.TestCase):
    def test_sample_counts_and_disjoint_stratified_split(self):
        human = calibration.read_paras(ROOT / "calib/human.txt")
        ai = calibration.read_paras(ROOT / "calib/ai.txt")
        mixed = calibration.read_paras(ROOT / "calib/mixed.txt")
        self.assertGreaterEqual(len(human), 30)
        self.assertGreaterEqual(len(ai), 30)
        self.assertGreaterEqual(len(mixed), 10)
        train, validation = calibration.split_indices(len(human), len(ai))
        self.assertEqual(set(train) & set(validation), set())
        self.assertEqual({y for _, y in train}, {0, 1})
        self.assertEqual({y for _, y in validation}, {0, 1})
        self.assertEqual(train, calibration.split_indices(len(human), len(ai))[0])

    def test_actual_fpr_uses_validation_labels(self):
        y = np.array([0, 0, 0, 0, 1, 1])
        score = np.array([0.1, 0.7, 0.2, 0.8, 0.9, 0.95])
        self.assertEqual(calibration.actual_fpr(y, score, 0.5), 0.5)
        self.assertEqual(calibration.auc(y, score), 1.0)

    def test_threshold_quantile_is_deterministic(self):
        values = [0.1, 0.2, 0.3, 0.4]
        self.assertEqual(calibration.thr_at_fpr(values, 0.25), 0.4)
        self.assertEqual(calibration.thr_at_fpr([], 0.1), 0.5)

    def test_fuser_consumes_calibrated_bands_and_curvature(self):
        cfg = {"weights": {}, "bands": {"human_max": 0.4, "ai_min": 0.6, "gray_disagree": 0.35}}
        calib = {
            "fusion": {"bands": {"human_max": 0.21, "ai_min": 0.73, "gray_disagree": 0.31}},
            "engines": {"d3": {"map": {"kind": "logistic", "coef": [0.1, 0.2, 0.3, 0.4], "intercept": 0.0}}},
        }
        fuser = Fuser(cfg, calib)
        self.assertEqual(fuser.human_max, 0.21)
        self.assertEqual(fuser.ai_min, 0.73)
        self.assertEqual(fuser.gray, 0.31)
        score = fuser.map_d3({"top10": 0.5, "top100": 0.7, "ppl": 10.0, "curvature_score": 0.8})
        self.assertGreater(score, 0.5)


if __name__ == "__main__":
    unittest.main()
