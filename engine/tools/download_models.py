#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""兼容旧入口：模型下载已统一到 tools/bootstrap_models.py。

保留这个文件只是为了让曾经写进脚本里的
  python tools/download_models.py
继续可用；它把参数原样转交给 bootstrap_models.py（国内镜像 + 跳过已存在）。
"""
from __future__ import annotations

import runpy
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TARGET = ROOT / "tools" / "bootstrap_models.py"

if __name__ == "__main__":
    sys.argv = [str(TARGET), *sys.argv[1:]]
    runpy.run_path(str(TARGET), run_name="__main__")