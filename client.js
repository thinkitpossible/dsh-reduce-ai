window.__ModuleLoader__.load({
  id: 'dsh-sop-aigc',
  factory(require) {
    const React = require('react')
    const e = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const NS = 'sopAigc'

    /** Small dictionary; only static chrome is translated, engine values pass through. */
    const zh = {
      'title': '论文 AI 痕迹闭环',
      'subtitle': '检测 → 处方 → 改写 → 复核（含门禁） → 交付',
      'panel': '论文闭环',
      'settings': '设置',
      'intake': '上传',
      'report': '报告',
      'detect': '检测',
      'plan': '处方',
      'polish': '修改',
      'review': '复核',
      'gate': '门禁',
      'deliver': '交付',
      'refresh': '刷新',
      'running': '运行中',
      'idle': '空闲',
      'noData': '这一步还没有产物',
      'noDataHint': '先完成上一步，再回到这里。',
      'load': '加载中',
      'model': '模型',
      'root': '引擎根目录',
      'python': '解释器',
      'save': '保存',
      'saved': '已保存',
      'start': '开始',
      'stop': '停止',
      'tag': '版本',
      'round': '轮次',
      'download': '下载',
    }

    const en = {
      'title': 'AI-trace loop',
      'subtitle': 'detect → prescribe → rewrite → review (with gate) → deliver',
      'panel': 'AI-trace loop',
      'settings': 'Settings',
      'intake': 'Upload',
      'report': 'Report',
      'detect': 'Detect',
      'plan': 'Prescription',
      'polish': 'Rewrite',
      'review': 'Review',
      'gate': 'Gate',
      'deliver': 'Deliver',
      'refresh': 'Refresh',
      'running': 'Running',
      'idle': 'Idle',
      'noData': 'Nothing here yet',
      'noDataHint': 'Finish the previous step first.',
      'load': 'Loading',
      'model': 'Model',
      'root': 'Engine root',
      'python': 'Interpreter',
      'save': 'Save',
      'saved': 'Saved',
      'start': 'Start',
      'stop': 'Stop',
      'tag': 'Version',
      'round': 'Round',
      'download': 'Download',
    }

    const CSS = `
.sop-root {
  display: flex; flex-direction: column; height: 100%; min-height: 0;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
  font-size: 13px; line-height: 1.55;
}
.sop-head {
  display: flex; align-items: center; gap: 12px; padding: 12px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  flex: 0 0 auto;
}
.sop-head-title { font-weight: 600; font-size: 14px; letter-spacing: .2px; }
.sop-head-sub { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.sop-head-spacer { flex: 1 1 auto; }
.sop-body { display: flex; flex: 1 1 auto; min-height: 0; }
.sop-nav {
  width: 168px; flex: 0 0 168px; border-right: 1px solid var(--dsw-alias-border-l1);
  padding: 10px 8px; overflow-y: auto; background: var(--dsw-alias-bg-layer-1);
}
.sop-nav-item {
  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;
  padding: 7px 10px; border-radius: 8px; border: none; background: transparent;
  color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12.5px;
  font-family: inherit;
}
.sop-nav-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.sop-nav-item[data-active="true"] {
  background: var(--dsw-alias-interactive-bg-active); color: var(--dsw-alias-label-primary); font-weight: 600;
}
.sop-nav-index {
  width: 20px; flex: 0 0 20px; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-tertiary); font-size: 11px;
}
.sop-nav-state { margin-left: auto; font-size: 10px; color: var(--dsw-alias-label-tertiary); }
.sop-main { flex: 1 1 auto; min-width: 0; overflow: auto; padding: 18px 22px 40px; }
.sop-page-head { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; flex-wrap: wrap; }
.sop-page-title { font-size: 15px; font-weight: 600; }
.sop-page-hint { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.sop-card {
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2); padding: 14px 16px;
}
.sop-card + .sop-card { margin-top: 12px; }
.sop-card-title { font-size: 12px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-bottom: 10px; letter-spacing: .3px; }
.sop-row { display: flex; gap: 12px; flex-wrap: wrap; }
.sop-col { flex: 1 1 220px; min-width: 180px; }
.sop-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; }
.sop-metric { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px; background: var(--dsw-alias-bg-layer-1); }
.sop-metric-label { font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.sop-metric-value { font-size: 21px; font-weight: 620; font-variant-numeric: tabular-nums; margin-top: 2px; }
.sop-metric-sub { font-size: 11px; color: var(--dsw-alias-label-tertiary); margin-top: 2px; }
.sop-btn {
  display: inline-flex; align-items: center; gap: 6px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-button-elevated-fill);
  color: var(--dsw-alias-label-primary); padding: 6px 12px; font-size: 12.5px;
  font-family: inherit; cursor: pointer; transition: background .12s ease;
}
.sop-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid); }
.sop-btn:disabled { opacity: .45; cursor: not-allowed; }
.sop-btn[data-kind="primary"] {
  background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-on-color); border-color: transparent;
}
.sop-btn[data-kind="primary"]:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.sop-btn[data-kind="ghost"] { background: transparent; border-color: transparent; color: var(--dsw-alias-label-secondary); }
.sop-btn[data-kind="danger"] { color: var(--dsw-alias-state-error-primary); }
.sop-select, .sop-input {
  font-family: inherit; font-size: 12.5px; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px; padding: 5px 8px; min-width: 0;
}
.sop-input { width: 100%; }
.sop-badge {
  display: inline-flex; align-items: center; gap: 4px; border-radius: 999px;
  padding: 1px 8px; font-size: 11px; border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary); white-space: nowrap;
}
.sop-badge[data-tone="high"] { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.sop-badge[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); }
.sop-badge[data-tone="ok"] { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.sop-badge[data-tone="muted"] { color: var(--dsw-alias-label-tertiary); }
.sop-drop {
  border: 1.5px dashed var(--dsw-alias-border-l2); border-radius: 14px; padding: 30px 20px;
  text-align: center; cursor: pointer; transition: border-color .15s, background .15s;
  background: var(--dsw-alias-bg-layer-2);
}
.sop-drop[data-over="true"] { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-interactive-bg-hover); }
.sop-drop-icon { font-size: 26px; line-height: 1; margin-bottom: 8px; color: var(--dsw-alias-brand-primary); }
.sop-drop-main { font-size: 13px; font-weight: 600; }
.sop-drop-sub { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); margin-top: 4px; }
.sop-steps { display: flex; gap: 6px; flex-wrap: wrap; }
.sop-step {
  flex: 1 1 92px; border-radius: 8px; padding: 7px 9px; border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2); font-size: 11px; color: var(--dsw-alias-label-tertiary);
}
.sop-step[data-state="running"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.sop-step[data-state="done"] { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent); color: var(--dsw-alias-state-success-primary); }
.sop-step[data-state="failed"] { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.sop-step-name { font-weight: 600; }
.sop-bar { height: 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); overflow: hidden; }
.sop-bar > i { display: block; height: 100%; border-radius: 999px; background: var(--dsw-alias-brand-primary); transition: width .3s ease; }
.sop-split { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(280px, .85fr); gap: 14px; align-items: start; }
@media (max-width: 1080px) { .sop-split { grid-template-columns: minmax(0, 1fr); } }
.sop-paras {
  max-height: calc(100vh - 250px); overflow: auto; border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px; background: var(--dsw-alias-bg-layer-1);
}
.sop-para {
  padding: 9px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); cursor: pointer;
  border-left: 3px solid transparent;
}
.sop-para:last-child { border-bottom: none; }
.sop-para:hover { background: var(--dsw-alias-interactive-bg-hover); }
.sop-para[data-selected="true"] { background: var(--dsw-alias-interactive-bg-active); }
.sop-para[data-level="3"] { border-left-color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 13%, transparent); }
.sop-para[data-level="2"] { border-left-color: var(--dsw-alias-state-warn-primary); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, transparent); }
.sop-para[data-level="1"] { border-left-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, transparent); }
.sop-para[data-level="0"] { border-left-color: transparent; }
.sop-para[data-protected="true"] { border-left-color: var(--dsw-alias-label-tertiary); opacity: .72; }
.sop-para-head { display: flex; align-items: center; gap: 8px; margin-bottom: 3px; }
.sop-para-id { font-size: 10.5px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.sop-para-score { margin-left: auto; font-size: 11px; font-variant-numeric: tabular-nums; font-weight: 600; }
.sop-para-text { font-size: 12.5px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; }
.sop-para-text mark {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 26%, transparent);
  color: inherit; border-radius: 3px; padding: 0 1px;
}
.sop-detail { position: sticky; top: 0; }
.sop-chan { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; }
.sop-chan-name { width: 74px; flex: 0 0 74px; font-size: 11.5px; color: var(--dsw-alias-label-secondary); }
.sop-chan-bar { flex: 1 1 auto; height: 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3); overflow: hidden; }
.sop-chan-bar > i { display: block; height: 100%; }
.sop-chan-val { width: 46px; flex: 0 0 46px; text-align: right; font-size: 11.5px; font-variant-numeric: tabular-nums; }
.sop-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.sop-table th, .sop-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); vertical-align: top; }
.sop-table th { color: var(--dsw-alias-label-tertiary); font-weight: 600; font-size: 11px; }
.sop-table td.num { font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.sop-diff { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.sop-diff-box {
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 10px 12px;
  background: var(--dsw-alias-bg-layer-2); font-size: 12px; line-height: 1.7;
  max-height: 300px; overflow: auto; white-space: pre-wrap; word-break: break-word;
}
.sop-diff-box[data-side="after"] { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent); }
.sop-diff-label { font-size: 10.5px; color: var(--dsw-alias-label-tertiary); margin-bottom: 4px; }
.sop-live { color: var(--dsw-alias-brand-primary); }
.sop-cursor { display: inline-block; width: 6px; height: 13px; background: var(--dsw-alias-brand-primary); animation: sop-blink 1s steps(2) infinite; vertical-align: text-bottom; }
@keyframes sop-blink { 0%, 50% { opacity: 1; } 50.01%, 100% { opacity: 0; } }
.sop-job-list { display: flex; flex-direction: column; gap: 4px; max-height: 330px; overflow: auto; }
.sop-job-row {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 7px;
  background: var(--dsw-alias-bg-layer-1); font-size: 11.5px;
}
.sop-job-para { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary); }
.sop-job-reason { color: var(--dsw-alias-label-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sop-empty {
  border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; padding: 34px 20px;
  text-align: center; color: var(--dsw-alias-label-tertiary); font-size: 12.5px;
}
.sop-log {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px;
  background: var(--dsw-alias-bg-layer-2); border-radius: 10px; padding: 10px;
  max-height: 220px; overflow: auto; white-space: pre-wrap; color: var(--dsw-alias-label-secondary);
}
.sop-files { display: flex; flex-direction: column; gap: 6px; }
.sop-file {
  display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
}
.sop-file-name { font-size: 12px; }
.sop-file-meta { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.sop-file-spacer { flex: 1 1 auto; }
.sop-tabs { display: flex; gap: 4px; }
.sop-tab {
  border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary);
  border-radius: 7px; padding: 3px 9px; font-size: 11.5px; cursor: pointer; font-family: inherit;
}
.sop-tab[data-active="true"] { background: var(--dsw-alias-interactive-bg-active); color: var(--dsw-alias-label-primary); font-weight: 600; }
.sop-note { font-size: 11.5px; color: var(--dsw-alias-label-tertiary); margin-top: 8px; }
.sop-warn { color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.sop-kv { display: grid; grid-template-columns: 96px 1fr; gap: 4px 10px; font-size: 12px; }
.sop-kv > b { color: var(--dsw-alias-label-tertiary); font-weight: 500; }
.sop-score-ring {
  display: inline-flex; align-items: baseline; gap: 2px; font-variant-numeric: tabular-nums;
}
.sop-chat { display: flex; flex-direction: column; gap: 8px; max-height: 330px; overflow: auto; padding-right: 2px; }
.sop-bubble {
  border-radius: 10px; padding: 8px 10px; font-size: 12px; line-height: 1.7;
  white-space: pre-wrap; word-break: break-word;
}
.sop-bubble[data-role="user"] {
  background: var(--dsw-alias-bg-layer-2); align-self: flex-end; max-width: 92%;
  border: 1px solid var(--dsw-alias-border-l1);
}
.sop-bubble[data-role="assistant"] { background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
.sop-chat-input { display: flex; gap: 6px; margin-top: 8px; }
.sop-chat-input textarea {
  flex: 1 1 auto; min-height: 44px; max-height: 120px; resize: vertical;
  font-family: inherit; font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px; padding: 6px 8px; box-sizing: border-box;
}
.sop-cand {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent);
  border-radius: 10px; padding: 8px 10px; font-size: 12px; line-height: 1.75; white-space: pre-wrap;
}
.sop-lock {
  display: flex; align-items: center; gap: 6px; font-size: 12px;
  color: var(--dsw-alias-label-secondary); cursor: pointer; user-select: none;
}
.sop-diff-del { color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 85%, var(--dsw-alias-label-primary)); text-decoration: line-through; text-decoration-thickness: 1px; opacity: .85; }
.sop-diff-add { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); border-radius: 2px; }
.sop-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.sop-paper-wrap {
  flex: 1 1 auto; min-width: 0; overflow: auto; padding: 6px 18px 40px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent);
  border-radius: 12px; border: 1px solid var(--dsw-alias-border-l1);
}
.sop-paper {
  box-sizing: border-box;
  width: 100%; max-width: 780px; margin: 16px auto; padding: 52px 52px 64px;
  background: var(--dsw-alias-bg-layer-1); border-radius: 3px;
  box-shadow: 0 2px 10px rgba(0, 0, 0, .10), 0 12px 40px rgba(0, 0, 0, .06);
  font-family: "SimSun", "Songti SC", "Source Han Serif SC", Georgia, serif;
  font-size: 15px; line-height: 2.05; color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere; word-break: break-word;
}
.sop-paper-para {
  margin: 0 0 2px; padding: 2px 7px 2px 9px; border-left: 4px solid transparent;
  border-radius: 2px; position: relative; cursor: pointer;
  transition: background .12s ease;
  box-decoration-break: clone; -webkit-box-decoration-break: clone;
}
.sop-paper-para:hover { outline: 1px dashed var(--dsw-alias-border-l2); outline-offset: -1px; }
.sop-paper-para[data-selected="true"] { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.sop-paper-para[data-kind="heading"] {
  font-family: "SimHei", "Heiti SC", "Source Han Sans SC", sans-serif;
  font-weight: 700; font-size: 17px; line-height: 1.6; margin: 26px 0 12px; text-indent: 0;
  border-left-color: transparent !important; background: none !important;
}
.sop-paper-para[data-kind="heading"][data-level="3"] { background: none; }
.sop-paper-para[data-kind="caption"] {
  text-align: center; font-size: 13px; color: var(--dsw-alias-label-secondary); text-indent: 0;
}
.sop-paper-para[data-kind="ref"] {
  font-size: 13px; line-height: 1.8; text-indent: -1.6em; padding-left: 1.6em;
  color: var(--dsw-alias-label-secondary);
}
.sop-paper-para[data-kind="formula"] { text-align: center; font-family: ui-monospace, monospace; }
.sop-paper-para[data-kind="body"] { text-indent: 2em; }
.sop-paper-para[data-inbody="false"] { opacity: .55; }
.sop-paper-para[data-inbody="false"]::after {
  content: '非正文'; position: absolute; right: 2px; top: 2px;
  font-family: system-ui, sans-serif; font-size: 9px; letter-spacing: .5px;
  color: var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-layer-2);
  border-radius: 4px; padding: 0 4px; opacity: .8;
}
.sop-paper-para[data-level="3"] {
  border-left-color: var(--dsw-alias-state-error-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 46%, transparent);
  box-shadow: inset 0 -2.5px 0 color-mix(in srgb, var(--dsw-alias-state-error-primary) 62%, transparent);
}
.sop-paper-para[data-level="2"] {
  border-left-color: var(--dsw-alias-state-warn-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent);
  box-shadow: inset 0 -2px 0 color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, transparent);
}
.sop-paper-para[data-level="1"] {
  border-left-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 20%, transparent);
}
.sop-paper-para[data-rewritten="true"] {
  border-left-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent);
}
.sop-paper-para[data-planned="true"] { border-left-color: var(--dsw-alias-state-warn-primary); }
.sop-paper-para[data-protected="true"] { border-left-color: var(--dsw-alias-label-tertiary); background: var(--dsw-alias-bg-layer-2); }
.sop-paper-figure { margin: 8px 0 14px; text-align: center; }
.sop-paper-figure img { max-width: 100%; height: auto; border-radius: 2px; display: block; margin: 0 auto; }
.sop-paper-figure figcaption { font-size: 12px; color: var(--dsw-alias-label-tertiary); margin-top: 4px; }
.sop-paper-tablewrap { margin: 6px 0 16px; overflow-x: auto; }
.sop-paper-table {
  width: 100%; border-collapse: collapse; font-family: "SimSun", "Songti SC", serif;
  font-size: 12.5px; line-height: 1.65; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1);
}
.sop-paper-table th, .sop-paper-table td {
  border: 1px solid var(--dsw-alias-border-l2); padding: 4px 8px; text-align: left; vertical-align: top;
  word-break: break-word;
}
.sop-paper-table th {
  background: var(--dsw-alias-bg-layer-2); font-family: "SimHei", "Heiti SC", sans-serif;
  font-weight: 700; white-space: nowrap;
}
.sop-paper-table tbody tr:nth-child(even) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 45%, transparent); }
.sop-paper-para ins {
  text-decoration: underline;
  text-decoration-thickness: 1.5px;
  text-decoration-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 75%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
  border-radius: 2px;
}
.sop-paper-para mark {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent);
  color: inherit; border-radius: 2px; padding: 0 1px;
}
.sop-paper-badge {
  position: absolute; right: 2px; top: 1px; font-family: system-ui, sans-serif;
  font-size: 10px; font-variant-numeric: tabular-nums; letter-spacing: .2px;
  padding: 0 5px; border-radius: 4px; pointer-events: none;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary);
  border: 1px solid var(--dsw-alias-border-l1); opacity: 0;
  transition: opacity .12s ease;
}
.sop-paper-para:hover .sop-paper-badge, .sop-paper-para[data-selected="true"] .sop-paper-badge { opacity: 1; }
.sop-paper-note {
  display: inline-flex; gap: 4px; flex-wrap: wrap; margin-left: 8px; vertical-align: middle;
  font-family: system-ui, sans-serif; text-indent: 0;
}
.sop-paper-note .sop-badge { font-size: 10px; padding: 0 5px; }
.sop-paper-cursor { display: inline-block; width: 6px; height: 15px; background: var(--dsw-alias-brand-primary); animation: sop-blink 1s steps(2) infinite; vertical-align: text-bottom; }
.sop-paper-empty { color: var(--dsw-alias-label-tertiary); font-family: system-ui, sans-serif; font-size: 13px; text-align: center; padding: 60px 0; }
.sop-side {
  width: 330px; flex: 0 0 330px; min-width: 0; overflow: auto;
  max-height: calc(100vh - 210px); position: sticky; top: 0;
}
.sop-doc-layout { display: flex; gap: 14px; align-items: flex-start; }
@media (max-width: 1200px) { .sop-doc-layout { flex-direction: column; } .sop-side { width: 100%; flex: 1 1 auto; position: static; max-height: none; } }
/* Fixed columns: the paper scrolls on its own, the console column keeps its own
   scroll and pins the chat dock, so scrolling the document never hides the model. */
.sop-main[data-scroll="off"] { overflow: hidden; display: flex; flex-direction: column; padding-bottom: 12px; }
.sop-main[data-scroll="off"] > .sop-page { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.sop-doc-layout[data-fixed] { flex: 1 1 auto; min-height: 0; height: auto; align-items: stretch; flex-direction: row; }
.sop-doc-layout[data-fixed] > .sop-paper-wrap { min-height: 0; flex: 1 1 auto; overflow-y: auto; }
.sop-doc-layout[data-fixed] > .sop-side {
  position: static; max-height: none; height: auto; min-height: 0;
  width: 392px; flex: 0 0 392px;
}
.sop-doc-layout[data-fixed] > .sop-side[data-wide="true"] { width: 470px; flex: 0 0 470px; }
.sop-doc-layout[data-fixed="split"] > .sop-side { display: flex; flex-direction: column; overflow: hidden; }
.sop-doc-layout[data-fixed="scroll"] > .sop-side { overflow-y: auto; }
.sop-side-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-right: 2px; }
.sop-console { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.sop-console-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding-right: 2px; }
@media (max-width: 980px) {
  .sop-doc-layout[data-fixed] { flex-direction: column; }
  .sop-doc-layout[data-fixed] > .sop-side,
  .sop-doc-layout[data-fixed] > .sop-side[data-wide="true"] { width: 100%; flex: 1 1 260px; }
}
.sop-paper-para[data-editable="true"] { cursor: text; }
.sop-paper-para[data-editable="true"]:hover { outline: 1px dashed color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent); outline-offset: -1px; }
.sop-paper-para[data-editable="true"]:focus {
  outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-1));
}
.sop-paper-para[data-picked="true"] { box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary); }
.sop-paper-para[data-manual="true"] {
  border-left-color: var(--dsw-alias-state-success-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
}
.sop-paper-para[data-manual="true"]::before {
  content: '手改'; position: absolute; left: 2px; top: -9px;
  font-family: system-ui, sans-serif; font-size: 9px; letter-spacing: .4px;
  color: var(--dsw-alias-state-success-primary); background: var(--dsw-alias-bg-layer-1);
  border-radius: 4px; padding: 0 3px;
}
.sop-preview {
  display: block; margin-top: 4px; padding: 4px 8px; border-radius: 6px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent);
  border: 1px dashed color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
  font-size: 14px; line-height: 1.95;
}
.sop-preview-label {
  display: block; font-family: system-ui, sans-serif; font-size: 9.5px; letter-spacing: .5px;
  color: var(--dsw-alias-brand-primary); margin-bottom: 2px;
}
.sop-crumbs { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; font-size: 11.5px; margin-bottom: 8px; }
.sop-crumbs-label { color: var(--dsw-alias-label-tertiary); margin-right: 2px; }
.sop-crumb {
  padding: 1px 7px; border-radius: 6px; cursor: pointer; font-family: inherit; font-size: 11.5px;
  background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
}
.sop-crumb:hover { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent); }
.sop-crumb[data-active="true"] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
  color: var(--dsw-alias-label-primary); font-weight: 600;
}
.sop-crumb[data-disabled="true"] { opacity: .42; cursor: not-allowed; text-decoration: line-through; }
.sop-crumb-sep { color: var(--dsw-alias-label-tertiary); font-size: 10px; }
.sop-cand-cols { display: grid; grid-template-columns: 1fr; gap: 8px; }
.sop-cand-col {
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 7px 9px;
  font-size: 12px; line-height: 1.8; max-height: 240px; overflow: auto; white-space: pre-wrap;
  background: var(--dsw-alias-bg-layer-1);
}
.sop-cand-col[data-side="after"] { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 42%, transparent); }
.sop-queue { display: flex; flex-direction: column; gap: 2px; max-height: 190px; overflow: auto; }
.sop-queue-row {
  display: flex; gap: 6px; align-items: center; font-size: 11px; padding: 2px 4px;
  border-radius: 5px; cursor: pointer; border: none; background: none; text-align: left;
  font-family: inherit; color: var(--dsw-alias-label-secondary);
}
.sop-queue-row:hover { background: var(--dsw-alias-bg-layer-2); }
.sop-queue-row[data-status="applied"] { color: var(--dsw-alias-state-success-primary); }
.sop-queue-row[data-status="skipped"] { color: var(--dsw-alias-label-tertiary); text-decoration: line-through; }
.sop-queue-row[data-status="error"] { color: var(--dsw-alias-state-error-primary); }
.sop-queue-row[data-status="current"] { color: var(--dsw-alias-label-primary); font-weight: 600; }
.sop-progress { height: 5px; border-radius: 3px; background: var(--dsw-alias-border-l1); overflow: hidden; }
.sop-progress i { display: block; height: 100%; background: var(--dsw-alias-brand-primary); transition: width .25s ease; }
.sop-console-actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.sop-chip-hint { font-size: 10.5px; color: var(--dsw-alias-label-tertiary); line-height: 1.5; }
.sop-check-row { display: flex; gap: 8px; align-items: center; padding: 3px 0; font-size: 12px; }
.sop-check-row b { width: 132px; flex: 0 0 132px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.sop-review-item { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 6px 8px; margin-bottom: 6px; }
.sop-review-item[data-selected="true"] { border-color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent); }
.sop-side[data-wide="true"] { width: 476px; flex: 0 0 476px; }
@media (max-width: 1440px) { .sop-side[data-wide="true"] { width: 100%; flex: 1 1 auto; position: static; max-height: none; } }
.sop-chat-dock { flex: 0 0 auto; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); }
.sop-chat-dock .sop-chat { max-height: 168px; }
/* Collapsible step rail: the harness sidebar owns the window, so the plugin's own
   rail starts as icons and gives the column back to the paper. */
.sop-nav { transition: width .15s ease, padding .15s ease; }
.sop-nav[data-collapsed="true"] { width: 50px; flex: 0 0 50px; padding: 8px 4px; box-sizing: border-box; }
.sop-nav[data-collapsed="true"] .sop-nav-label, .sop-nav[data-collapsed="true"] .sop-nav-state { display: none; }
.sop-nav[data-collapsed="true"] .sop-nav-item { justify-content: center; padding: 7px 0; }
.sop-nav[data-collapsed="true"] .sop-nav-index { width: auto; flex: 0 0 auto; font-size: 12px; }
.sop-nav-toggle {
  display: flex; align-items: center; justify-content: center; gap: 4px; width: 100%;
  margin-bottom: 6px; padding: 4px 6px; border-radius: 7px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l1); background: transparent;
  color: var(--dsw-alias-label-tertiary); font-family: inherit; font-size: 11px;
}
.sop-nav-toggle:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
/* Context-loading stage: what this rewrite is about to carry into the model. */
.sop-ctx { margin-top: 10px; border-top: 1px dashed var(--dsw-alias-border-l1); padding-top: 8px; }
.sop-ctx-head { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.sop-ctx-step {
  font-size: 11px; font-weight: 600; color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent);
  border-radius: 6px; padding: 1px 7px;
}
.sop-ctx-line { font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.sop-ctx-body { margin-top: 6px; display: flex; gap: 4px; flex-wrap: wrap; }
.sop-ctx-chip {
  font-size: 10.5px; border-radius: 6px; padding: 1px 6px;
  border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-1); max-width: 100%;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.sop-ctx-chip[data-tone="file"] { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent); color: var(--dsw-alias-state-success-primary); }
.sop-ctx-chip[data-tone="warn"] { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); color: var(--dsw-alias-state-warn-primary); }
.sop-ctx-note { font-size: 10.5px; color: var(--dsw-alias-label-tertiary); margin-top: 4px; line-height: 1.5; }
.sop-instr { margin-top: 6px; }
.sop-queue-wrap > summary::-webkit-details-marker { display: none; }
.sop-queue-wrap > summary:hover { color: var(--dsw-alias-label-primary); }
/* Multi-select: a checkbox gutter on the paper plus a cart that lists the picks. */
.sop-paper-para[data-pickmode="true"] { padding-left: 30px; }
.sop-pick-box {
  position: absolute; left: 7px; top: 6px; width: 14px; height: 14px;
  margin: 0; cursor: pointer; accent-color: var(--dsw-alias-brand-primary);
}
.sop-cart {
  position: sticky; bottom: 10px; z-index: 6; width: fit-content;
  display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
  margin: 8px 4px 0 auto; pointer-events: none;
}
.sop-cart > * { pointer-events: auto; }
.sop-cart-ball {
  display: inline-flex; align-items: center; gap: 6px; padding: 8px 13px; border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent);
  background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-on-color);
  font-family: inherit; font-size: 12px; font-weight: 600; cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, .22);
}
.sop-cart-ball[data-empty="true"] { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); border-color: var(--dsw-alias-border-l1); }
.sop-cart-panel {
  width: 288px; max-height: 320px; overflow-y: auto; border-radius: 12px; padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 10px 30px rgba(0, 0, 0, .28);
}
.sop-cart-title { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-bottom: 6px; }
.sop-cart-item { display: flex; gap: 6px; align-items: center; font-size: 11px; padding: 2px 0; color: var(--dsw-alias-label-secondary); }
.sop-cart-item b { font-family: ui-monospace, monospace; font-size: 10.5px; color: var(--dsw-alias-label-primary); }
.sop-cart-item span { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sop-cart-add { display: flex; gap: 4px; margin-top: 8px; }
.sop-cart-add input {
  width: 100%; font-family: inherit; font-size: 11px; padding: 3px 6px; border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
}
.sop-cart-hint { font-size: 10px; color: var(--dsw-alias-label-tertiary); margin-top: 4px; line-height: 1.5; }
/* Dialogue-first column: one thin bar, then the conversation owns the height. */
.sop-toolbar {
  flex: 0 0 auto; display: flex; gap: 5px; align-items: center; flex-wrap: wrap;
  padding: 0 0 6px; border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.sop-toolbar-skill { max-width: 158px; padding: 2px 4px; font-size: 11px; }
.sop-menu-btn {
  display: inline-flex; align-items: center; gap: 5px; max-width: 230px;
  padding: 3px 9px; font-size: 11px; border-radius: 7px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-l1, transparent); color: inherit;
}
.sop-menu-btn:hover { border-color: var(--dsw-alias-brand-primary); }
.sop-menu-btn[data-open="true"] { border-color: var(--dsw-alias-brand-primary); }
.sop-menu-btn-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sop-menu-mask {
  position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center;
  background: color-mix(in srgb, #000 32%, transparent);
}
.sop-menu {
  width: min(760px, 92vw); max-height: 84vh; overflow: auto; border-radius: 12px;
  background: var(--dsw-alias-bg-l1, #fff); color: var(--dsw-alias-label-primary, #111);
  border: 1px solid var(--dsw-alias-border-l1); box-shadow: 0 18px 48px rgba(0,0,0,.28);
  padding: 14px 16px 12px;
}
.sop-menu-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 10px; }
.sop-menu-title { font-size: 14px; font-weight: 600; }
.sop-menu-sub { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.sop-menu-course { border-top: 1px dashed var(--dsw-alias-border-l1); padding: 9px 0 4px; }
.sop-menu-course-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 6px; }
.sop-menu-course-name { font-size: 12px; font-weight: 600; }
.sop-menu-course-hint { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.sop-menu-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px; }
.sop-menu-item {
  display: flex; gap: 7px; align-items: flex-start; padding: 6px 8px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1); cursor: pointer; font-size: 11px; line-height: 1.45;
}
.sop-menu-item[data-on="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent);
}
.sop-menu-item input { margin-top: 2px; }
.sop-menu-item-name { font-weight: 600; }
.sop-menu-item-note { color: var(--dsw-alias-label-secondary); }
.sop-menu-combos { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.sop-menu-combo {
  font-size: 11px; padding: 4px 9px; border-radius: 999px; cursor: pointer;
  border: 1px dashed var(--dsw-alias-border-l1); background: transparent; color: inherit;
}
.sop-menu-combo[data-on="true"] { border-style: solid; border-color: var(--dsw-alias-brand-primary); }
.sop-menu-reason {
  margin-top: 8px; font-size: 11px; line-height: 1.5; padding: 7px 9px; border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
}
.sop-menu-foot { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.sop-menu-foot-spacer { flex: 1; }
.sop-menu-primary {
  padding: 6px 16px; border-radius: 8px; cursor: pointer; font-size: 12px; font-weight: 600;
  border: 1px solid var(--dsw-alias-brand-primary);
  background: var(--dsw-alias-brand-primary); color: #fff;
}
.sop-menu-ghost {
  padding: 6px 12px; border-radius: 8px; cursor: pointer; font-size: 12px;
  border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: inherit;
}
.sop-toolbar-method { max-width: 98px; padding: 2px 4px; font-size: 11px; }
.sop-toolbar-scope { display: inline-flex; border: 1px solid var(--dsw-alias-border-l1); border-radius: 7px; overflow: hidden; }
.sop-toolbar-scope .sop-pill { border: none; border-radius: 0; }
.sop-pill {
  font-family: inherit; font-size: 11px; padding: 3px 8px; cursor: pointer; border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l1); background: transparent;
  color: var(--dsw-alias-label-secondary); white-space: nowrap;
}
.sop-pill:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.sop-pill[data-active="true"] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent);
  color: var(--dsw-alias-label-primary); font-weight: 600;
}
.sop-sheet {
  flex: 0 0 auto; margin-top: 6px; padding: 8px 10px; max-height: 42%; overflow-y: auto;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
}
.sop-conv { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; margin-top: 8px; }
.sop-conv-stream {
  flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column;
  gap: 8px; padding: 2px 2px 2px 0;
}
.sop-conv-empty { margin: auto; text-align: center; padding: 18px 8px; color: var(--dsw-alias-label-tertiary); }
.sop-conv-hero { font-size: 13.5px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-bottom: 8px; }
.sop-conv-hint { font-size: 11.5px; line-height: 1.9; white-space: pre-line; }
.sop-bubble-cand { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 40%, transparent); }
.sop-cand-head { display: flex; gap: 5px; align-items: center; flex-wrap: wrap; margin-bottom: 6px; }
.sop-cand-head b { font-size: 11.5px; }
.sop-compose { flex: 0 0 auto; display: flex; gap: 6px; align-items: flex-end; margin-top: 8px; }
.sop-compose textarea {
  flex: 1 1 auto; min-height: 46px; max-height: 130px; resize: vertical;
  font-family: inherit; font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px; padding: 7px 9px; box-sizing: border-box;
}
.sop-compose-actions { display: flex; flex-direction: column; gap: 6px; }
.sop-quick { flex: 0 0 auto; display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 6px; order: 2; }
/* The input is the last thing in the column: stream, quick actions, then compose. */
.sop-conv-stream { order: 1; }
.sop-compose { order: 3; }
`

    const STEPS = [
      { key: 'intake', index: '00', label: '上传' },
      { key: 'report', index: '01', label: '报告' },
      { key: 'detect', index: '02', label: '检测与修改' },
      { key: 'review', index: '03', label: '复核与门禁' },
      { key: 'deliver', index: '04', label: '交付' },
    ]

    /** Engine step keys as `00_config/state.json` records them. */
    const STATE_STEPS = ['step0', 'step1', 'step2', 'step3', 'step4', 'step5']

    /* ---------------------------------------------------------------- helpers */

    function pct(value, digits) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return '—'
      return `${(numeric * 100).toFixed(digits === undefined ? 1 : digits)}%`
    }

    function fixed(value, digits) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return '—'
      return numeric.toFixed(digits === undefined ? 3 : digits)
    }

    function fmtBytes(bytes) {
      const numeric = Number(bytes)
      if (!Number.isFinite(numeric) || numeric <= 0) return '—'
      if (numeric < 1024) return `${numeric} B`
      if (numeric < 1024 * 1024) return `${(numeric / 1024).toFixed(1)} KB`
      return `${(numeric / 1048576).toFixed(2)} MB`
    }

    function fmtWhen(value) {
      if (typeof value !== 'string' || value.length === 0) return '—'
      return value.replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '')
    }

    function toneOfBand(band) {
      if (band === '高风险') return 'high'
      if (band === '灰区') return 'warn'
      if (band === '低' || band === '人类') return 'ok'
      return 'muted'
    }

    function toneOfState(state) {
      if (state === 'VERIFIED') return 'ok'
      if (state === 'AUTHOR_INPUT_NEEDED') return 'warn'
      if (state === 'UNVERIFIED') return 'high'
      return 'muted'
    }

    function riskColor(value) {
      const numeric = Number(value)
      if (!Number.isFinite(numeric)) return 'var(--dsw-alias-label-tertiary)'
      if (numeric >= 0.55) return 'var(--dsw-alias-state-error-primary)'
      if (numeric >= 0.34) return 'var(--dsw-alias-state-warn-primary)'
      return 'var(--dsw-alias-state-success-primary)'
    }

    function apiPath(base, suffix) {
      return `${base}${suffix}`
    }

    async function getJson(url) {
      const response = await fetch(url, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok) {
        throw new Error(payload?.error ?? `HTTP ${response.status}`)
      }
      return payload
    }

    async function postJson(url, body) {
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok) throw new Error(payload?.error ?? `HTTP ${response.status}`)
      return payload
    }

    function fileUrl(base, rel, inline) {
      return `${base}/file?rel=${encodeURIComponent(rel)}${inline === true ? '&inline=1' : ''}`
    }

    /* ----------------------------------------------------------- primitives */

    function Badge(props) {
      return e('span', { className: 'sop-badge', 'data-tone': props.tone ?? 'muted' }, props.children)
    }

    function Card(props) {
      return e(
        'section',
        { className: 'sop-card', style: props.style },
        props.title === undefined ? null : e('div', { className: 'sop-card-title' }, props.title),
        props.children,
      )
    }

    function Metric(props) {
      return e(
        'div',
        { className: 'sop-metric' },
        e('div', { className: 'sop-metric-label' }, props.label),
        e('div', { className: 'sop-metric-value', style: { color: props.color } }, props.value),
        props.sub === undefined ? null : e('div', { className: 'sop-metric-sub' }, props.sub),
      )
    }

    function Bar(props) {
      const ratio = Math.max(0, Math.min(1, Number(props.value) || 0))
      return e(
        'div',
        { className: 'sop-chan-bar', style: props.height === undefined ? undefined : { height: props.height } },
        e('i', { style: { width: `${ratio * 100}%`, background: props.color ?? 'var(--dsw-alias-brand-primary)' } }),
      )
    }

    function Button(props) {
      return e(
        'button',
        {
          className: 'sop-btn',
          'data-kind': props.kind,
          disabled: props.disabled === true,
          onClick: props.onClick,
          title: props.title,
          type: 'button',
        },
        props.children,
      )
    }

    function Empty(props) {
      return e(
        'div',
        { className: 'sop-empty' },
        e('div', null, props.title ?? '这一步还没有产物'),
        props.hint === undefined ? null : e('div', { className: 'sop-note' }, props.hint),
        props.action === undefined ? null : e('div', { style: { marginTop: 12 } }, props.action),
      )
    }

    function Tabs(props) {
      return e(
        'div',
        { className: 'sop-tabs' },
        props.items.map((item) => e(
          'button',
          {
            key: item.value,
            type: 'button',
            className: 'sop-tab',
            'data-active': String(item.value === props.value),
            onClick: () => props.onChange(item.value),
          },
          item.label,
        )),
      )
    }

    function Chan(props) {
      return e(
        'div',
        { className: 'sop-chan' },
        e('div', { className: 'sop-chan-name' }, props.name),
        e(
          'div',
          { className: 'sop-chan-bar' },
          e('i', { style: { width: `${Math.max(0, Math.min(1, Number(props.value) || 0)) * 100}%`, background: props.color ?? riskColor(props.value) } }),
        ),
        e('div', { className: 'sop-chan-val' }, fixed(props.value)),
      )
    }

    function Spinner(props) {
      return e(
        'span',
        {
          style: {
            display: 'inline-block', width: 10, height: 10, borderRadius: '50%',
            border: '1.5px solid currentColor', borderTopColor: 'transparent',
            animation: 'sop-spin .8s linear infinite', marginRight: props.margin === undefined ? 0 : props.margin,
          },
        },
      )
    }

    /** One inline spinner keyframe, injected once by the shell. */
    const SPIN_CSS = '@keyframes sop-spin{to{transform:rotate(360deg)}}'

    /* -------------------------------------------------------------- data hooks */

    /**
     * Poll one endpoint on an interval until `enabled` turns false.
     * @returns {{ data: any, error: string, loading: boolean, reload: Function }}
     */
    function usePoll(url, intervalMs, enabled) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [loading, setLoading] = useState(true)
      const generation = useRef(0)

      const load = useCallback(async () => {
        const mine = ++generation.current
        try {
          const payload = await getJson(url)
          if (mine !== generation.current) return
          setData(payload)
          setError('')
        } catch (failure) {
          if (mine !== generation.current) return
          setError(failure?.message ?? String(failure))
        } finally {
          if (mine === generation.current) setLoading(false)
        }
      }, [url])

      useEffect(() => {
        setLoading(true)
        void load()
        if (enabled === false) return undefined
        const timer = setInterval(() => { void load() }, intervalMs ?? 5000)
        return () => clearInterval(timer)
      }, [load, intervalMs, enabled])

      return { data, error, loading, reload: load }
    }

    /* ------------------------------------------------------------------ pages */

    /**
     * First-install guard on the 首页.
     *
     * A fresh clone has the code but no models and possibly no 64-bit Python, so
     * this card lists every piece the engine needs (engine entry, interpreter,
     * python deps, three detector models, config, skills) and can fetch the missing
     * weights from a domestic mirror in one click.
     */
    function EnvCard(props) {
      const { base } = props
      const poll = usePoll(`${base}/env/integrity`, 12000, true)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [job, setJob] = useState(null)
      const [watching, setWatching] = useState(false)
      const data = poll.data
      const checks = Array.isArray(data?.checks) ? data.checks : []
      const models = Array.isArray(data?.models) ? data.models : []
      const hints = Array.isArray(data?.hints) ? data.hints : []
      const running = busy.length > 0 || (job?.running ?? data?.bootstrap?.running) === true

      // While a first-install job runs, poll its own endpoint (1.5 s) instead of
      // waiting for the 12 s integrity cycle.
      useEffect(() => {
        if (!watching) return undefined
        let stopped = false
        const tick = async () => {
          try {
            const response = await fetch(apiPath(base, '/env/bootstrap'))
            const payload = await response.json()
            if (stopped) return
            const next = payload?.bootstrap ?? null
            setJob(next)
            if (next?.running !== true) {
              setWatching(false)
              void poll.reload()
            }
          } catch {
            /* keep the timer alive; the next tick retries */
          }
        }
        void tick()
        const timer = setInterval(() => { void tick() }, 1500)
        return () => { stopped = true; clearInterval(timer) }
      }, [base, watching])

      const start = useCallback(async (body) => {
        setError('')
        setBusy(body.deps === true ? 'deps' : 'models')
        try {
          const payload = await postJson(apiPath(base, '/env/bootstrap'), body)
          setJob(payload?.bootstrap ?? null)
          setWatching(true)
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        } finally {
          setBusy('')
        }
      }, [base])

      const checkRows = []
      for (const check of checks) {
        const tone = check.state === 'ok' ? 'ok' : check.state === 'warn' ? 'warn' : 'high'
        checkRows.push(e('b', { key: `${check.id}-k` }, check.label))
        checkRows.push(e(
          'span',
          { key: `${check.id}-v`, title: check.detail, style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          e(Badge, { tone }, check.state === 'ok' ? '就绪' : check.state === 'warn' ? '降级' : '缺失'),
          e('span', { className: 'sop-mono', style: { fontSize: 11, wordBreak: 'break-all' } }, check.detail ?? ''),
        ))
      }

      const modelRows = models.map((model) => e(
        'div',
        { key: model.key, className: 'sop-row', style: { alignItems: 'center', gap: 8 } },
        e(Badge, { tone: model.ready ? 'ok' : 'high' }, model.key.toUpperCase()),
        e('span', { style: { fontSize: 12 } }, model.label),
        e('span', { className: 'sop-note', style: { fontSize: 11 } }, model.ready ? `${model.mb} MB` : `缺失 · 约 ${model.approxGb} GB`),
      ))

      const progress = job ?? data?.bootstrap ?? null
      const lines = Array.isArray(progress?.lines) ? progress.lines : []

      return e(
        Card,
        { title: '环境完整性 · 首装引导', style: { marginTop: 12 } },
        e(
          'div',
          { className: 'sop-row', style: { alignItems: 'center' } },
          e(Badge, { tone: data?.ok === true ? 'ok' : 'warn' }, data?.ok === true ? '环境完整' : '待补齐'),
          e(Badge, { tone: 'muted' }, data?.python ?? '解析解释器…'),
          e('div', { className: 'sop-head-spacer', style: { flex: 1 } }),
          e(Button, { kind: 'ghost', onClick: () => { void poll.reload() } }, '重新体检'),
        ),
        poll.loading && data === null ? e('div', { className: 'sop-note', style: { marginTop: 8 } }, '体检中…') : null,
        data !== null && checks.length > 0 ? e('div', { className: 'sop-kv', style: { marginTop: 10 } }, checkRows) : null,
        modelRows.length > 0 ? e('div', { style: { marginTop: 10, display: 'grid', gap: 6 } }, modelRows) : null,
        e(
          'div',
          { style: { marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
          e(Button, {
            kind: data?.ok === true ? 'ghost' : 'primary',
            disabled: running,
            onClick: () => { void start({ models: true }) },
          }, busy === 'models' ? '启动中…' : (data?.ok === true ? '补装缺失模型' : '下载缺失模型（国内镜像）')),
          e(Button, {
            disabled: running,
            onClick: () => { void start({ deps: true }) },
            title: '从清华 PyPI 源安装 engine/requirements.txt',
          }, busy === 'deps' ? '启动中…' : '安装 Python 依赖'),
          progress?.running === true ? e(Badge, { tone: 'warn' }, `运行中：${progress.step ?? progress.kind ?? ''}`) : null,
        ),
        hints.length > 0
          ? e('div', { className: 'sop-note', style: { marginTop: 8 } }, hints.map((hint, index) => `${index + 1}. ${hint}`).join('  '))
          : null,
        lines.length > 0
          ? e(
            'pre',
            { style: { marginTop: 8, maxHeight: 168, overflow: 'auto', fontSize: 11, lineHeight: 1.55, padding: 8, borderRadius: 6, background: 'var(--dsw-alias-fill-quaternary)' } },
            lines.join('\n'),
          )
          : null,
        error.length > 0 ? e('div', { className: 'sop-warn', style: { marginTop: 8 } }, error) : null,
      )
    }

    /** Page 00: upload the article and fetch its report. */
    function IntakePage(props) {
      const { base, snapshot, models, onRefresh, navigate } = props
      const [over, setOver] = useState(false)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const input = snapshot?.input ?? {}
      const pipeline = snapshot?.pipeline ?? {}
      const engineState = snapshot?.engineState ?? {}
      const hasReport = (snapshot?.tags ?? []).length > 0
      const reportTag = hasReport ? snapshot.tags[snapshot.tags.length - 1] : null

      const seal = useCallback(async (file) => {
        setError('')
        setNotice('')
        if (file === undefined || file === null) return
        setBusy('seal')
        try {
          const bytes = await file.arrayBuffer()
          let binary = ''
          const view = new Uint8Array(bytes)
          const chunk = 0x8000
          for (let offset = 0; offset < view.length; offset += chunk) {
            binary += String.fromCharCode.apply(null, view.subarray(offset, offset + chunk))
          }
          const payload = await postJson(apiPath(base, '/upload'), { name: file.name, b64: btoa(binary) })
          setNotice(`已封存：${payload.input?.filename ?? file.name}`)
          await onRefresh()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        } finally {
          setBusy('')
        }
      }, [base, onRefresh])

      const start = useCallback(async (body, label) => {
        setError('')
        setNotice('')
        setBusy(label)
        try {
          await postJson(apiPath(base, '/run'), body)
          setNotice('已启动，进度会实时出现在下方与各步骤页面')
          await onRefresh()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        } finally {
          setBusy('')
        }
      }, [base, onRefresh])

      const stop = useCallback(async () => {
        try {
          await postJson(apiPath(base, '/stop'), {})
          setNotice('已请求停止')
          await onRefresh()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        }
      }, [base, onRefresh])

      const onDrop = useCallback((event) => {
        event.preventDefault()
        setOver(false)
        const file = event.dataTransfer?.files?.[0]
        void seal(file)
      }, [seal])

      const busySeal = busy === 'seal'
      const running = pipeline.running === true

      const stateChips = STATE_STEPS.map((key, index) => {
        const stage = engineState.stages?.[key] ?? null
        const status = stage?.status ?? null
        return e(
          'div',
          {
            key,
            className: 'sop-step',
            'data-state': status === 'done' ? 'done' : status === 'running' ? 'running' : status === 'failed' ? 'failed' : 'idle',
          },
          e('div', { className: 'sop-step-name' }, `Step ${index} · ${['预处理', '检测', '处方', '改写', '复核', '出稿'][index]}`),
          e('div', null, status === 'done' ? '完成' : status === 'running' ? '进行中' : status === 'failed' ? '失败' : '未开始'),
        )
      })

      return e(
        'div',
        null,
        e(
          'div',
          { className: 'sop-page-head' },
          e('div', { className: 'sop-page-title' }, '上传文章 · 获取报告'),
          e('div', { className: 'sop-page-hint' }, '把论文拖进来封存，然后一键跑检测与报告'),
          e('div', { className: 'sop-head-spacer' }),
          running ? e(Badge, { tone: 'warn' }, '引擎运行中') : null,
          e(Button, { kind: 'ghost', onClick: onRefresh }, '刷新'),
        ),
        e(EnvCard, { base }),
        e(
          'div',
          { className: 'sop-split' },
          e(
            'div',
            null,
            e(
              'div',
              {
                className: 'sop-drop',
                'data-over': String(over),
                onClick: () => {
                  const picker = document.createElement('input')
                  picker.type = 'file'
                  picker.accept = '.docx,.md,.txt'
                  picker.onchange = () => { void seal(picker.files?.[0]) }
                  picker.click()
                },
                onDragOver: (event) => { event.preventDefault(); setOver(true) },
                onDragLeave: () => setOver(false),
                onDrop,
              },
              e('div', { className: 'sop-drop-icon' }, '⇪'),
              e('div', { className: 'sop-drop-main' }, busySeal ? '封存中…' : '拖拽论文到这里，或点击选择文件'),
              e('div', { className: 'sop-drop-sub' }, '支持 .docx / .md / .txt，≤ 8 MB；md 与 txt 会先转成 Word 再进流程'),
            ),
            e(
              Card,
              { title: '输入档案', style: { marginTop: 12 } },
              input.present !== true
                ? e(Empty, { title: '还没有封存输入', hint: '封存后这里会显示文件名、字数、段数与 sha256' })
                : e(
                  'div',
                  { className: 'sop-kv' },
                  e('b', null, '文件'),
                  e('span', null, input.filename ?? input.source_name ?? '—'),
                  e('b', null, '字数 / 段数'),
                  e('span', null, `${input.chars ?? '—'} 字 · ${input.paragraphs ?? '—'} 段`),
                  e('b', null, '正文段'),
                  e('span', null, `${input.paragraphsBody ?? '—'} 段`),
                  e('b', null, 'sha256'),
                  e('span', { className: 'sop-mono' }, String(input.sha256 ?? '').slice(0, 16) || '—'),
                  e('b', null, '封存时间'),
                  e('span', null, fmtWhen(input.uploaded_at)),
                  e('b', null, '来源'),
                  e('span', null, input.original ?? input.stored ?? '—'),
                ),
            ),
            e(
              Card,
              { title: '下一步', style: { marginTop: 12 } },
              e(
                'div',
                { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
                e(Button, {
                  kind: 'primary',
                  disabled: input.present !== true || running,
                  onClick: () => { void start({ mode: 'auto', fresh: true }, 'run') },
                }, busy === 'run' ? '启动中…' : '跑检测 + 报告'),
                e(Button, {
                  disabled: input.present !== true || running,
                  onClick: () => { void start({ mode: 'manual', fresh: true }, 'run-manual') },
                  title: '只跑确定性步骤，改写留给你在「修改」页用模型做',
                }, '只跑到处方（改写留给 AI）'),
                running ? e(Button, { kind: 'danger', onClick: () => { void stop() } }, '停止') : null,
                hasReport ? e(Button, { onClick: () => navigate('report', { tag: reportTag }) }, '查看报告') : null,
              ),
              e(
                'div',
                { className: 'sop-note' },
                '「跑检测 + 报告」走确定性 auto 全流程；「只跑到处方」在 Step 3 停下，改由「修改」页的模型逐段改写。',
              ),
            ),
            error.length > 0 ? e('div', { className: 'sop-warn', style: { marginTop: 10 } }, error) : null,
            notice.length > 0 ? e('div', { className: 'sop-note', style: { color: 'var(--dsw-alias-state-success-primary)' } }, notice) : null,
          ),
          e(
            'div',
            null,
            e(
              Card,
              { title: '运行状态' },
              e(
                'div',
                { className: 'sop-metrics' },
                e(Metric, { label: '状态', value: engineState.status ?? '未开始' }),
                e(Metric, { label: '进度', value: `${engineState.progress ?? 0}%` }),
                e(Metric, { label: '当前步', value: engineState.current_step ?? '—' }),
                e(Metric, { label: '轮次', value: `${engineState.current_round ?? 0} / ${engineState.max_rounds ?? 3}` }),
              ),
              e('div', { className: 'sop-bar', style: { marginTop: 12 } }, e('i', { style: { width: `${Number(engineState.progress ?? 0)}%` } })),
              e('div', { className: 'sop-note' }, engineState.message ?? '等待启动'),
              e('div', { className: 'sop-steps', style: { marginTop: 12 } }, stateChips),
            ),
            e(
              Card,
              { title: '报告速览', style: { marginTop: 12 } },
              hasReport
                ? e(
                  'div',
                  null,
                  e(
                    'div',
                    { className: 'sop-row' },
                    e(Badge, { tone: 'ok' }, `${snapshot.tags.length} 个版本`),
                    e(Badge, { tone: 'muted' }, `最新 ${reportTag}`),
                    e(Badge, { tone: 'muted' }, `${(snapshot.rounds?.rounds ?? []).length} 轮`),
                  ),
                  e(
                    'div',
                    { style: { marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' } },
                    e(Button, { onClick: () => navigate('detect', { tag: reportTag }) }, '逐段检测结果'),
                    e(Button, { onClick: () => navigate('deliver') }, '交付物'),
                  ),
                )
                : e(Empty, { title: '还没有检测报告', hint: '点「跑检测 + 报告」，约 12–30 秒出 v0 报告' }),
            ),
            e(
              Card,
              { title: '模型', style: { marginTop: 12 } },
              models.loading
                ? e('div', { className: 'sop-note' }, '读取模型目录…')
                : models.error.length > 0
                  ? e('div', { className: 'sop-warn' }, models.error)
                  : e(
                    'div',
                    { className: 'sop-kv' },
                    e('b', null, '当前选择'),
                    e('span', null, snapshot?.selection?.provider
                      ? `${snapshot.selection.provider} / ${snapshot.selection.model || '（默认）'}`
                      : '未选择（自动取第一个可用）'),
                    e('b', null, '可用路由'),
                    e('span', null, (models.data?.providers ?? []).map((provider) => provider.id).join('、') || '—'),
                  ),
              e('div', { className: 'sop-note' }, '模型在「设置」页切换，改写、处方审核、复核都用这个选择。'),
            ),
          ),
        ),
      )
    }

    /** Page 01: the detection report. */
    function ReportPage(props) {
      const { base, snapshot, navigate, models, onRefresh } = props
      const tags = snapshot?.tags ?? []
      const [tag, setTag] = useState(props.focus?.tag ?? (tags.length > 0 ? tags[tags.length - 1] : 'v0'))
      const { data, error, loading } = usePoll(`${base}/report?tag=${encodeURIComponent(tag)}`, 8000, true)
      const docPoll = usePoll(`${base}/document?tag=${encodeURIComponent(tag)}`, 15000, true)
      const [digest, setDigest] = useState(null)
      const [digestBusy, setDigestBusy] = useState(false)
      const [digestError, setDigestError] = useState('')

      useEffect(() => {
        if (props.focus?.tag !== undefined) setTag(props.focus.tag)
      }, [props.focus?.tag])

      const metrics = data?.metrics ?? {}
      const thresholds = data?.thresholds ?? {}
      const body = docPoll.data?.metrics ?? null
      const passLine = snapshot?.limits?.passLine ?? 0.25

      const runDigest = useCallback(async () => {
        setDigestBusy(true)
        setDigestError('')
        try {
          const payload = await postJson(apiPath(base, '/ai/summary'), { tag, provider: snapshot?.selection?.provider, model: snapshot?.selection?.model })
          if (payload.ok !== true) setDigestError(payload.error ?? '模型没有返回内容')
          else if (typeof payload.text !== 'string' || payload.text.trim().length === 0) setDigestError('模型没有返回可见文本（可能把预算都用在推理上，调大输出上限再试）')
          setDigest(payload.text ?? '')
        } catch (failure) {
          setDigestError(failure?.message ?? String(failure))
        } finally {
          setDigestBusy(false)
        }
      }, [base, tag, snapshot?.selection?.provider, snapshot?.selection?.model])

      const head = e(
        'div',
        { className: 'sop-page-head' },
        e('div', { className: 'sop-page-title' }, '检测报告'),
        e('div', { className: 'sop-page-hint' }, '三路四信号融合结果，与同篇文档的其他版本比较'),
        e('div', { className: 'sop-head-spacer' }),
        tags.length > 1
          ? e(Tabs, {
            items: tags.map((value) => ({ value, label: value })),
            value: tag,
            onChange: (next) => setTag(next),
          })
          : null,
        e(Button, { onClick: onRefresh }, '刷新'),
        e(Button, { onClick: () => navigate('detect', { tag }) }, '逐段查看'),
      )

      if (error.length > 0) {
        return e('div', null, head, e(Empty, { title: '读不到报告', hint: error, action: e(Button, { kind: 'primary', onClick: () => navigate('intake') }, '去上传并跑检测') }))
      }
      if (loading === true && data === null) return e('div', null, head, e('div', { className: 'sop-note' }, '加载中…'))
      if (data === null) return e('div', null, head, e(Empty, null))

      const composite = metrics.composite
      const pass = Number(composite) <= passLine
      const bodyMean = body?.bodyMeanFused ?? null
      const bodyMax = body?.bodyMaxFused ?? null
      const bodyHigh = body?.bodyHigh ?? null

      return e(
        'div',
        null,
        head,
        e(
          'div',
          { className: 'sop-metrics' },
          e(Metric, {
            label: '正文平均 AI 率',
            value: bodyMean === null ? '—' : pct(bodyMean),
            color: bodyMean !== null && bodyMean > passLine ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-success-primary)',
            sub: `只看正文 · 门槛 ≤ ${pct(passLine, 0)}`,
          }),
          e(Metric, { label: '正文最高段', value: bodyMax === null ? '—' : pct(bodyMax), sub: body?.bodyMaxId ?? '—' }),
          e(Metric, { label: '正文超阈值段', value: bodyHigh === null ? '—' : String(bodyHigh), sub: body === null ? '—' : `正文 ${body.bodyParagraphs ?? 0} 段` }),
          e(Metric, { label: '引擎全篇综合分', value: pct(composite), sub: '含封面/摘要/目录/参考文献' }),
          e(Metric, { label: '平均分歧', value: fixed(metrics.mean_disagree), sub: '越低越可信' }),
          e(Metric, { label: '正文修改率', value: pct(metrics.change_ratio_doc ?? lastGateMetrics(snapshot)?.change_ratio_doc), sub: '目标 15%–45%' }),
        ),
        e(
          'div',
          { className: 'sop-note', style: { marginTop: 8 } },
          `正文口径只统计「${docPoll.data?.range?.startId ?? '—'} … ${docPoll.data?.range?.endId ?? '—'}」之间的正文段（${body?.bodyParagraphs ?? 0} 段 / ${body?.bodyChars ?? 0} 字）；引擎全篇还包含前置材料、参考文献与致谢，横向比较请用同一口径。`,
        ),
        e(
          Card,
          { title: '判据', style: { marginTop: 12 } },
          e(
            'div',
            { className: 'sop-row' },
            e('div', { className: 'sop-col' },
              e('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 } },
                e(Badge, { tone: pass ? 'ok' : 'high' }, pass ? '综合分达标' : '综合分超线'),
                e(Badge, { tone: Number(metrics.d2_disagree_frac) > 0.3 ? 'warn' : 'ok' }, `双判别器高分歧 ${pct(metrics.d2_disagree_frac)}`),
              ),
              e('div', { className: 'sop-note' },
                `阈值：human_max ${fixed(thresholds.human_max)} ｜ ai_min ${fixed(thresholds.ai_min)} ｜ 分歧阈值 ${fixed(thresholds.gray_disagree)}`),
            ),
            e('div', { className: 'sop-col' },
              e('div', { className: 'sop-note' }, '段落分布'),
              Object.entries(data.counts?.bands ?? {})
                .filter(([, count]) => Number(count) > 0)
                .map(([band, count]) => {
                  const total = Math.max(1, data.counts?.rows ?? 1)
                  return e(
                    'div',
                    { key: band, className: 'sop-chan' },
                    e('div', { className: 'sop-chan-name' }, band),
                    e(Bar, { value: count / total, height: 8, color: band === '高风险' ? 'var(--dsw-alias-state-error-primary)' : band === '灰区' ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)' }),
                    e('div', { className: 'sop-chan-val' }, String(count)),
                  )
                }),
            ),
          ),
        ),
        e(
          Card,
          { title: '通道均值', style: { marginTop: 12 } },
          e(
            'div',
            { className: 'sop-row' },
            e(Chan, { name: 'D1 结构', value: averageOf(data.rows, 'd1') }),
            e(Chan, { name: 'D2a HC3', value: averageOf(data.rows, 'd2a') }),
            e(Chan, { name: 'D2b 论文域', value: averageOf(data.rows, 'd2b') }),
            e(Chan, { name: 'D3 似然', value: averageOf(data.rows, 'd3') }),
          ),
          e('div', { className: 'sop-note' },
            `评分单元 ${data.paragraphsBody ?? '—'} 段正文 / ${data.chars ?? '—'} 字；生成于 ${fmtWhen(data.generatedAt)}`),
        ),
        e(
          Card,
          { title: '模型可信度摘要', style: { marginTop: 12 } },
          e(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: digest === null ? 0 : 10 } },
            e(Button, { onClick: () => { void runDigest() }, disabled: digestBusy }, digestBusy ? '生成中…' : '让模型读一遍指标'),
            e('div', { className: 'sop-note' }, '用当前选择的模型给出一段判断，不影响任何产物'),
          ),
          digest !== null && digest.length > 0 ? e('div', { className: 'sop-diff-box' }, digest) : null,
          digestError.length > 0 ? e('div', { className: 'sop-warn' }, digestError) : null,
        ),
        e(
          Card,
          { title: '版本', style: { marginTop: 12 } },
          (snapshot?.rounds?.gates ?? []).length === 0
            ? e('div', { className: 'sop-note' }, '还没有轮次记录')
            : e(
              'table',
              { className: 'sop-table' },
              e('thead', null, e('tr', null, ['轮次', '结论', '综合分', '正文修改率', '下一轮范围'].map((label) => e('th', { key: label }, label)))),
              e(
                'tbody',
                null,
                (snapshot.rounds.gates ?? []).map((gate) => e(
                  'tr',
                  { key: String(gate.round) },
                  e('td', null, `第 ${gate.round} 轮`),
                  e('td', null, e(Badge, { tone: gate.verdict === 'PASS' ? 'ok' : 'high' }, gate.verdict ?? '—')),
                  e('td', { className: 'num' }, pct(gate.metrics?.composite)),
                  e('td', { className: 'num' }, pct(gate.metrics?.change_ratio_doc)),
                  e('td', null, (gate.nextScope ?? []).length === 0
                    ? '—'
                    : `${gate.nextScope.slice(0, 6).join('、')}${gate.nextScope.length > 6 ? ` 等 ${gate.nextScope.length} 段` : ''}`),
                )),
              ),
            ),
        ),
      )
    }

    /**
     * Metrics of the newest gate conclusion, used when a report does not carry
     * the change ratio itself.
     * @param {any} snapshot - `/state` payload.
     * @returns {Record<string, any> | null} gate metrics.
     */
    function lastGateMetrics(snapshot) {
      const gates = snapshot?.rounds?.gates ?? []
      if (gates.length === 0) return null
      return gates[gates.length - 1]?.metrics ?? null
    }

    /**
     * Mean of one numeric field across scored rows.
     * @param {any[]} rows - report rows.
     * @param {string} field - field name.
     * @returns {number | null} mean.
     */
    function averageOf(rows, field) {
      if (!Array.isArray(rows)) return null
      let sum = 0
      let count = 0
      for (const row of rows) {
        const value = Number(row?.[field])
        if (!Number.isFinite(value)) continue
        if (row.skip === true) continue
        sum += value
        count += 1
      }
      return count === 0 ? null : sum / count
    }

    /**
     * Poll the model-job endpoint; the review page watches a model pass through it.
     * @param {string} base - API prefix.
     * @returns {{ data: any, error: string, reload: Function }} job snapshot.
     */
    function useJobPoll(base) {
      const { data, error, reload } = usePoll(`${base}/job`, 1400, true)
      return { data, error, reload }
    }

    /**
     * Page 02: detection and editing in one place.
     *
     * The paper is the interface: paragraphs carry the risk tint, are directly
     * editable like a Word document, and the right column switches between the
     * per-paragraph detection breakdown and the rewriting console.
     * @param {object} props - injected services and page state.
     * @returns {any} React tree.
     */
    function DetectPage(props) {
      const { base, snapshot, navigate } = props
      const tags = snapshot?.tags ?? []
      const rounds = snapshot?.rounds?.rounds ?? []
      const round = rounds.length > 0 ? Math.max(...rounds) : 1
      const [tag, setTag] = useState(props.focus?.tag ?? (tags.length > 0 ? tags[tags.length - 1] : 'v0'))
      const [scope, setScope] = useState('body')
      const [sideTab, setSideTab] = useState(props.focus?.sideTab === 'edit' ? 'edit' : 'result')
      const [selected, setSelected] = useState(props.focus?.paraId ?? null)
      const [selection, setSelection] = useState([])
      const [scopeMode, setScopeMode] = useState('single')
      const [editable, setEditable] = useState(true)
      const [skillId, setSkillId] = useState(snapshot?.limits?.skillId ?? 'polish-academic-zh')
      const [methodId, setMethodId] = useState(snapshot?.limits?.methodId ?? 'rewrite')
      const [preview, setPreview] = useState(null)
      const [savingPara, setSavingPara] = useState(null)
      const [localError, setLocalError] = useState('')
      const [notice, setNotice] = useState('')
      const { data, error, loading, reload } = usePoll(`${base}/document?tag=${encodeURIComponent(tag)}&round=${round}`, 12000, true)

      useEffect(() => {
        if (props.focus?.tag !== undefined) setTag(props.focus.tag)
      }, [props.focus?.tag])

      const doc = data
      const paragraphs = doc?.paragraphs ?? []
      // 单段复检结果按段号叠在文档上：改完一段马上看它现在的四路分，不必等整篇重跑。
      const [live, setLive] = useState({})
      const [redetecting, setRedetecting] = useState(null)
      const [redetectError, setRedetectError] = useState('')

      useEffect(() => { setLive({}) }, [tag, round])

      const viewParagraphs = useMemo(() => paragraphs.map((paragraph) => {
        const hit = live[paragraph.id]
        if (hit === undefined) return paragraph
        return {
          ...paragraph,
          score: { ...(paragraph.score ?? {}), ...hit.score },
          liveAt: hit.at,
          liveChars: hit.chars,
          liveProtectedRatio: hit.protectedRatio,
        }
      }), [paragraphs, live])

      const viewMetrics = useMemo(() => {
        const base = doc?.metrics ?? {}
        if (live === null || Object.keys(live).length === 0) return base
        const aiMin = Number(doc?.aiMin ?? 0.55)
        const scored = viewParagraphs.filter((paragraph) => paragraph.inBody === true
          && paragraph.score !== null && paragraph.score !== undefined
          && Number.isFinite(Number(paragraph.score.fused)))
        if (scored.length === 0) return base
        const fused = scored.map((paragraph) => Number(paragraph.score.fused))
        const top = scored.reduce((best, paragraph) => (
          best === null || Number(paragraph.score.fused) > Number(best.score.fused) ? paragraph : best), null)
        return {
          ...base,
          scoredBody: scored.length,
          bodyMeanFused: fused.reduce((sum, value) => sum + value, 0) / fused.length,
          bodyMaxFused: top === null ? base.bodyMaxFused : Number(top.score.fused),
          bodyMaxId: top === null ? base.bodyMaxId : top.id,
          bodyHigh: scored.filter((paragraph) => Number(paragraph.score.fused) >= aiMin).length,
          bodyGray: scored.filter((paragraph) => Number(paragraph.score.fused) >= 0.34 && Number(paragraph.score.fused) < aiMin).length,
          bodyChars: scored.reduce((sum, paragraph) => sum + (paragraph.chars ?? 0), 0),
        }
      }, [doc, live, viewParagraphs])

      const viewDoc = useMemo(
        () => (doc === null ? null : { ...doc, paragraphs: viewParagraphs, metrics: viewMetrics }),
        [doc, viewMetrics, viewParagraphs],
      )

      const redetect = useCallback(async (paraId) => {
        setRedetectError('')
        setRedetecting(paraId)
        try {
          // 文本口径：默认让服务端取 stage（那一版就是纸面正文）。只有作者刚手改过、
          // 或已经在检测版本之后继续改（round > tag），才把纸面这段文字一起送过去。
          const payload = { paraId, tag, round }
          const target = viewParagraphs.find((paragraph) => paragraph.id === paraId) ?? null
          const tagNumber = /^v\d+$/.test(String(tag ?? '')) ? Number(String(tag).slice(1)) : 0
          if (target?.rewritten !== null && target?.rewritten !== undefined
            && (target.rewritten.state === 'MANUAL' || Number(round) > tagNumber)) {
            payload.text = target.text
          }
          const result = await postJson(apiPath(base, '/detect/one'), payload)
          if (result.ok !== true) throw new Error(result.error ?? '这一段复检失败')
          setLive((current) => ({
            ...current,
            [paraId]: {
              score: result.score ?? {},
              at: Date.now(),
              chars: result.chars ?? null,
              protectedRatio: result.protectedRatio ?? null,
              elapsedSeconds: result.elapsedSeconds ?? null,
              tag: result.tag ?? tag,
            },
          }))
          setNotice(`${paraId} 已重检：融合 ${fixed(result.score?.fused)} · ${result.score?.band ?? '—'}（${result.elapsedSeconds ?? '?'} 秒）`)
        } catch (failure) {
          setRedetectError(failure?.message ?? String(failure))
        } finally {
          setRedetecting(null)
        }
      }, [base, round, tag, viewParagraphs])

      const selectedParagraph = useMemo(
        () => viewParagraphs.find((item) => item.id === selected) ?? null,
        [viewParagraphs, selected],
      )
      const row = useMemo(() => {
        if (selectedParagraph === null) return null
        const score = selectedParagraph.score ?? {}
        return {
          id: selectedParagraph.id,
          text: selectedParagraph.text,
          chars: selectedParagraph.chars,
          fused: score.fused,
          band: score.band,
          d1: score.d1,
          d2: score.d2a === undefined ? null : score.d2a,
          d2a: score.d2a,
          d2b: score.d2b,
          d3: score.d3,
          d3Ppl: score.d3Ppl,
          d3Top10: score.d3Top10,
          d2Disagree: score.d2Disagree,
          disagree: score.disagree,
          primaryHit: score.primaryHit ?? '',
          hits: score.hits ?? [],
          sentences: score.sentences ?? [],
          protected: selectedParagraph.protected === true,
          skip: selectedParagraph.skip === true,
          group: score.group ?? selectedParagraph.id,
        }
      }, [selectedParagraph])

      const [cartOpen, setCartOpen] = useState(false)
      const [cartInput, setCartInput] = useState('')
      const [cartError, setCartError] = useState('')

      /**
       * Add paragraphs to the selection by number, the way a cart takes a SKU:
       * accept `97`, `P097`, `097` and several at once separated by spaces or commas.
       * @returns {void}
       */
      const addFromCart = useCallback(() => {
        const raw = cartInput.trim()
        if (raw.length === 0) return
        const tokens = raw.split(/[\s,，、;；]+/).filter((item) => item.length > 0)
        const ids = []
        const missing = []
        for (const token of tokens) {
          const digits = token.replace(/^[Pp]/, '')
          if (!/^\d+$/.test(digits)) { missing.push(token); continue }
          const id = `P${String(Number(digits)).padStart(3, '0')}`
          const found = paragraphs.find((item) => item.id === id)
          if (found === undefined
            || found.inBody !== true
            || found.kind === 'heading'
            || found.protected === true) { missing.push(token); continue }
          if (!ids.includes(id)) ids.push(id)
        }
        if (ids.length > 0) {
          setSelection((current) => {
            const merged = [...current]
            for (const id of ids) if (!merged.includes(id)) merged.push(id)
            return merged.slice(-12)
          })
          setSelected(ids[ids.length - 1])
          setCartInput('')
        }
        setCartError(missing.length === 0 ? '' : `找不到正文段：${missing.join(' ')}`)
      }, [cartInput, paragraphs])

      const jump = useCallback((id) => {
        setSelected(id)
        const element = document.getElementById(`sop-para-${id}`)
        if (element !== null) element.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }, [])

      const pick = useCallback((id) => {
        setSelected(id)
        setPreview(null)
        const target = paragraphs.find((item) => item.id === id)
        const pickable = target !== undefined
          && target.inBody === true
          && target.kind !== 'heading'
          && target.protected !== true
        setSelection((current) => {
          if (scopeMode !== 'multi') return [id]
          if (!pickable) return current
          return current.includes(id)
            ? current.filter((item) => item !== id)
            : [...current, id].slice(-12)
        })
      }, [scopeMode, paragraphs])

      const changeScopeMode = useCallback((next) => {
        setScopeMode(next)
        setSelection((current) => (selected === null ? current : [selected]))
        setPreview(null)
      }, [selected])

      const commitEdit = useCallback(async (paraId, text) => {
        const paragraph = paragraphs.find((item) => item.id === paraId)
        if (paragraph === undefined) return
        if (paragraph.kind === 'heading') {
          setLocalError('标题不参与改写：结构校验会因为标题变动而判失败')
          void reload()
          return
        }
        const clean = String(text ?? '').replace(/\s+$/g, '')
        if (clean.trim().length === 0) {
          setLocalError('不能把这一段清空；要恢复原文用「撤销这一段」')
          void reload()
          return
        }
        if (clean === paragraph.text) return
        setSavingPara(paraId)
        setLocalError('')
        try {
          await postJson(apiPath(base, '/para/edit'), { paraId, text: clean, round })
          setNotice(`${paraId} 已保存 · ${paragraph.chars}→${clean.length} 字（要马上看新分就点「重新检测」）`)
          // 文本变了，上一次的单段复检结果就不再成立，先撤掉旧分。
          setLive((current) => {
            if (current[paraId] === undefined) return current
            const next = { ...current }
            delete next[paraId]
            return next
          })
          await reload()
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
          void reload()
        } finally {
          setSavingPara(null)
        }
      }, [base, paragraphs, reload, round])

      const revertSelected = useCallback(async () => {
        if (selected === null) return
        setLocalError('')
        try {
          await postJson(apiPath(base, '/para/revert'), { paraId: selected, round })
          setNotice(`${selected} 已恢复原文`)
          await reload()
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
        }
      }, [base, reload, round, selected])

      const head = e(
        'div',
        { className: 'sop-page-head' },
        e('div', { className: 'sop-page-title' }, '检测与修改'),
        e('div', { className: 'sop-page-hint' }, '纸面可直接编辑（像 Word 一样）；右边切到「开始修改」选技能逐段改写，你点头才落盘'),
        e('div', { className: 'sop-head-spacer' }),
        tags.length > 1
          ? e(Tabs, { items: tags.map((value) => ({ value, label: value })), value: tag, onChange: setTag })
          : null,
        e(Tabs, {
          items: [{ value: 'body', label: '正文' }, { value: 'all', label: '整篇' }],
          value: scope,
          onChange: setScope,
        }),
        e(Button, { onClick: () => { void reload() } }, '刷新'),
        e(Button, { onClick: () => navigate('report', { tag }) }, '报告'),
      )

      if (error.length > 0) {
        return e('div', null, head, e(Empty, { title: '读不到段落与检测结果', hint: error, action: e(Button, { kind: 'primary', onClick: () => navigate('intake') }, '去跑检测') }))
      }
      if (loading === true && doc === null) return e('div', null, head, e('div', { className: 'sop-note' }, '加载中…'))
      if (doc === null) return e('div', null, head, e(Empty, null))

      const metrics = viewDoc?.metrics ?? doc.metrics ?? {}
      const engineMetrics = doc.engine ?? {}
      const manualCount = paragraphs.filter((item) => item.rewritten?.state === 'MANUAL').length
      const draftCount = paragraphs.filter((item) => item.rewritten !== null).length

      return e(
        'div',
        { className: 'sop-page' },
        head,
        e(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' } },
          e(Badge, { tone: 'ok' }, `正文 ${metrics.bodyParagraphs ?? 0} 段 / ${metrics.bodyChars ?? 0} 字`),
          e(Badge, { tone: 'warn' }, `正文平均 ${fixed(metrics.bodyMeanFused)}`),
          e(Badge, { tone: (metrics.bodyHigh ?? 0) > 0 ? 'high' : 'ok' }, `正文 ≥${pct(doc.aiMin, 0)} ${metrics.bodyHigh ?? 0} 段`),
          e(Badge, { tone: 'muted' }, `灰区 ${metrics.bodyGray ?? 0} 段`),
          draftCount > 0 ? e(Badge, { tone: 'ok' }, `已改 ${draftCount} 段（手改 ${manualCount}）`) : null,
          e('div', { className: 'sop-head-spacer' }),
          e('label', { className: 'sop-lock' },
            e('input', { type: 'checkbox', checked: editable, onChange: () => setEditable(!editable) }),
            editable ? '纸面可编辑' : '只读'),
          metrics.bodyMaxId ? e(Button, { onClick: () => jump(metrics.bodyMaxId) }, `跳到最高段 ${metrics.bodyMaxId} · ${fixed(metrics.bodyMaxFused)}`) : null,
          savingPara !== null ? e(Badge, { tone: 'warn' }, e(Spinner, { margin: 4 }), `保存 ${savingPara}`) : null,
        ),
        localError.length > 0 ? e('div', { className: 'sop-warn', style: { marginBottom: 8 } }, localError) : null,
        notice.length > 0 ? e('div', { className: 'sop-note', style: { marginBottom: 8, color: 'var(--dsw-alias-state-success-primary)' } }, notice) : null,
        redetectError.length > 0 ? e('div', { className: 'sop-warn', style: { marginBottom: 8 } }, `单段复检：${redetectError}`) : null,
        e(
          'div',
          { className: 'sop-doc-layout', 'data-fixed': 'split' },
          e(
            'div',
            { className: 'sop-paper-wrap' },
            selected !== null && selectedParagraph !== null && selectedParagraph.rewritten !== null
              ? e('div', { style: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 2px 2px' } },
                e('span', { className: 'sop-note' }, `${selected} 有改动：${selectedParagraph.rewritten.before.length}→${selectedParagraph.rewritten.after.length} 字 · ${selectedParagraph.rewritten.state || '已改写'}`),
                e(Button, { kind: 'ghost', onClick: () => { void revertSelected() } }, '撤销这一段'))
              : null,
            e(WordDoc, {
              base,
              doc: viewDoc,
              mode: 'edit',
              scope,
              selected,
              picked: selection,
              editable,
              pickMode: scopeMode === 'multi',
              onPick: pick,
              onSelect: pick,
              onEdit: (paraId, text) => { void commitEdit(paraId, text) },
              preview,
            }),
            scopeMode === 'multi'
              ? e(
                'div',
                { className: 'sop-cart' },
                cartOpen
                  ? e(
                    'div',
                    { className: 'sop-cart-panel' },
                    e('div', { className: 'sop-cart-title' }, `候选栏 · 已选 ${selection.length} 段`),
                    selection.length === 0
                      ? e('div', { className: 'sop-cart-hint' }, '勾选段落左侧的方框，或在下面输入段号加入。')
                      : selection.map((id) => {
                        const row = paragraphs.find((item) => item.id === id)
                        return e(
                          'div',
                          { key: id, className: 'sop-cart-item' },
                          e('b', null, id),
                          e('span', null, String(row?.text ?? '').slice(0, 30)),
                          e('button', {
                            type: 'button',
                            className: 'sop-btn',
                            'data-kind': 'ghost',
                            style: { padding: '0 6px' },
                            title: '移出候选栏',
                            onClick: () => setSelection((current) => current.filter((item) => item !== id)),
                          }, '×'),
                        )
                      }),
                    e(
                      'div',
                      { className: 'sop-cart-add' },
                      e('input', {
                        value: cartInput,
                        placeholder: '按段号加入：97 166 167',
                        onChange: (event) => setCartInput(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            addFromCart()
                          }
                        },
                      }),
                      e(Button, { onClick: addFromCart, disabled: cartInput.trim().length === 0 }, '加入'),
                    ),
                    cartError.length > 0
                      ? e('div', { className: 'sop-cart-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, cartError)
                      : null,
                    selection.length > 0
                      ? e('div', { style: { marginTop: 8 } },
                        e(Button, { kind: 'ghost', onClick: () => setSelection([]) }, '清空候选栏'))
                      : null,
                  )
                  : null,
                e(
                  'button',
                  {
                    type: 'button',
                    className: 'sop-cart-ball',
                    'data-empty': String(selection.length === 0),
                    title: cartOpen ? '收起候选栏' : '展开候选栏',
                    onClick: () => setCartOpen(!cartOpen),
                  },
                  '🛒',
                  `候选栏 ${selection.length}`,
                ),
              )
              : null,
          ),
          e(
            'div',
            { className: 'sop-side', 'data-wide': String(sideTab === 'edit'), 'data-fixed': 'split' },
            e(
              'div',
              { style: { display: 'flex', gap: 6, marginBottom: 8 } },
              e(Tabs, {
                items: [{ value: 'result', label: '检测结果' }, { value: 'edit', label: '开始修改' }],
                value: sideTab,
                onChange: setSideTab,
              }),
            ),
            sideTab === 'result'
              ? e(
                'div',
                { className: 'sop-side-scroll' },
                row === null
                  ? e(
                    Card,
                    { title: '正文口径' },
                    e(
                      'div',
                      { className: 'sop-metrics', style: { gridTemplateColumns: '1fr 1fr' } },
                      e(Metric, { label: '正文平均', value: fixed(metrics.bodyMeanFused), sub: '只看正文' }),
                      e(Metric, { label: '正文最高', value: fixed(metrics.bodyMaxFused), sub: metrics.bodyMaxId ?? '' }),
                      e(Metric, { label: '超阈值段', value: String(metrics.bodyHigh ?? 0), sub: `≥ ${pct(doc.aiMin, 0)}` }),
                      e(Metric, { label: '可判定段', value: String(metrics.scoredBody ?? 0), sub: `正文 ${metrics.bodyParagraphs ?? 0} 段` }),
                    ),
                    e('div', { className: 'sop-note', style: { marginTop: 10 } },
                      '点左侧任意一段看它的 D1 / D2a / D2b / D3 分解；光标放进正文段就能直接改字，失焦自动保存到 draft。'),
                  )
                  : e(DetailPanel, {
                  row,
                  canRedetect: selectedParagraph !== null
                    && selectedParagraph.inBody === true
                    && selectedParagraph.kind !== 'heading'
                    && selectedParagraph.protected !== true,
                  live: row === null ? null : (live[row.id] ?? null),
                  redetecting,
                  redetectError,
                  onRedetect: redetect,
                }),
              )
              : e(RewriteConsole, {
                base,
                doc,
                round,
                tag,
                paragraphId: selected,
                scopeMode,
                onScopeMode: changeScopeMode,
                selection,
                onSelection: setSelection,
                skillId,
                methodId,
                onSkill: (next) => {
                  setSkillId(next)
                  void postJson(apiPath(base, '/settings'), { skillId: next }).catch(() => {})
                },
                onMethod: (next) => {
                  setMethodId(next)
                  void postJson(apiPath(base, '/settings'), { methodId: next }).catch(() => {})
                },
                onSelect: jump,
                onPreview: setPreview,
                onApplied: reload,
                plainPaper: false,
              }),
          ),
        ),
      )
    }
    /**
     * Visual risk level of one paragraph: the fused score decides the tint, so
     * an 85% paragraph reads red even when its band label is the neutral one.
     * @param {Record<string, any>} row - report row.
     * @param {number} aiMin - the report's AI threshold.
     * @returns {number} 0 (clean) to 3 (highest).
     */
    function levelOf(row, aiMin) {
      const fused = Number(row?.fused)
      if (!Number.isFinite(fused)) return row?.protected === true ? 0 : 1
      if (fused >= aiMin) return 3
      if (fused >= 0.4) return 2
      if (fused >= 0.25) return 1
      return 0
    }

/**
     * The document as a reader sees it: continuous paper, no per-paragraph cards.
     * Paragraphs carry the detection tint, the plan marks and the rewritten
     * marks; tables and figures are put back at the place they occupy in the
     * source DOCX, because the engine's `paras.json` drops both.
     * @param {object} props - document, mode, scope, selection, live state and API base.
     * @returns {any} React tree.
     */
    function WordDoc(props) {
      const {
        doc, mode, scope, selected, onSelect, planMap, live, base,
        editable, onEdit, picked, preview, pickMode, onPick,
      } = props
      const paragraphs = doc?.paragraphs ?? []
      const aiMin = Number(doc?.aiMin ?? 0.55)
      const byId = useMemo(() => new Map(paragraphs.map((item) => [item.id, item])), [paragraphs])
      const inRange = useMemo(() => new Set(doc?.range?.ids ?? []), [doc])
      const startIndex = doc?.range?.startId ? paragraphs.findIndex((item) => item.id === doc.range.startId) : 0
      const endIndex = doc?.range?.endId ? paragraphs.findIndex((item) => item.id === doc.range.endId) : paragraphs.length
      const from = startIndex < 0 ? 0 : startIndex
      const to = endIndex <= 0 ? paragraphs.length : endIndex

      /**
       * One paragraph with its marks.
       * @param {Record<string, any>} paragraph - paragraph record.
       * @returns {any} React node.
       */
      const renderParagraph = (paragraph) => {
        const score = paragraph.score
        const plan = planMap?.get(paragraph.id) ?? null
        const isLive = live !== undefined && live !== null && live.paraId === paragraph.id
        const text = isLive ? live.text ?? '' : paragraph.text
        const level = paragraph.inBody && score !== null && score.fused !== null && Number.isFinite(Number(score.fused))
          ? levelOf({ fused: score.fused, protected: paragraph.protected === true }, aiMin)
          : -1
        // Direct editing is limited to body prose: headings feed the structure
        // check, and protected spans must stay verbatim for the fidelity check.
        const canEdit = editable === true && mode === 'edit'
          && paragraph.inBody === true
          && paragraph.kind !== 'heading'
          && paragraph.protected !== true
        const manual = paragraph.rewritten !== null && paragraph.rewritten.state === 'MANUAL'
        const isPicked = Array.isArray(picked) && picked.indexOf(paragraph.id) !== -1
        const candidateText = preview !== undefined && preview !== null && preview.paraId === paragraph.id
          ? preview.text
          : null
        // Multi-select only offers paragraphs a rewrite may actually take: body
// prose that is neither a heading nor a protected span.
        const canPick = pickMode === true
          && paragraph.inBody === true
          && paragraph.kind !== 'heading'
          && paragraph.protected !== true
        const marks = []
        if ((mode === 'detect' || mode === 'edit') && level >= 0) {
          marks.push(e('span', { key: 'score', className: 'sop-paper-badge', style: { color: riskColor(score.fused) } }, fixed(score.fused)))
        }
        if (mode === 'plan' && plan !== null) {
          marks.push(e('span', { key: 'score', className: 'sop-paper-badge' }, `${plan.hits.length} 项动作`))
        }
        if ((mode === 'polish' || mode === 'review') && paragraph.rewritten !== null) {
          marks.push(e('span', { key: 'score', className: 'sop-paper-badge' }, `${paragraph.rewritten.before.length}→${paragraph.rewritten.after.length} 字`))
        }
        const body = canEdit
          ? e('div', {
            className: 'sop-para-edit',
            contentEditable: true,
            suppressContentEditableWarning: true,
            spellCheck: false,
            // Uncontrolled on purpose: the value only changes when the saved text
            // changes, so a re-render triggered by a selection cannot eat a caret.
            dangerouslySetInnerHTML: {
              __html: paragraph.rewritten !== null && isLive === false
                ? htmlOfChanges(paragraph.rewritten.before, text)
                : htmlOfText(text),
            },
            onBlur: (event) => { onEdit?.(paragraph.id, event.target.innerText) },
            onKeyDown: (event) => {
              if (event.key === 'Escape') event.target.blur()
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                event.target.blur()
              }
            },
          })
          : mode === 'detect' && paragraph.inBody && paragraph.protected !== true
            ? highlightSentences(text, score?.sentences ?? [], doc.aiMin)
            : (mode === 'polish' || mode === 'review') && paragraph.rewritten !== null && isLive === false
              ? markAddedSentences(paragraph.rewritten.before, text)
              : text
        return e(
          'div',
          {
            key: `p-${paragraph.id}`,
            id: `sop-para-${paragraph.id}`,
            className: 'sop-paper-para',
            'data-kind': paragraph.kind,
            'data-level': mode === 'detect' || mode === 'plan' || mode === 'edit' ? String(level) : '-1',
            'data-inbody': String(paragraph.inBody === true),
            'data-protected': String(paragraph.protected === true),
            'data-planned': String(plan !== null),
            'data-rewritten': String(paragraph.rewritten !== null),
            'data-selected': String(selected === paragraph.id),
            'data-picked': String(isPicked),
            'data-editable': String(canEdit),
            'data-manual': String(manual),
            'data-pickmode': String(canPick),
            onClick: () => onSelect?.(paragraph.id),
          },
          canPick
            ? e('input', {
              key: 'pick',
              type: 'checkbox',
              className: 'sop-pick-box',
              checked: isPicked,
              title: `${paragraph.id} 加入候选栏`,
              onClick: (event) => { event.stopPropagation() },
              onChange: () => onPick?.(paragraph.id),
            })
            : null,
          body,
          isLive ? e('span', { className: 'sop-paper-cursor' }) : null,
          candidateText === null
            ? null
            : e('span', { className: 'sop-preview' },
              e('span', { className: 'sop-preview-label' }, `候选改写 ${candidateText.length} 字 · 未写入`),
              markAddedSentences(text, candidateText)),
          mode === 'plan' && plan !== null
            ? e('span', { className: 'sop-paper-note' },
              plan.hits.slice(0, 4).map((hit, index) => e(Badge, { key: index, tone: hit.strength === '强' ? 'warn' : 'muted' }, `${hit.pattern}`)),
              plan.hits.length > 4 ? e(Badge, { tone: 'muted' }, `+${plan.hits.length - 4}`) : null,
              plan.ai !== undefined && plan.ai !== null ? e(Badge, { key: 'ai', tone: 'ok' }, '已审核') : null)
            : null,
          (mode === 'polish' || mode === 'review') && paragraph.rewritten !== null
            ? e('span', { className: 'sop-paper-note' },
              e(Badge, { key: 'st', tone: toneOfState(paragraph.rewritten.state) }, stateLabel(paragraph.rewritten.state)))
            : null,
          marks,
        )
      }

      /**
       * One table recovered from the source DOCX.
       * @param {Record<string, any>} segment - table segment.
       * @returns {any} React node.
       */
      const renderTable = (segment) => {
        const rows = Array.isArray(segment.rows) ? segment.rows : []
        if (rows.length === 0) return null
        const head = rows[0]
        return e(
          'div',
          { key: `t-${segment.id}`, className: 'sop-paper-tablewrap' },
          e(
            'table',
            { className: 'sop-paper-table' },
            e('thead', null, e('tr', null, head.map((cell, index) => e('th', { key: index }, cell)))),
            e('tbody', null, rows.slice(1).map((row, rowIndex) => e(
              'tr',
              { key: rowIndex },
              row.map((cell, cellIndex) => e('td', { key: cellIndex }, cell)),
            ))),
          ),
        )
      }

      /**
       * One figure recovered from the source DOCX.
       * @param {Record<string, any>} segment - image segment.
       * @returns {any} React node.
       */
      const renderFigure = (segment) => e(
        'figure',
        { key: `i-${segment.file}`, className: 'sop-paper-figure' },
        e('img', {
          src: `${base ?? '/sop-aigc/api'}/asset?name=${encodeURIComponent(segment.file)}`,
          alt: segment.file,
        }),
      )

      const seq = doc?.layout?.seq
      if (Array.isArray(seq) && seq.length > 0) {
        const children = []
        for (const segment of seq) {
          if (segment.type === 'p') {
            if (scope !== 'all' && !inRange.has(segment.id)) continue
            const paragraph = byId.get(segment.id)
            if (paragraph !== undefined) children.push(renderParagraph(paragraph))
            continue
          }
          if (scope !== 'all' && (segment.after === null || segment.after === undefined || !inRange.has(segment.after))) continue
          if (segment.type === 'table') children.push(renderTable(segment))
          else if (segment.type === 'image') children.push(renderFigure(segment))
        }
        return e('div', { className: 'sop-paper' }, children.length === 0
          ? e('div', { className: 'sop-paper-empty' }, '没有可显示的段落')
          : children)
      }

      const visible = scope === 'all' ? paragraphs : paragraphs.slice(from, to)
      if (visible.length === 0) {
        return e('div', { className: 'sop-paper' }, e('div', { className: 'sop-paper-empty' }, '没有可显示的段落'))
      }
      return e('div', { className: 'sop-paper' }, visible.map(renderParagraph))
    }
    /**
     * Split text into sentence-ish spans, keeping the trailing punctuation.
     * @param {string} text - paragraph text.
     * @returns {string[]} spans.
     */
    function splitSentences(text) {
      const parts = String(text ?? '').match(/[^。！？；!?;\n]+[。！？；!?;\n]*/g)
      return parts === null ? [] : parts.map((part) => part.trim()).filter((part) => part.length > 0)
    }

    /**
     * Normalize a sentence for comparison: drop whitespace and punctuation.
     * @param {string} value - sentence text.
     * @returns {string} comparable form.
     */
    function normalizeSentence(value) {
      return String(value ?? '').replace(/[\s，。；：、！？,.;:!?“”"'（）()]/g, '')
    }

    /**
     * Escape one paragraph for `dangerouslySetInnerHTML`, keeping line breaks.
     * The editable paper is uncontrolled: React only rewrites this HTML when the
     * saved text changes, which is exactly what keeps a caret alive while typing.
     * @param {string} text - paragraph text.
     * @returns {string} escaped HTML.
     */
    function htmlOfText(text) {
      return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>')
    }

    /**
     * The same HTML, with the sentences a rewrite added wrapped in `<ins>` so the
     * editable paper shows revision marks exactly like Word's track changes.
     * @param {string} before - text the paragraph had before the rewrite.
     * @param {string} after - current text.
     * @returns {string} escaped HTML with `<ins>` spans.
     */
    function htmlOfChanges(before, after) {
      if (typeof after !== 'string' || after.length === 0) return ''
      const known = new Set(splitSentences(before).map(normalizeSentence))
      return splitSentences(after)
        .map((sentence) => (known.has(normalizeSentence(sentence))
          ? htmlOfText(sentence)
          : `<ins>${htmlOfText(sentence)}</ins>`))
        .join('')
    }

    /**
     * What actually changed between the original and the rewrite, sentence by
     * sentence: removed lines struck through, added lines tinted.
     * @param {object} props - before/after text.
     * @returns {any} React tree.
     */
    function SentenceDiff(props) {
      const beforeList = splitSentences(props.before)
      const afterList = splitSentences(props.after)
      const beforeSet = new Set(beforeList.map(normalizeSentence))
      const afterSet = new Set(afterList.map(normalizeSentence))
      const removed = beforeList.filter((sentence) => !afterSet.has(normalizeSentence(sentence)))
      const added = afterList.filter((sentence) => !beforeSet.has(normalizeSentence(sentence)))
      if (removed.length === 0 && added.length === 0) {
        return e('div', { className: 'sop-note' }, '没有整句增删：改动只在句内措辞与语序。')
      }
      return e(
        'div',
        null,
        removed.length === 0 ? null : e(
          'div',
          { style: { marginBottom: 8 } },
          e('div', { className: 'sop-card-title' }, `删掉的句子 ${removed.length}`),
          removed.map((sentence, index) => e('div', { key: `r${index}`, className: 'sop-diff-del', style: { fontSize: 12, marginBottom: 3 } }, sentence)),
        ),
        added.length === 0 ? null : e(
          'div',
          null,
          e('div', { className: 'sop-card-title' }, `新增的句子 ${added.length}`),
          added.map((sentence, index) => e('div', { key: `a${index}`, className: 'sop-diff-add', style: { fontSize: 12, marginBottom: 3 } }, sentence)),
        ),
      )
    }

    /**
     * Mark the sentences a rewrite added, so the page reads like a Word revision
     * instead of a replaced block.
     * @param {string} before - original paragraph.
     * @param {string} after - rewritten paragraph.
     * @returns {any[]} React nodes.
     */
    function markAddedSentences(before, after) {
      if (typeof after !== 'string' || after.length === 0) return ['（空段）']
      const known = new Set(splitSentences(before).map(normalizeSentence))
      const spans = []
      let key = 0
      for (const sentence of splitSentences(after)) {
        if (known.has(normalizeSentence(sentence))) spans.push(sentence)
        else spans.push(e('ins', { key: `ins${key++}` }, sentence))
      }
      return spans.length === 0 ? [after] : spans
    }

    /**
     * Render a paragraph with its high-probability sentences marked.
     * @param {string} text - paragraph text.
     * @param {Array<{text: string, p: number}>} sentences - sentence scores.
     * @returns {any[]} React nodes.
     */
    function highlightSentences(text, sentences) {
      if (typeof text !== 'string' || text.length === 0) return ['（空段）']
      const hot = (sentences ?? []).filter((sentence) => Number(sentence.p) >= 0.5 && sentence.text.length >= 4)
      if (hot.length === 0) return [text]
      const spans = []
      let cursor = 0
      for (const sentence of hot) {
        const index = text.indexOf(sentence.text, cursor)
        if (index === -1) continue
        if (index > cursor) spans.push(text.slice(cursor, index))
        spans.push(e('mark', { key: `m${index}` }, sentence.text))
        cursor = index + sentence.text.length
      }
      if (cursor === 0) return [text]
      if (cursor < text.length) spans.push(text.slice(cursor))
      return spans
    }

    /** Right-hand detection detail for the selected paragraph. */
    function DetailPanel(props) {
      const row = props.row
      if (row === null || row === undefined) {
        return e(Card, { title: '段落结果' }, e('div', { className: 'sop-note' }, '选一段看它的四路分解'))
      }
      return e(
        'div',
        { className: 'sop-detail' },
        e(
          Card,
          { title: `段落结果 · ${row.id}` },
          e(
            'div',
            { style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10 } },
            e('span', { className: 'sop-score-ring', style: { fontSize: 26, fontWeight: 640, color: riskColor(row.fused) } }, fixed(row.fused)),
            e(Badge, { tone: toneOfBand(row.band) }, row.band),
            row.protected ? e(Badge, { tone: 'muted' }, '受保护片段') : null,
            row.group !== row.id ? e(Badge, { tone: 'muted' }, `短段并入 ${row.group} 评分`) : null,
            e('div', { className: 'sop-head-spacer' }),
            e('span', { className: 'sop-note' }, `${row.chars} 字`),
            props.canRedetect === false
              ? null
              : e(
                Button,
                {
                  kind: 'ghost',
                  disabled: props.redetecting !== null && props.redetecting !== undefined,
                  title: '用纸面上的当前文字把这一段从 D1 到 D3 全部重算（规则 + 两个判别器 + 似然）',
                  onClick: () => { props.onRedetect?.(row.id) },
                },
                props.redetecting === row.id ? '复检中…' : '重新检测',
              ),
          ),
          props.live !== null && props.live !== undefined
            ? e('div', { className: 'sop-note', style: { marginBottom: 8 } },
              `这一段刚重检过（${fmtWhen(new Date(props.live.at).toISOString())} · ${props.live.elapsedSeconds ?? '?'} 秒 · tag ${props.live.tag ?? ''}）` +
              `${props.live.protectedRatio === null || props.live.protectedRatio === undefined ? '' : ` · 受保护字段覆盖 ${pct(props.live.protectedRatio, 0)}`}`)
            : null,
          props.redetectError?.length > 0
            ? e('div', { className: 'sop-warn', style: { marginBottom: 8 } }, props.redetectError)
            : null,
          e(Chan, { name: 'D1 结构', value: row.d1 }),
          e(Chan, { name: 'D2a HC3', value: row.d2a }),
          e(Chan, { name: 'D2b 论文域', value: row.d2b }),
          e(Chan, { name: 'D3 似然', value: row.d3 }),
          e(Chan, { name: '融合', value: row.fused, color: 'var(--dsw-alias-brand-primary)' }),
          e('div', { style: { height: 1, background: 'var(--dsw-alias-border-l1)', margin: '10px 0' } }),
          e(
            'div',
            { className: 'sop-kv' },
            e('b', null, '判别器分歧'),
            e('span', null, fixed(row.d2Disagree)),
            e('b', null, '四路分歧'),
            e('span', null, fixed(row.disagree)),
            e('b', null, 'PPL'),
            e('span', null, fixed(row.d3Ppl, 1)),
            e('b', null, 'Top-10 占比'),
            e('span', null, pct(row.d3Top10)),
          ),
        ),
        e(
          Card,
          { title: '结构痕迹命中', style: { marginTop: 12 } },
          row.primaryHit?.length > 0
            ? e('div', { className: 'sop-para-text', style: { fontSize: 12 } }, row.primaryHit)
            : e('div', { className: 'sop-note' }, 'D1 没有命中的结构规则'),
          (row.hits ?? []).length > 0
            ? e(
              'div',
              { style: { marginTop: 8 } },
              row.hits.map((hit, index) => e(
                'div',
                { key: `${hit.dim}-${index}`, className: 'sop-note' },
                `dim ${hit.dim} ｜ 强度 ${fixed(hit.value)} ｜ 权重 ${fixed(hit.weight, 2)} ｜ ${hit.evidence}`,
              )),
            )
            : null,
        ),
        e(
          Card,
          { title: '句级高风险片段', style: { marginTop: 12 } },
          (row.sentences ?? []).length === 0
            ? e('div', { className: 'sop-note' }, '没有句级评分')
            : (row.sentences ?? []).map((sentence, index) => e(
              'div',
              { key: `s${index}`, style: { marginBottom: 6 } },
              e('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                e('span', { style: { fontSize: 10.5, color: 'var(--dsw-alias-label-tertiary)', fontVariantNumeric: 'tabular-nums' } }, fixed(sentence.p)),
                e(Bar, { value: sentence.p, height: 6 }),
              ),
              e('div', { className: 'sop-para-text', style: { fontSize: 11.5, color: 'var(--dsw-alias-label-secondary)' } }, sentence.text),
            )),
        ),
      )
    }

    /**
     * The rewriting console: pick a skill, then walk the document paragraph by
     * paragraph, seeing before/after and deciding each one.
     *
     * Sequence: 范围（单段 / 多段 / 全文）→ 技能 → 方式 → 生成候选 → 采用或跳过.
     * The model only ever rewrites the paragraph in front of the reader; the
     * wider scopes change what it can *see* when the reader talks to it.
     * @param {object} props - console props from the detect page.
     * @returns {any} React tree.
     */
    function RewriteConsole(props) {
      const {
        base, doc, round, tag, paragraphId, scopeMode, onScopeMode, selection, onSkill, onMethod,
        skillId, methodId, onSelect, onPreview, onApplied,
      } = props
      const catalog = usePoll(`${base}/skills`, 120000, true)
      // A review skill checks a rewrite; it is not a style driver. Keep it out of
      // the rewrite picker so "选技能" never lands on the reviewer by accident.
      const skills = (catalog.data?.skills ?? []).filter((skill) => skill.available !== false && skill.kind !== 'review')
      const methods = catalog.data?.methods ?? []
      const chatKey = `sop-aigc:editor:${round}`
      const [queue, setQueue] = useState([])
      const [cursor, setCursor] = useState(-1)
      const [candidate, setCandidate] = useState(null)
      const [running, setRunning] = useState(false)
      const [autoAccept, setAutoAccept] = useState(false)
      const [instruction, setInstruction] = useState('')
      const [messages, setMessages] = useState(() => {
        try {
          const raw = window.localStorage.getItem(chatKey)
          const parsed = raw === null ? null : JSON.parse(raw)
          return Array.isArray(parsed) ? parsed : []
        } catch {
          return []
        }
      })
      const [input, setInput] = useState('')
      const [busy, setBusy] = useState('')
      const [ctxInfo, setCtxInfo] = useState(null)
      const [ctxBusy, setCtxBusy] = useState(false)
      // One popover at a time: the loading sheet or the queue/settings sheet.
      const [panel, setPanel] = useState('')
      const streamRef = useRef(null)
      const [failure, setFailure] = useState('')
      const [notice, setNotice] = useState('')
      // 点菜：recipe 是本次下单的工序组合，menuOpen 控制悬浮窗。
      const [menuOpen, setMenuOpen] = useState(false)
      const [menuCatalog, setMenuCatalog] = useState(null)
      const [recipe, setRecipe] = useState(null)
      const [recipeLabelText, setRecipeLabelText] = useState('点菜')
      const [recipeReason, setRecipeReason] = useState('')
      const [recipeBusy, setRecipeBusy] = useState(false)
      const queueRef = useRef([])
      const stopRef = useRef(false)
      const busyRef = useRef(false)
      const generateRef = useRef(null)
      const applyRef = useRef(null)

      /**
       * Load the context pack the selected skill and method would carry for this
       * paragraph. It calls the same builder the rewrite uses, so the sizes shown
       * here are the sizes the model receives — this is the loading stage, run
       * before any model call rather than as a hope inside the prompt.
       */
      const loadContext = useCallback(async () => {
        if (typeof paragraphId !== 'string' || paragraphId.length === 0) {
          setCtxInfo(null)
          return
        }
        setCtxBusy(true)
        try {
          const url = apiPath(base, `/context?round=${round}&tag=${encodeURIComponent(tag ?? '')}&paraId=${encodeURIComponent(paragraphId)}&skillId=${encodeURIComponent(skillId ?? '')}&methodId=${encodeURIComponent(methodId ?? '')}`)
          const response = await fetch(url)
          const data = await response.json()
          setCtxInfo(data?.ok === true ? data : null)
        } catch {
          setCtxInfo(null)
        } finally {
          setCtxBusy(false)
        }
      }, [base, round, tag, paragraphId, skillId, methodId])

      useEffect(() => {
        void loadContext()
      }, [loadContext])

      // A conversation reads from the bottom: new turns and new candidates scroll
      // into view without the reader hunting for them.
      useEffect(() => {
        const element = streamRef.current
        if (element !== null && element !== undefined) element.scrollTop = element.scrollHeight
      }, [messages.length, candidate, busy])

      /** 打开点菜面板：拉一次配方目录，按当前段落给一条默认建议。 */
      const openMenu = useCallback(async () => {
        setMenuOpen(true)
        setRecipeReason('')
        if (menuCatalog === null) {
          try {
            const payload = await getJson(apiPath(base, '/recipes'))
            if (payload.ok === true) setMenuCatalog(payload)
          } catch (error) {
            setRecipeReason(`配方目录读取失败：${error?.message ?? error}`)
          }
        }
      }, [base, menuCatalog])

      const toggleCourseItem = useCallback((course, id) => {
        setRecipe((current) => {
          const base0 = current ?? { comboId: null, starter: [], main: [], finish: [] }
          const list = Array.isArray(base0[course]) ? base0[course] : []
          const cap = course === 'main' ? 3 : 2
          const next = list.includes(id) ? list.filter((item) => item !== id) : [...list, id].slice(0, cap)
          return { ...base0, comboId: null, [course]: next }
        })
      }, [])

      const applyCombo = useCallback((combo) => {
        setRecipe({ comboId: combo.id, starter: [...combo.starter], main: [...combo.main], finish: [...combo.finish] })
        const measured = combo.measured ?? null
        setRecipeReason(measured === null
          ? `「${combo.name}」：${combo.useWhen}。这套配方按工序执行，不按段落实测差值挑。`
          : `「${combo.name}」实测 Δfused：P222 ${measured.P222}｜P108 ${measured.P108}｜P247 ${measured.P247}（负数为下降）。适用：${combo.useWhen}`)
      }, [])

      const askAiRecipe = useCallback(async () => {
        const target = candidate?.paraId ?? (queue[cursor]?.paraId) ?? paragraphId ?? null
        if (target === null) {
          setRecipeReason('先选一段正文，再让 AI 挑配方。')
          return
        }
        setRecipeBusy(true)
        try {
          const payload = await postJson(apiPath(base, '/recipe/pick'), { paraId: target, round, tag })
          if (payload.ok !== true) {
            setRecipeReason(payload.error ?? 'AI 没有挑出配方')
          } else if (payload.recipe === null) {
            setRecipe(null)
            setRecipeReason(payload.reason ?? '这一段属于配方免疫区，不建议再改。')
          } else {
            setRecipe(payload.recipe)
            setRecipeLabelText(payload.label ?? '已下单')
            setRecipeReason(`${target}：${payload.reason}`)
          }
        } catch (error) {
          setRecipeReason(`让 AI 挑选失败：${error?.message ?? error}`)
        } finally {
          setRecipeBusy(false)
        }
      }, [base, candidate, cursor, paragraphId, queue, round, tag])

      const placeOrder = useCallback(() => {
        if (recipe === null) {
          setRecipeReason('还没选菜：勾几样，或点「让 AI 挑选」。')
          return
        }
        const mainSkill = recipe.main?.[0] ?? recipe.starter?.[0] ?? recipe.finish?.[0] ?? null
        const skillForMain = mainSkill === 'paper-contract' ? 'paper-skill'
          : mainSkill === 'science-ledger' ? 'k-dense-scientific-agent-skills'
            : mainSkill === 'aigc-sentence' || mainSkill === 'aigc-replace' ? 'aigc-reduce'
              : mainSkill === 'humanizer-sweep' || mainSkill === 'humanizer-closer' ? 'blader-humanizer'
                : mainSkill === null ? null : 'cnki-aigc'
        if (skillForMain !== null && onSkill !== undefined) onSkill(skillForMain)
        const label = recipe.comboId === null
          ? [...(recipe.starter ?? []), ...(recipe.main ?? []), ...(recipe.finish ?? [])].join(' → ')
          : (menuCatalog?.recommended ?? []).find((item) => item.id === recipe.comboId)?.name ?? '已下单'
        setRecipeLabelText(label)
        setMenuOpen(false)
        setNotice(`已下单：${label}。下一次「生成候选」按这个工序执行。`)
      }, [menuCatalog, notice, onSkill, recipe])

      const syncQueue = useCallback((next) => {
        queueRef.current = next
        setQueue(next)
      }, [])

      const persistChat = useCallback((next) => {
        setMessages(next)
        try {
          window.localStorage.setItem(chatKey, JSON.stringify(next.slice(-24)))
        } catch {
          /* storage may be unavailable */
        }
      }, [chatKey])

      const beforeOf = useCallback((paraId) => {
        const paragraph = (doc?.paragraphs ?? []).find((item) => item.id === paraId)
        return paragraph === null || paragraph === undefined ? '' : paragraph.original
      }, [doc])

      /** Send one paragraph to the model and park the candidate for a decision. */
      const generate = useCallback(async (list, index) => {
        const entry = list[index]
        if (entry === undefined) {
          setRunning(false)
          return
        }
        if (busyRef.current) return
        busyRef.current = true
        stopRef.current = false
        setRunning(true)
        setFailure('')
        setCursor(index)
        const working = list.map((item, position) => (position === index ? { ...item, status: 'running' } : item))
        syncQueue(working)
        if (onSelect !== undefined) onSelect(entry.paraId)
        try {
          const payload = await postJson(apiPath(base, '/ai/rewrite/one'), {
            paraId: entry.paraId,
            round,
            tag,
            skillId,
            methodId,
            instruction,
            recipe,
          })
          if (payload.ok !== true) {
            syncQueue(working.map((item, position) => (position === index ? { ...item, status: 'error', error: payload.error ?? '失败' } : item)))
            setFailure(`${entry.paraId}：${payload.error ?? '这一版没有拿到可用改写'}`)
            busyRef.current = false
            setRunning(false)
            return
          }
          syncQueue(working.map((item, position) => (position === index ? { ...item, status: 'candidate' } : item)))
          const shown = { ...payload, index }
          setCandidate(shown)
          if (onPreview !== undefined) onPreview({ paraId: payload.paraId, text: payload.after })
          busyRef.current = false
          setRunning(false)
          if (autoAccept === true) await applyRef.current(shown, working, index)
        } catch (error) {
          busyRef.current = false
          setRunning(false)
          setFailure(error?.message ?? String(error))
        }
      }, [autoAccept, base, instruction, methodId, onPreview, onSelect, recipe, round, skillId, syncQueue, tag])

      /** Write one accepted candidate into the round draft, then move on. */
      const applyOne = useCallback(async (item, list, index) => {
        setBusy('apply')
        try {
          await postJson(apiPath(base, '/ai/rewrite/apply'), {
            round,
            items: [{
              paraId: item.paraId,
              text: item.after,
              parts: Array.isArray(item.parts) ? item.parts : null,
              insert: typeof item.insert === 'string' ? item.insert : null,
              state: item.state,
              reason: item.reason || '按技能改写',
              source: item.fromChat === true ? 'chat' : 'skill',
              skill: item.skill ?? null,
              method: item.method ?? null,
              similarity: item.similarity ?? null,
              fidelity: item.fidelity ?? null,
            }],
          })
          const next = (list ?? queueRef.current).map((entry, position) => (position === index ? { ...entry, status: 'applied' } : entry))
          syncQueue(next)
          setCandidate(null)
          if (onPreview !== undefined) onPreview(null)
          setNotice(`${item.paraId} 已写入 draft_v${round}`)
          if (onSelect !== undefined) onSelect(item.paraId)
          if (onApplied !== undefined) await onApplied()
          await generateRef.current(next, index + 1)
        } catch (error) {
          setFailure(error?.message ?? String(error))
        } finally {
          setBusy('')
        }
      }, [base, onApplied, onPreview, onSelect, round, syncQueue])

      /** Move past the current candidate without writing it. */
      const skip = useCallback(async () => {
        const index = candidate === null ? cursor : candidate.index
        const next = queueRef.current.map((entry, position) => (position === index ? { ...entry, status: 'skipped' } : entry))
        syncQueue(next)
        setCandidate(null)
        if (onPreview !== undefined) onPreview(null)
        setNotice('已跳过这一段')
        await generateRef.current(next, index + 1)
      }, [candidate, cursor, onPreview, syncQueue])

      /** Build the queue for the chosen scope, then start generating. */
      const start = useCallback(async () => {
        setBusy('targets')
        setFailure('')
        setNotice('')
        stopRef.current = false
        if (onPreview !== undefined) onPreview(null)
        try {
          const payload = await postJson(apiPath(base, '/ai/rewrite/targets'), {
            round,
            tag,
            scope: scopeMode,
            paraIds: scopeMode === 'doc' ? [] : (selection.length > 0 ? selection : (paragraphId === null ? [] : [paragraphId])),
            limit: 40,
            floor: 0,
          })
          if (payload.ok !== true) {
            setFailure(payload.error ?? '拿不到改写目标')
            return
          }
          if (payload.total === 0) {
            const rejected = (payload.rejected ?? []).map((item) => `${item.paraId}：${item.reason}`).join('；')
            setFailure(rejected.length > 0 ? rejected : '这个范围里没有可改写的段落')
            return
          }
          const list = payload.targets.map((item) => ({ ...item, status: 'pending' }))
          syncQueue(list)
          setCandidate(null)
          setCursor(0)
          setNotice(`队列 ${list.length} 段（可选 ${payload.candidates ?? list.length} 段）`)
          await generateRef.current(list, 0)
        } catch (error) {
          setFailure(error?.message ?? String(error))
        } finally {
          setBusy('')
        }
      }, [base, generateRef, onPreview, paragraphId, round, scopeMode, selection, syncQueue, tag])

      const stop = useCallback(() => {
        stopRef.current = true
        setRunning(false)
        setNotice('已停止；当前候选还留着，可以继续采用或跳过')
      }, [])

      const regenerate = useCallback(async () => {
        if (candidate === null) return
        const index = candidate.index
        const list = queueRef.current.map((entry, position) => (position === index ? { ...entry, status: 'pending' } : entry))
        syncQueue(list)
        setCandidate(null)
        if (onPreview !== undefined) onPreview(null)
        await generateRef.current(list, index)
      }, [candidate, onPreview, syncQueue])

      /** One conversation turn about the selected paragraph(s). */
      const send = useCallback(async () => {
        const text = input.trim()
        if (text.length === 0 || busy !== '') return
        const focus = candidate === null ? (selection[0] ?? paragraphId) : candidate.paraId
        if (focus === null || focus === undefined) {
          setFailure('先在左边点一段，再和模型讨论')
          return
        }
        const paraIds = scopeMode === 'multi' && selection.length > 0 ? selection : [focus]
        const history = [...messages, { role: 'user', text }]
        persistChat(history)
        setInput('')
        setBusy('chat')
        setFailure('')
        try {
          const payload = await postJson(apiPath(base, '/ai/chat'), {
            paraIds,
            scope: scopeMode === 'doc' ? 'doc' : paraIds.length > 1 ? 'multi' : 'single',
            round,
            tag,
            skillId,
            methodId,
            messages: history.slice(-12),
          })
          const reply = typeof payload.reply === 'string' ? payload.reply : ''
          persistChat([...history, { role: 'assistant', text: reply.length > 0 ? reply : '（模型没有返回内容）' }])
          if (typeof payload.suggestion === 'string' && payload.suggestion.length > 0) {
            const shown = {
              paraId: focus,
              before: beforeOf(focus),
              after: payload.suggestion,
              reason: '对话里给出的候选改写',
              state: payload.suggestionState ?? 'UNVERIFIED',
              fidelity: payload.suggestionFidelity ?? null,
              similarity: payload.suggestionSimilarity ?? null,
              skill: null,
              method: null,
              index: cursor < 0 ? 0 : cursor,
              fromChat: true,
            }
            setCandidate(shown)
            if (onPreview !== undefined) onPreview({ paraId: focus, text: payload.suggestion })
          }
          if (payload.ok !== true) setFailure(payload.error ?? '模型调用失败')
        } catch (error) {
          setFailure(error?.message ?? String(error))
        } finally {
          setBusy('')
        }
      }, [base, beforeOf, busy, candidate, cursor, input, messages, methodId, onPreview, paragraphId, persistChat, round, scopeMode, selection, skillId, tag])

      /** Translate one sentence into an operation on the console. */
      const command = useCallback(async () => {
        const text = input.trim()
        if (text.length === 0 || busy !== '') return
        setBusy('intent')
        setFailure('')
        const history = [...messages, { role: 'user', text }]
        persistChat(history)
        setInput('')
        try {
          const pending = queueRef.current.filter((entry) => entry.status === 'pending').map((entry) => entry.paraId)
          const payload = await postJson(apiPath(base, '/ai/rewrite/intent'), {
            text,
            state: {
              currentParaId: candidate === null ? null : candidate.paraId,
              pending,
              applied: queueRef.current.filter((entry) => entry.status === 'applied').length,
              skipped: queueRef.current.filter((entry) => entry.status === 'skipped').length,
              running,
            },
          })
          persistChat([...history, { role: 'assistant', text: `【${payload.action}】${payload.reply ?? ''}` }])
          const action = payload.action
          if (action === 'accept_current' && candidate !== null) {
            await applyRef.current(candidate, queueRef.current, candidate.index)
          } else if (action === 'accept_all') {
            setAutoAccept(true)
            if (candidate !== null) await applyRef.current(candidate, queueRef.current, candidate.index)
            else await start()
          } else if (action === 'skip') {
            await skip()
          } else if (action === 'stop') {
            stop()
          } else if (action === 'regenerate') {
            await regenerate()
          } else if (action === 'select' && Array.isArray(payload.paraIds) && payload.paraIds.length > 0) {
            const picked = payload.paraIds
            onScopeMode('multi')
            props.onSelection?.(picked)
            setNotice(`已把范围收窄到 ${picked.join('、')}，点「生成候选」开始`)
          } else if (action === 'run') {
            await start()
          }
        } catch (error) {
          setFailure(error?.message ?? String(error))
        } finally {
          setBusy('')
        }
      }, [base, busy, candidate, input, messages, onScopeMode, persistChat, props, regenerate, running, skip, start, stop])

      generateRef.current = generate
      applyRef.current = applyOne

      const applied = queue.filter((entry) => entry.status === 'applied').length
      const skipped = queue.filter((entry) => entry.status === 'skipped').length
      const failed = queue.filter((entry) => entry.status === 'error').length
      const total = queue.length
      const done = applied + skipped + failed
      const progress = total === 0 ? 0 : done / total
      const activeSkill = skills.find((skill) => skill.id === skillId) ?? null
      const activeMethod = methods.find((method) => method.id === methodId) ?? null
      // Only a few primary skills stay on the surface; the long tail lives in one
      // select. The active skill always keeps a chip so the current choice is visible.
      const PRIMARY_SKILLS = ['polish-academic-zh', 'aigc-reduce', 'cnki-aigc', 'blader-humanizer']
      const primarySkills = PRIMARY_SKILLS
        .map((id) => skills.find((skill) => skill.id === id))
        .filter((skill) => skill !== undefined)
      if (activeSkill !== null && !primarySkills.some((skill) => skill.id === activeSkill.id)) {
        primarySkills.splice(Math.max(0, primarySkills.length - 1), 1, activeSkill)
      }
      const restSkills = skills.filter((skill) => !primarySkills.some((primary) => primary.id === skill.id))

﻿      const inCourse = (course, id) => (recipe?.[course] ?? []).includes(id)
      const courses = menuCatalog?.courses ?? []
      const menuSheet = menuOpen === true ? e(
        'div',
        { className: 'sop-menu-mask', onClick: () => setMenuOpen(false) },
        e(
          'div',
          { className: 'sop-menu', onClick: (event) => { event.stopPropagation() } },
          e(
            'div',
            { className: 'sop-menu-head' },
            e('span', { className: 'sop-menu-title' }, '点菜 · 技能搭配'),
            e('span', { className: 'sop-menu-sub' }, '前菜 → 正菜 → 收尾，按工序执行；顺序不可对调（先结构、后替换）'),
          ),
          courses.length === 0
            ? e('div', { className: 'sop-menu-reason' }, '配方目录加载中……')
            : courses.map((course) => e(
              'div',
              { key: course.id, className: 'sop-menu-course' },
              e(
                'div',
                { className: 'sop-menu-course-head' },
                e('span', { className: 'sop-menu-course-name' }, course.name),
                e('span', { className: 'sop-menu-course-hint' }, course.hint ?? ''),
              ),
              e(
                'div',
                { className: 'sop-menu-grid' },
                (course.items ?? []).map((item) => e(
                  'label',
                  { key: item.id, className: 'sop-menu-item', 'data-on': String(inCourse(course.id, item.id)) },
                  e('input', {
                    type: 'checkbox',
                    checked: inCourse(course.id, item.id),
                    onChange: () => toggleCourseItem(course.id, item.id),
                  }),
                  e(
                    'span',
                    null,
                    e('span', { className: 'sop-menu-item-name' }, item.name),
                    e('span', { className: 'sop-menu-item-note' }, `｜${item.skillId}`),
                    e('div', { className: 'sop-menu-item-note' }, item.note ?? ''),
                  ),
                )),
              ),
            )),
          e(
            'div',
            { className: 'sop-menu-course' },
            e(
              'div',
              { className: 'sop-menu-course-head' },
              e('span', { className: 'sop-menu-course-name' }, '已验证配方（一键下单）'),
              e('span', { className: 'sop-menu-course-hint' }, '实测 Δfused 为负=下降；数值密集段属免疫区'),
            ),
            e(
              'div',
              { className: 'sop-menu-combos' },
              (menuCatalog?.recommended ?? []).map((combo) => e(
                'button',
                {
                  key: combo.id,
                  type: 'button',
                  className: 'sop-menu-combo',
                  'data-on': String(recipe?.comboId === combo.id),
                  title: combo.useWhen,
                  onClick: () => applyCombo(combo),
                },
                `${combo.name}（${combo.mean > 0 ? '+' : ''}${combo.mean.toFixed(3)}）`,
              )),
            ),
          ),
          recipeReason.length > 0 ? e('div', { className: 'sop-menu-reason' }, recipeReason) : null,
          e(
            'div',
            { className: 'sop-menu-foot' },
            e(
              'button',
              {
                type: 'button',
                className: 'sop-menu-ghost',
                disabled: recipeBusy,
                onClick: () => { void askAiRecipe() },
              },
              recipeBusy ? 'AI 正在挑……' : '让 AI 挑选',
            ),
            e('span', { className: 'sop-menu-foot-spacer' }),
            e('button', { type: 'button', className: 'sop-menu-ghost', onClick: () => setMenuOpen(false) }, '关闭'),
            e('button', { type: 'button', className: 'sop-menu-primary', onClick: () => placeOrder() }, '下单'),
          ),
        ),
      ) : null

      const crumbRow = (label, items, value, onChange) => e(
        'div',
        { className: 'sop-crumbs' },
        e('span', { className: 'sop-crumbs-label' }, label),
        items.map((item) => e(
          'button',
          {
            key: item.id,
            type: 'button',
            className: 'sop-crumb',
            title: item.hint ?? '',
            'data-active': String(item.id === value),
            'data-disabled': String(item.available === false),
            onClick: () => { if (item.available !== false) onChange(item.id) },
          },
          item.name,
        )),
      )

return e(
        'div',
        { className: 'sop-console' },
        menuSheet,
        e(
          'div',
          { className: 'sop-toolbar' },
          e(
            'button',
            {
              type: 'button',
              className: 'sop-menu-btn',
              'data-open': String(menuOpen),
              title: activeSkill === null ? '点菜：按前菜 / 正菜 / 收尾搭配技能' : `${activeSkill.tag}｜${activeSkill.hint ?? ''}`,
              onClick: () => { void openMenu() },
            },
            e('span', null, '🍽'),
            e('span', { className: 'sop-menu-btn-label' }, recipeLabelText),
          ),
          e(
            'select',
            {
              className: 'sop-select sop-bar-method',
              value: methodId,
              title: activeMethod === null ? '' : activeMethod.hint ?? '',
              onChange: (event) => { if (onMethod !== undefined) onMethod(event.target.value) },
            },
            (methods.length === 0 ? [{ id: 'rewrite', name: '整段重写' }] : methods)
              .map((method) => e('option', { key: method.id, value: method.id }, method.name)),
          ),
          e(
            'div',
            { className: 'sop-bar-scope' },
            [['single', '单段'], ['multi', '多段'], ['doc', '全文']].map(([value, label]) => e(
              'button',
              {
                key: value,
                type: 'button',
                className: 'sop-pill',
                'data-active': String(scopeMode === value),
                title: value === 'multi' ? `已选 ${selection.length} 段` : '',
                onClick: () => { if (onScopeMode !== undefined) onScopeMode(value) },
              },
              value === 'multi' && selection.length > 0 ? `${label} ${selection.length}` : label,
            )),
          ),
          e('div', { className: 'sop-head-spacer' }),
          e(
            'button',
            {
              type: 'button',
              className: 'sop-pill',
              'data-active': String(panel === 'ctx'),
              title: ctxInfo === null ? '装载上下文' : ctxInfo.line,
              onClick: () => setPanel(panel === 'ctx' ? '' : 'ctx'),
            },
            ctxBusy ? '装载中' : ctxInfo === null ? '① 装载' : `① ${(Number(ctxInfo.chars ?? 0) / 1000).toFixed(1)}K`,
          ),
          e(
            'button',
            {
              type: 'button',
              className: 'sop-pill',
              'data-active': String(panel === 'more'),
              title: '队列 / 统一要求 / 自动采用',
              onClick: () => setPanel(panel === 'more' ? '' : 'more'),
            },
            total > 0 ? `队列 ${done}/${total}` : '⚙',
          ),
        ),
        panel === 'ctx'
          ? e(
            'div',
            { className: 'sop-sheet' },
            e('div', { className: 'sop-ctx-head' },
              e('span', { className: 'sop-ctx-step' }, '① 装载上下文'),
              e('span', { className: 'sop-ctx-line' }, ctxBusy
                ? '正在装载…'
                : ctxInfo === null
                  ? (paragraphId === null ? '先在左边点中一段' : '装载失败，可重试')
                  : ctxInfo.line),
              e('div', { className: 'sop-head-spacer' }),
              e(Button, { kind: 'ghost', onClick: () => { void loadContext() }, disabled: ctxBusy }, '重新装载')),
            ctxInfo === null ? null : e('div', { className: 'sop-ctx-body' },
              e('span', { className: 'sop-ctx-chip' }, `铁律 ${ctxInfo.loaded?.rules ?? 0} 字`),
              e('span', { className: 'sop-ctx-chip' }, `技能规则 ${ctxInfo.loaded?.skill ?? 0} 字`),
              e('span', { className: 'sop-ctx-chip' }, `方式 ${ctxInfo.loaded?.method ?? 0} 字`),
              (ctxInfo.files ?? []).length === 0 ? null : e('span', { className: 'sop-ctx-chip', 'data-tone': 'file' }, `技能附件 ${ctxInfo.files.length}`),
              e('span', { className: 'sop-ctx-chip' }, `合计 ${(Number(ctxInfo.chars ?? 0) / 1000).toFixed(1)}K · ≈${ctxInfo.approxTokens ?? 0} tokens`)),
            ctxInfo === null || (ctxInfo.sections ?? []).length === 0 ? null : e('div', { className: 'sop-ctx-body' },
              ctxInfo.sections.slice(0, 10).map((title) => e('span', { key: title, className: 'sop-ctx-chip', title }, `§ ${title}`))),
            ctxInfo === null || (ctxInfo.files ?? []).length === 0 ? null : e('div', { className: 'sop-ctx-body' },
              ctxInfo.files.map((file) => e('span', {
                key: file.path,
                className: 'sop-ctx-chip',
                'data-tone': 'file',
                title: (file.sections ?? []).join(' / '),
              }, `${String(file.path).split('/').pop()} ${file.chars} 字`))),
            ctxInfo === null || (ctxInfo.notes ?? []).length === 0 ? null : e('div', { className: 'sop-ctx-note' }, ctxInfo.notes.join('；')),
          )
          : null,
        panel === 'more'
          ? e(
            'div',
            { className: 'sop-sheet' },
            e('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              e(Button, { kind: 'primary', onClick: () => { void start() }, disabled: busy !== '' || running }, busy === 'targets' ? '准备队列…' : (total === 0 ? (scopeMode === 'doc' ? '开始全文连续修改' : '生成候选') : '重新生成队列')),
              candidate === null ? null : e(Button, { onClick: () => { void regenerate() }, disabled: busy !== '' }, '重写这一段'),
              running ? e(Button, { kind: 'danger', onClick: stop }, '停止') : null,
              e('label', { className: 'sop-lock' },
                e('input', { type: 'checkbox', checked: autoAccept, onChange: () => setAutoAccept(!autoAccept) }),
                '自动采用'),
              total > 0 ? e(Badge, { tone: 'muted' }, `${done}/${total} 段`) : null),
            e('div', { className: 'sop-instr', style: { marginTop: 8 } },
              e('div', { className: 'sop-chip-hint' }, '这一轮的统一要求（可留空）'),
              e('input', {
                className: 'sop-input',
                value: instruction,
                placeholder: '例如「术语不动，只拆长句」',
                onChange: (event) => setInstruction(event.target.value),
              })),
            total === 0
              ? e('div', { className: 'sop-chip-hint', style: { marginTop: 8 } }, '还没有队列：先点「生成候选」。')
              : e('div', { style: { marginTop: 8 } },
                e('div', { className: 'sop-progress' }, e('i', { style: { width: `${progress * 100}%` } })),
                e('div', { className: 'sop-queue', style: { marginTop: 6 } }, queue.map((entry) => e(
                  'button',
                  {
                    key: entry.paraId,
                    type: 'button',
                    className: 'sop-queue-row',
                    'data-status': entry.status === 'candidate' ? 'current' : entry.status === 'running' ? 'current' : entry.status,
                    onClick: () => { if (onSelect !== undefined) onSelect(entry.paraId) },
                  },
                  e('span', { className: 'sop-mono', style: { width: 44 } }, entry.paraId),
                  e('span', { style: { width: 46, fontVariantNumeric: 'tabular-nums' } }, entry.fused === null ? '—' : fixed(entry.fused, 2)),
                  e('span', { style: { flex: '1 1 auto' } }, entry.status === 'applied' ? '已采用' : entry.status === 'skipped' ? '已跳过' : entry.status === 'candidate' ? '待决定' : entry.status === 'running' ? '生成中' : entry.status === 'error' ? (entry.error ?? '失败') : '排队'),
                )))),
          )
          : null,
        e(
          'div',
          { className: 'sop-conv' },
          e(
            'div',
            { className: 'sop-conv-stream', ref: streamRef },
            messages.length === 0 && candidate === null
              ? e('div', { className: 'sop-conv-empty' },
                e('div', { className: 'sop-conv-hero' }, '和模型说一句话，开始改这一段'),
                e('div', { className: 'sop-conv-hint' },
                  '「把这一段的排比拆开，别加数据」——按你选的技能改；\n「跳过，下一段」——直接往下走；\n「剩下的都采用」——交给它按队列执行。'))
              : null,
            ...messages.map((message, index) => e(
              'div',
              { key: `${message.role}-${index}`, className: 'sop-bubble', 'data-role': message.role },
              message.role === 'assistant' ? stripSuggestionFence(message.text) : message.text,
            )),
            busy === 'chat' || busy === 'intent'
              ? e('div', { className: 'sop-bubble', 'data-role': 'assistant' }, e(Spinner, { margin: 6 }), busy === 'chat' ? '模型正在回答…' : '正在解析你的指令…')
              : null,
            candidate === null
              ? null
              : e(
                'div',
                { className: 'sop-bubble sop-bubble-cand', 'data-role': 'assistant' },
                e('div', { className: 'sop-cand-head' },
                  e('b', null, `候选 · ${candidate.paraId}`),
                  e(Badge, { tone: toneOfState(candidate.state) }, candidate.state ?? '—'),
                  e(Badge, { tone: 'muted' }, `${(candidate.before ?? '').length}→${(candidate.after ?? '').length} 字`),
                  candidate.similarity === null || candidate.similarity === undefined ? null : e(Badge, { tone: candidate.similarity > 0.86 ? 'warn' : 'ok' }, `相似度 ${pct(candidate.similarity, 0)}`),
                  candidate.fidelity === null || candidate.fidelity === undefined
                    ? null
                    : e(Badge, { tone: candidate.fidelity.ok ? 'ok' : 'high' },
                      candidate.fidelity.ok ? '保真通过' : `保真：${(candidate.fidelity.reasons ?? []).join('；')}`),
                  candidate.skill === null || candidate.skill === undefined ? null : e(Badge, { tone: 'muted' }, candidate.skill.name),
                  candidate.method === null || candidate.method === undefined ? null : e(Badge, { tone: 'muted' }, candidate.method.name),
                  candidate.autoScience === true
                    ? e(Badge, { tone: 'warn' }, `受保护字段 ${pct(candidate.protectedRatio, 0)} → 科研解读`)
                    : null,
                  candidate.structural === true
                    ? e(Badge, { tone: 'warn' }, `结构改写：${(candidate.parts ?? []).length} 段${typeof candidate.insert === 'string' && candidate.insert.length > 0 ? ' + 插 1 段解释' : ''}`)
                    : null,
                  candidate.recipe === null || candidate.recipe === undefined || !Array.isArray(candidate.recipe.main) || candidate.recipe.main.length === 0
                    ? null
                    : e(Badge, { tone: 'muted' }, `配方 ${candidate.recipe.main.join('+')}`)),
                e('div', { className: 'sop-cand-cols' },
                  e('div', null,
                    e('div', { className: 'sop-diff-label' }, '修改前'),
                    e('div', { className: 'sop-cand-col' }, candidate.before ?? '（没选中段，原文见纸面）')),
                  e('div', null,
                    e('div', { className: 'sop-diff-label' }, '修改后'),
                    e('div', { className: 'sop-cand-col', 'data-side': 'after' }, candidate.after ?? ''))),
                e('div', { style: { marginTop: 8 } },
                  e('div', { className: 'sop-card-title' }, '逐句差异'),
                  e(SentenceDiff, { before: candidate.before ?? '', after: candidate.after ?? '' })),
                candidate.reason ? e('div', { className: 'sop-note', style: { marginTop: 6 } }, candidate.reason) : null,
                e(
                  'div',
                  { className: 'sop-console-actions', style: { marginTop: 8 } },
                  e(Button, { kind: 'primary', onClick: () => { void applyOne(candidate, queueRef.current, candidate.index) }, disabled: busy !== '' }, busy === 'apply' ? '写入中…' : '采用，替换原文'),
                  e(Button, { onClick: () => { void skip() }, disabled: busy !== '' }, '跳过这一段'),
                  e(Button, { onClick: () => { void regenerate() }, disabled: busy !== '' }, '换个改法'),
                ),
              ),
            failure.length > 0 ? e('div', { className: 'sop-warn' }, failure) : null,
            notice.length > 0 ? e('div', { className: 'sop-note', style: { color: 'var(--dsw-alias-state-success-primary)' } }, notice) : null,
          ),
          e(
            'div',
            { className: 'sop-compose' },
            e('textarea', {
              value: input,
              placeholder: '说一句要怎么改，或「跳过，下一段」「剩下的都采用」；Ctrl/⌘ + Enter 发送',
              onChange: (event) => setInput(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault()
                  void send()
                }
              },
            }),
            e(
              'div',
              { className: 'sop-compose-actions' },
              e(Button, { kind: 'primary', onClick: () => { void send() }, disabled: busy !== '' || input.trim().length === 0 }, '讨论'),
              e(Button, { onClick: () => { void command() }, disabled: busy !== '' || input.trim().length === 0 }, '执行'),
            ),
          ),
          e(
            'div',
            { className: 'sop-quick' },
            e(Button, { kind: total === 0 ? 'primary' : undefined, onClick: () => { void start() }, disabled: busy !== '' || running }, busy === 'targets' ? '准备队列…' : (total === 0 ? (scopeMode === 'doc' ? '开始全文连续修改' : '生成候选') : '重新生成队列')),
            candidate === null ? null : e(Button, { onClick: () => { void applyOne(candidate, queueRef.current, candidate.index) }, disabled: busy !== '' }, '采用当前'),
            candidate === null ? null : e(Button, { onClick: () => { void skip() }, disabled: busy !== '' }, '跳过'),
            candidate === null ? null : e(Button, { onClick: () => { void regenerate() }, disabled: busy !== '' }, '换改法'),
            running ? e(Button, { kind: 'danger', onClick: stop }, '停止') : null,
            total > 0 && running === false ? e(Button, { onClick: () => { void start() }, disabled: busy !== '' }, '继续下一段') : null,
          ),
        ),
      )
    }


    /**
     * Hide the model's suggestion fence from the bubble text, since the candidate
     * card below the conversation already shows it.
     * @param {string} text - assistant text.
     * @returns {string} text without the fence block.
     */
    function stripSuggestionFence(text) {
      if (typeof text !== 'string') return ''
      const replaced = text.replace(/```(?:suggestion|改写|候选改写)[\s\S]*?```/gi, '（候选改写见下方）')
      return replaced.trim().length === 0 ? '（空）' : replaced
    }

    /** Chinese labels for the engine's machine checks. */
    const CHECK_LABELS = {
      protected: '保护片段未改动',
      numbers: '数字与百分比一致',
      p_values: 'p 值与统计量一致',
      citations: '引用标记完整',
      terms: '专业术语未替换',
      style: '语体（书面/口语）',
      residual: '残留机器痕迹',
      unsupported_claims: '无依据论断',
      structure: '结构与标题未变',
      change_ratio: '正文修改率区间',
      three_states_complete: '三态标注齐全',
      no_unresolved: '无未解决段落',
    }

    /** Chinese labels for the three verification states. */
    const STATE_LABELS = {
      VERIFIED: '已核验',
      UNVERIFIED: '未通过',
      AUTHOR_INPUT_NEEDED: '待作者补依据',
      MANUAL: '作者手改',
      UNKNOWN: '未判定',
    }

    /**
     * Chinese label for one machine check.
     * @param {string} key - engine key.
     * @returns {string} label.
     */
    function checkLabel(key) {
      return CHECK_LABELS[key] ?? String(key)
    }

    /**
     * Chinese label for one verification state.
     * @param {string} state - engine state.
     * @returns {string} label.
     */
    function stateLabel(state) {
      return STATE_LABELS[state] ?? String(state ?? '—')
    }

/** 门禁判据归类：格式/保真、AI 率、判别器一致性、展示项各归各栏。 */
    function gateCategory(name, advisory) {
      if (advisory === true) return '仅展示（不否决）'
      const label = String(name ?? '')
      if (['综合分', '单段最高', 'top20均值', 'high_frac'].includes(label)) return 'AI 率'
      if (['mean_disagree', 'd2_disagree_frac'].includes(label)) return '判别器一致性'
      if (label === 'change_ratio') return '展示项'
      return '保真与格式'
    }

    /**
     * Page 03: 复核与门禁合成一页。
     *
     * 左边是改后的正文，右边一次给全三件事：保真复核（三态、逐段结论、原文对照）、
     * 门禁判据（AI 率、格式与结构、判别器一致性）以及这一轮的失败项与下一轮范围。
     * 前端不再单独保留门禁页面：门禁结论就是这一页的右半部分。
     * @param {object} props - injected services and page state.
     * @returns {any} React tree.
     */
    function ReviewPage(props) {
      const { base, snapshot, navigate } = props
      const maxRound = Math.max(1, ...(snapshot?.rounds?.rounds ?? [1]))
      const [round, setRound] = useState(props.focus?.round ?? maxRound)
      const [scope, setScope] = useState('body')
      const [selected, setSelected] = useState(props.focus?.paraId ?? null)
      const [localError, setLocalError] = useState('')
      const { data, error, loading, reload } = usePoll(`${base}/review?round=${round}`, 10000, true)
      const docPoll = usePoll(`${base}/document?round=${round}`, 20000, true)
      const job = useJobPoll(base)

      useEffect(() => {
        if (props.focus?.round !== undefined) setRound(props.focus.round)
      }, [props.focus?.round])

      const run = useCallback(async () => {
        setLocalError('')
        try {
          await postJson(apiPath(base, '/ai/review'), { round })
          await reload()
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
        }
      }, [base, round, reload])

      const prepareNext = useCallback(async () => {
        setLocalError('')
        try {
          await postJson(apiPath(base, '/engine'), { cmd: 'plan', round, tag: data?.tag ?? `v${round}` })
          await reload()
          navigate('detect', { sideTab: 'edit' })
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
        }
      }, [base, data?.tag, navigate, reload, round])

      const jump = useCallback((paraId) => {
        setSelected(paraId)
        const element = document.getElementById(`sop-para-${paraId}`)
        if (element !== null) element.scrollIntoView({ block: 'center', behavior: 'smooth' })
      }, [])

      // 一键链：重新检测（stage→review→gate）与 一键 AI 修复机检（挑未过段改写→重跑三步）。
      const repair = snapshot?.repair ?? null
      const repairing = repair?.status === 'running'
      const engineRunning = snapshot?.pipeline?.running === true
      const recheck = useCallback(async () => {
        setLocalError('')
        try {
          await postJson(apiPath(base, '/review/recheck'), { round, tag: data?.tag ?? `v${round}` })
          await reload()
          await snapshot?.reload?.()
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
        }
      }, [base, data?.tag, reload, round, snapshot])
      const repairMachine = useCallback(async () => {
        setLocalError('')
        try {
          await postJson(apiPath(base, '/review/repair'), { round, tag: data?.tag ?? `v${round}`, maxParas: 6 })
          await reload()
          await snapshot?.reload?.()
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
        }
      }, [base, data?.tag, reload, round, snapshot])
      const runGate = useCallback(async () => {
        setLocalError('')
        try {
          await postJson(apiPath(base, '/engine'), { cmd: 'gate', round, tag: data?.tag ?? `v${round}` })
          await reload()
        } catch (failure) {
          setLocalError(failure?.message ?? String(failure))
        }
      }, [base, data?.tag, reload, round])

      const doc = docPoll.data
      const paragraphs = doc?.paragraphs ?? []
      const selectedParagraph = useMemo(
        () => paragraphs.find((item) => item.id === selected) ?? null,
        [paragraphs, selected],
      )

      const head = e(
        'div',
        { className: 'sop-page-head' },
        e('div', { className: 'sop-page-title' }, '复核与门禁'),
        e('div', { className: 'sop-page-hint' }, '左边是改后的正文，右边是保真判据 + 门禁判据（AI 率、格式、判别器一致性）；每段都能看到原文'),
        e('div', { className: 'sop-head-spacer' }),
        e(Tabs, {
          items: Array.from({ length: Math.max(1, maxRound) }, (_, index) => ({ value: index + 1, label: `第 ${index + 1} 轮` })),
          value: round,
          onChange: setRound,
        }),
        e(Tabs, {
          items: [{ value: 'body', label: '正文' }, { value: 'all', label: '整篇' }],
          value: scope,
          onChange: setScope,
        }),
        e(Button, { onClick: () => { void reload() } }, '刷新'),
        e(Button, { onClick: () => { void recheck() }, disabled: engineRunning || repairing || loading }, engineRunning ? '检测中…' : '重新检测'),
        e(Button, { kind: 'primary', onClick: () => { void repairMachine() }, disabled: repairing || engineRunning || loading }, repairing ? '修复中…' : '一键 AI 修复机检'),
        e(Button, { onClick: () => navigate('deliver') }, '去交付'),
      )

      if (error.length > 0) {
        return e('div', null, head, e(Empty, { title: '这一轮还没有复核结果', hint: error }))
      }
      if (loading === true && data === null) return e('div', null, head, e('div', { className: 'sop-note' }, '加载中…'))
      if (data === null) return e('div', null, head, e(Empty, null))

      const ai = data.ai
      const running = job.data?.ai?.status === 'running' && job.data?.ai?.kind === 'review'
      const stateCounts = data.stateCounts ?? {}
      const totalStates = Object.values(stateCounts).reduce((sum, value) => sum + Number(value ?? 0), 0) || 1
      const perPara = data.perPara ?? []
      const item = perPara.find((entry) => entry.paraId === selected) ?? perPara[0] ?? null

      const gate = data.gate ?? null
      const metrics = gate?.metrics ?? {}
      const composite = metrics['综合分'] ?? metrics.composite
      const verdict = gate?.verdict ?? '—'
      const gateTone = verdict === 'PASS' ? 'ok' : verdict === 'UNCONVERGED' ? 'warn' : verdict === '—' ? 'muted' : 'high'
      const tagRole = (list, advisory) => (Array.isArray(list) ? list.map((row) => ({ ...row, advisory })) : [])
      const items = [
        ...tagRole(gate?.textItems, false),
        ...tagRole(gate?.reliabilityItems, false),
        ...tagRole(gate?.advisoryItems, true),
      ]
      const failItems = gate?.failItems ?? []
      // 门禁在整篇口径下算，名单里会带封面/摘要/目录段；页面上只认正文段。
      const bodyIds = new Set(paragraphs
        .filter((entry) => entry.inBody === true && entry.kind !== 'heading' && entry.protected !== true)
        .map((entry) => entry.id))
      const onlyBody = (ids) => {
        const list = Array.isArray(ids) ? ids : []
        return bodyIds.size === 0 ? list : list.filter((id) => bodyIds.has(id))
      }
      const stillHot = onlyBody(gate?.stillHot)
      const missed = onlyBody(gate?.missed)
      const reviewProblem = onlyBody(gate?.reviewProblem)
      const residualIds = onlyBody(Object.keys(data.residual ?? {}))
      const fidelityFail = perPara.filter((entry) => entry.state !== 'VERIFIED' && entry.state !== 'MANUAL').map((entry) => entry.paraId)
      const failGroups = [
        { key: '保真未过', ids: fidelityFail },
        { key: '待作者补', ids: perPara.filter((entry) => entry.state === 'AUTHOR_INPUT_NEEDED').map((entry) => entry.paraId) },
        { key: '残留痕迹', ids: residualIds },
        { key: '仍偏高', ids: stillHot },
        { key: '漏改', ids: missed },
        { key: '复核报问题', ids: reviewProblem },
      ].filter((group) => group.ids.length > 0)
      const failSet = new Set(failGroups.flatMap((group) => group.ids))
      const passedIds = paragraphs
        .filter((entry) => entry.inBody === true && entry.kind !== 'heading' && entry.protected !== true)
        .map((entry) => entry.id)
        .filter((id) => !failSet.has(id))
      const categories = ['保真与格式', 'AI 率', '判别器一致性', '展示项', '仅展示（不否决）']
      const gateMissing = gate === null
      const gateHint = data.machinePass === true
        ? '机检已通过，但这一轮还没执行 gate（可能就是没点过）'
        : `机检未通过（${(data.issues ?? []).slice(0, 6).join('、') || '有未过段'}），门禁因此不会给结论；先修掉这些段再重检`
      const repairItems = Array.isArray(repair?.items) ? repair.items : []

      return e(
        'div',
        { className: 'sop-page' },
        head,
        e(
          'div',
          { className: 'sop-metrics' },
          e(Metric, {
            label: '机检结论',
            value: data.machinePass ? '通过' : '未通过',
            color: data.machinePass ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)',
            sub: `语体${data.stylePass ? '通过' : '未通过'}`,
          }),
          e(Metric, {
            label: `通过段 ${data.nPass ?? 0}`,
            value: `${bodyIds.size === 0 ? (data.nPass ?? 0) : passedIds.length}`,
            sub: `共复核 ${data.reviewed ?? 0} 段`,
            color: 'var(--dsw-alias-state-success-primary)',
          }),
          e(Metric, { label: '未通过', value: String(data.nFail ?? 0), sub: '机检或保真失败' }),
          e(Metric, { label: '待作者补', value: String(data.nAuthorInput ?? 0), sub: '不自动编内容' }),
          e(Metric, { label: '事实漂移', value: String(data.drift ?? 0), sub: '必须为 0' }),
          e(Metric, { label: '残留痕迹段', value: String(data.residualObserved ?? 0), sub: '改写后仍有痕迹' }),
        ),
        e(
          'div',
          { className: 'sop-metrics', style: { marginTop: 8 } },
          e(Metric, { label: '综合 AI 率', value: pct(composite), sub: `门禁线 ≤ ${pct(gate?.thresholds?.T1 ?? 0.25, 0)}` }),
          e(Metric, { label: '单段最高', value: pct(metrics.max_para), sub: metrics.max_para_id ?? doc?.metrics?.bodyMaxId ?? '' }),
          e(Metric, { label: '双判别器高分歧', value: pct(metrics.d2_disagree_frac), sub: 'D2a 与 D2b 相差 > 0.35 的段占比' }),
          e(Metric, { label: '四路平均分歧', value: fixed(metrics.mean_disagree), sub: '≤ 0.30' }),
          e(Metric, { label: '正文修改率', value: pct(metrics.change_ratio_doc), sub: '本轮不设上下限，仅展示' }),
          e(Metric, {
            label: '门禁结论',
            value: gateMissing ? '待生成' : verdict,
            color: gateMissing ? 'var(--dsw-alias-state-warn-primary)' : gateTone === 'ok' ? 'var(--dsw-alias-state-success-primary)' : gateTone === 'warn' ? 'var(--dsw-alias-state-warn-primary)' : gateTone === 'muted' ? undefined : 'var(--dsw-alias-state-error-primary)',
            sub: gateMissing ? gateHint : `第 ${gate.round} 轮 · ${gate.tag} · ${fmtWhen(gate.decidedAt)}`,
          }),
        ),
        repair !== null && repair !== undefined
          ? e(
            'div',
            { className: 'sop-warn', style: { marginTop: 8 } },
            e('b', null, repairing ? `一键修复进行中 · 第 ${repair.round ?? round} 轮 · ${repair.step}` : `上次一键修复（第 ${repair.round ?? round} 轮）· ${repair.step}`),
            e('span', { className: 'sop-note', style: { marginLeft: 8 } },
              `${repair.done}/${repair.total} 段 · 未采纳 ${repair.failed}${repair.error ? ` · 错误：${repair.error}` : ''}${repair.gateNote ? ` · 门禁：${repair.gateNote}` : ''}`),
            repairItems.length > 0
              ? e('div', { style: { marginTop: 5 } }, repairItems.slice(-8).map((item, index) => e(
                'div',
                { key: `${item.paraId}-${index}`, className: 'sop-note' },
                `${item.accepted === true ? '✓ 采纳' : '× 未采纳'} ${item.paraId}${item.recipe ? ` · ${item.recipe}` : ''}${item.error ? ` · ${item.error}` : ''}`,
              )))
              : null,
          )
          : null,
        e(
          'div',
          { className: 'sop-doc-layout', 'data-fixed': 'scroll', style: { marginTop: 12 } },
          e(
            'div',
            { className: 'sop-paper-wrap' },
            doc === null
              ? e('div', { className: 'sop-paper' }, e('div', { className: 'sop-paper-empty' }, docPoll.loading ? '加载文档…' : '读不到文档'))
              : e(WordDoc, {
                base,
                doc,
                mode: 'review',
                scope,
                selected,
                onSelect: setSelected,
              }),
          ),
          e(
            'div',
            { className: 'sop-side', 'data-wide': 'true' },
            e(
              Card,
              { title: gate?.compositeOnly === true
                ? `门禁判据（综合分 ≤ ${pct(gate?.thresholds?.T1 ?? 0.25, 0)} 即通过，其余仅展示）`
                : '门禁判据（含格式与结构）' },
              items.length === 0
                ? e(
                  'div',
                  null,
                  e('div', { className: 'sop-warn', style: { marginBottom: 8 } }, gateMissing ? gateHint : '这一轮的 gate 文件里没有逐项判据（旧版本产物）。'),
                  e('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                    e(Button, { onClick: () => { void runGate() }, disabled: engineRunning }, engineRunning ? '引擎忙…' : '跑门禁'),
                    e(Button, { onClick: () => { void recheck() }, disabled: engineRunning || repairing }, '重新检测'),
                    e(Button, { kind: 'primary', onClick: () => { void repairMachine() }, disabled: repairing || engineRunning }, repairing ? '修复中…' : '一键 AI 修复机检')),
                  e('div', { className: 'sop-note', style: { marginTop: 6 } },
                    '门禁要有结论，需要三件事同时成立：这一轮的 stage 已生成、复核 machine_pass=true、并且存在 plan_v{轮次-1}（门禁读处方算计划段达标）。缺哪一步，上面的按钮就补哪一步。'),
                )
                : e('div', null, categories.map((category) => {
                  const rows = items.filter((entry) => gateCategory(entry.item, entry.advisory === true) === category)
                  if (rows.length === 0) return null
                  return e(
                    'div',
                    { key: category, style: { marginBottom: 10 } },
                    e('div', { className: 'sop-card-title' }, category),
                    e(
                      'table',
                      { className: 'sop-table' },
                      e('thead', null, e('tr', null, ['判据', '结果', '细节'].map((label) => e('th', { key: label }, label)))),
                      e('tbody', null, rows.map((entry, index) => e(
                        'tr',
                        { key: `${entry.item}-${index}` },
                        e('td', null, String(entry.item ?? '—')),
                        e('td', null, e(Badge, { tone: entry.pass === true ? 'ok' : 'high' }, entry.pass === true ? 'OK' : 'FAIL')),
                        e('td', { className: 'sop-note' }, String(entry.detail ?? '').slice(0, 90)),
                      ))),
                    ),
                  )
                })),
              failItems.length > 0
                ? e('div', { style: { marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' } },
                  e('span', { className: 'sop-note' }, '失败项：'),
                  failItems.map((name) => e(Badge, { key: name, tone: 'high' }, name)))
                : null,
              gate?.downgradeReason ? e('div', { className: 'sop-note', style: { marginTop: 6 } }, gate.downgradeReason) : null,
            ),
            e(
              Card,
              { title: `通过段 · ${bodyIds.size === 0 ? (data.nPass ?? 0) : passedIds.length} 段`, style: { marginTop: 12 } },
              e('div', { className: 'sop-note' },
                `通过=保真三态 VERIFIED 且不在门禁未过名单里（仍偏高 / 漏改 / 残留 / 复核报问题）。共复核 ${data.reviewed ?? 0} 段，` +
                `机检${data.machinePass ? '通过' : '未通过'}，门禁 ${verdict}。`),
              failGroups.length === 0
                ? e('div', { className: 'sop-note', style: { marginTop: 6, color: 'var(--dsw-alias-state-success-primary)' } }, '没有未过段')
                : e('div', { style: { marginTop: 8 } }, failGroups.map((group) => e(
                  'div',
                  { key: group.key, style: { marginBottom: 6 } },
                  e('div', { className: 'sop-note' }, `${group.key} · ${group.ids.length} 段`),
                  e('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 } },
                    group.ids.slice(0, 24).map((paraId) => e(
                      'button',
                      {
                        key: paraId,
                        type: 'button',
                        className: 'sop-btn',
                        'data-kind': 'ghost',
                        style: { padding: '0 6px' },
                        onClick: () => jump(paraId),
                      },
                      paraId,
                    )),
                    group.ids.length > 24 ? e(Badge, { key: 'more', tone: 'muted' }, `+${group.ids.length - 24}`) : null),
                ))),
              passedIds.length > 0
                ? e('div', { style: { marginTop: 6, display: 'flex', gap: 4, flexWrap: 'wrap' } },
                  passedIds.slice(0, 20).map((paraId) => e(Badge, { key: paraId, tone: 'ok' }, paraId)),
                  passedIds.length > 20 ? e(Badge, { key: 'more-pass', tone: 'muted' }, `+${passedIds.length - 20}`) : null)
                : null,
            ),
            e(
              Card,
              { title: '机检项（中文）', style: { marginTop: 12 } },
              Object.entries(data.checks ?? {}).length === 0
                ? e('div', { className: 'sop-note' }, '这一轮没有记录机检项')
                : e('div', null, Object.entries(data.checks ?? {}).map(([key, value]) => e(
                  'div',
                  { key, className: 'sop-check-row' },
                  e('b', null, checkLabel(key)),
                  typeof value === 'boolean'
                    ? e(Badge, { tone: value ? 'ok' : 'high' }, value ? '通过' : '未通过')
                    : e(Badge, { tone: 'muted' }, String(value).slice(0, 40)),
                ))),
              (data.issues ?? []).length > 0
                ? e('div', { className: 'sop-note', style: { marginTop: 8 } }, `有问题的段落：${data.issues.join('、')}`)
                : null,
            ),
            e(
              Card,
              { title: '三态分布（中文）', style: { marginTop: 12 } },
              Object.entries(stateCounts).map(([state, count]) => e(
                'div',
                { key: state, className: 'sop-chan' },
                e('div', { className: 'sop-chan-name', style: { width: 118, flex: '0 0 118px' } }, stateLabel(state)),
                e(Bar, {
                  value: Number(count) / totalStates,
                  color: state === 'VERIFIED' ? 'var(--dsw-alias-state-success-primary)' : state === 'UNVERIFIED' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-warn-primary)',
                }),
                e('div', { className: 'sop-chan-val' }, String(count)),
              )),
            ),
            e(
              Card,
              { title: '逐段结论', style: { marginTop: 12 } },
              perPara.length === 0
                ? e('div', { className: 'sop-note' }, '没有需要关注的段落')
                : e('div', { style: { maxHeight: 260, overflow: 'auto' } }, perPara.slice(0, 60).map((entry) => e(
                  'button',
                  {
                    key: entry.paraId,
                    type: 'button',
                    className: 'sop-queue-row',
                    style: { width: '100%', padding: '3px 4px' },
                    'data-status': entry.paraId === selected ? 'current' : '',
                    onClick: () => jump(entry.paraId),
                  },
                  e('span', { className: 'sop-mono', style: { width: 44 } }, entry.paraId),
                  e(Badge, { tone: toneOfState(entry.state) }, stateLabel(entry.state)),
                  e('span', { style: { flex: '1 1 auto', textAlign: 'left' } }, String(entry.reason || (entry.issues ?? []).join('；') || (entry.changed ? '有改动' : '')).slice(0, 36)),
                ))),
            ),
            e(
              Card,
              { title: `原文对照${item === null ? '' : ` · ${item.paraId}`}`, style: { marginTop: 12 } },
              item === null
                ? (selectedParagraph === null
                  ? e('div', { className: 'sop-note' }, '在左边点一段，或在上面的列表里点一段，这里显示它的原文。')
                  : e('div', null,
                    e('div', { className: 'sop-diff-label' }, `原文 · ${selectedParagraph.id}`),
                    e('div', { className: 'sop-diff-box', style: { maxHeight: 200 } }, selectedParagraph.original),
                    selectedParagraph.rewritten === null
                      ? e('div', { className: 'sop-note', style: { marginTop: 6 } }, '这一段没有改动')
                      : e('div', null,
                        e('div', { className: 'sop-diff-label', style: { marginTop: 8 } }, '修改后'),
                        e('div', { className: 'sop-diff-box', 'data-side': 'after', style: { maxHeight: 240 } }, selectedParagraph.rewritten.after))))
                : e('div', null,
                  e('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 } },
                    e(Badge, { tone: toneOfState(item.state) }, stateLabel(item.state)),
                    item.changed ? e(Badge, { tone: 'muted' }, '有改动') : null),
                  e('div', { className: 'sop-diff-label' }, '原文'),
                  e('div', { className: 'sop-diff-box', style: { maxHeight: 180 } }, item.before ?? selectedParagraph?.original ?? '（这一轮的复核结果没有存原文，可从左侧纸面查看）'),
                  e('div', { className: 'sop-diff-label', style: { marginTop: 8 } }, '修改后'),
                  e('div', { className: 'sop-diff-box', 'data-side': 'after', style: { maxHeight: 220 } }, item.after ?? '（没有改动）'),
                  e('div', { style: { marginTop: 10 } },
                    e('div', { className: 'sop-card-title' }, '逐句差异'),
                    e(SentenceDiff, { before: item.before ?? selectedParagraph?.original ?? '', after: item.after ?? '' })),
                  item.reason ? e('div', { className: 'sop-note', style: { marginTop: 6 } }, item.reason) : null),
            ),
            e(
              Card,
              { title: '模型保真复核', style: { marginTop: 12 } },
              e(
                'div',
                { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                e(Button, { kind: 'primary', onClick: () => { void run() }, disabled: running }, running ? '复核中…' : '用模型复核这一轮'),
                ai === null || ai === undefined
                  ? e('span', { className: 'sop-note' }, '还没有模型复核结果')
                  : e(Badge, { tone: 'ok' }, `已复核 ${ai.items?.length ?? 0} 段`),
                running ? e(Badge, { tone: 'warn' }, `${job.data.ai.done}/${job.data.ai.total}`) : null,
              ),
              running ? e('div', { className: 'sop-bar', style: { marginTop: 10 } }, e('i', { style: { width: `${(job.data.ai.done / Math.max(1, job.data.ai.total)) * 100}%` } })) : null,
              ai === null || ai === undefined
                ? null
                : e('div', { style: { marginTop: 10 } }, (ai.items ?? []).map((entry, index) => e(
                  'div',
                  { key: `${entry.paraId}-${index}`, className: 'sop-review-item' },
                  e('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
                    e('span', { className: 'sop-mono' }, entry.paraId),
                    e(Badge, { tone: toneOfState(entry.state) }, stateLabel(entry.state)),
                    entry.factDrift ? e(Badge, { tone: 'high' }, '事实漂移') : null,
                    entry.citationChanged ? e(Badge, { tone: 'high' }, '引用变动') : null,
                    entry.termChanged ? e(Badge, { tone: 'high' }, '术语变动') : null,
                    entry.colloquial ? e(Badge, { tone: 'warn' }, '口语化') : null),
                  e('div', { className: 'sop-note' }, entry.reason || (entry.deterministic ?? []).join('；')),
                ))),
              localError.length > 0 ? e('div', { className: 'sop-warn' }, localError) : null,
            ),
            e(
              Card,
              { title: '下一轮范围', style: { marginTop: 12 } },
              (gate?.nextScope ?? []).length === 0
                ? e('div', { className: 'sop-note' }, '没有指定重跑范围（已收敛或无需下一轮）')
                : e('div', null,
                  e('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 } },
                    (gate?.nextScope ?? []).map((paraId) => e(Badge, { key: paraId, tone: 'warn' }, paraId))),
                  (gate?.scopeReasons ?? []).length > 0
                    ? e('div', null, gate.scopeReasons.slice(0, 6).map((reason, index) => e(
                      'div',
                      { key: index, className: 'sop-note' },
                      `· ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`,
                    )))
                    : null),
              e(
                'div',
                { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 } },
                e(Button, {
                  disabled: (gate?.nextScope ?? []).length === 0,
                  onClick: () => { void prepareNext() },
                }, `为第 ${round} 轮准备定向处方`),
                e(Button, { onClick: () => navigate('detect', { sideTab: 'edit' }) }, '去下一轮改写'),
              ),
            ),
          ),
        ),
      )
    }

    /** Page 07: delivery inventory. */
    function DeliverPage(props) {
      const { base, snapshot } = props
      const { data, error, loading, reload } = usePoll(`${base}/artifacts`, 10000, true)
      const engineState = snapshot?.engineState ?? {}
      const metrics = engineState.metrics ?? {}
      const usage = data?.usage ?? {}
      const [scopes, setScopes] = useState({ archives: true, logs: true, uploads: true, intermediate: false })
      const [confirming, setConfirming] = useState(false)
      const [purging, setPurging] = useState(false)
      const [purgeResult, setPurgeResult] = useState(null)
      const [purgeError, setPurgeError] = useState('')

      const purge = useCallback(async () => {
        setPurging(true)
        setPurgeError('')
        try {
          const payload = await postJson(apiPath(base, '/purge'), { scopes })
          setPurgeResult(payload)
          setConfirming(false)
          await reload()
        } catch (failure) {
          setPurgeError(failure?.message ?? String(failure))
        } finally {
          setPurging(false)
        }
      }, [base, reload, scopes])

      const head = e(
        'div',
        { className: 'sop-page-head' },
        e('div', { className: 'sop-page-title' }, '交付'),
        e('div', { className: 'sop-page-hint' }, '终稿、证据包与验收报告'),
        e('div', { className: 'sop-head-spacer' }),
        e(Badge, { tone: engineState.status === 'completed' ? 'ok' : engineState.status === 'unconverged' ? 'warn' : 'muted' }, engineState.status ?? '未开始'),
        e(Button, { onClick: () => { void reload() } }, '刷新'),
      )

      if (error.length > 0) return e('div', null, head, e(Empty, { title: '读不到产物目录', hint: error }))
      if (loading === true && data === null) return e('div', null, head, e('div', { className: 'sop-note' }, '加载中…'))

      const groups = data?.files ?? {}
      const finalFiles = groups['08_final'] ?? []
      const acceptance = groups['09_acceptance'] ?? []

      return e(
        'div',
        null,
        head,
        e(
          'div',
          { className: 'sop-metrics' },
          e(Metric, { label: 'v0 综合率', value: pct(metrics.v0?.composite), sub: '检测起点' }),
          e(Metric, { label: 'final 综合率', value: pct(metrics[engineState.current_round ? `v${engineState.current_round}` : 'v0']?.composite ?? metrics.composite), sub: '当前最优版本' }),
          e(Metric, { label: '正文修改率', value: pct(metrics.change_ratio_doc ?? lastGateMetrics(snapshot)?.change_ratio_doc), sub: '目标 15%–45%' }),
          e(Metric, { label: '结论', value: engineState.verdict ?? '—', sub: engineState.message ?? '' }),
        ),
        e(
          Card,
          { title: '终稿', style: { marginTop: 12 } },
          finalFiles.length === 0
            ? e(Empty, { title: '还没有终稿', hint: '门禁 PASS 或三轮未收敛后才会生成 08_final' })
            : e('div', { className: 'sop-files' }, finalFiles.map((file) => e(
              'div',
              { key: file.rel, className: 'sop-file' },
              e('span', { className: 'sop-file-name' }, file.name),
              e('span', { className: 'sop-file-meta' }, `${fmtBytes(file.size)} · ${fmtWhen(file.mtime)}`),
              e('span', { className: 'sop-file-spacer' }),
              e('a', { className: 'sop-btn', href: fileUrl(base, file.rel), download: true }, '下载'),
            ))),
        ),
        e(
          Card,
          { title: '验收与证据', style: { marginTop: 12 } },
          acceptance.length === 0
            ? e('div', { className: 'sop-note' }, '还没有验收产物（sop.py verify 会生成）')
            : e('div', { className: 'sop-files' }, acceptance.map((file) => e(
              'div',
              { key: file.rel, className: 'sop-file' },
              e('span', { className: 'sop-file-name' }, file.name),
              e('span', { className: 'sop-file-meta' }, `${fmtBytes(file.size)} · ${fmtWhen(file.mtime)}`),
              e('span', { className: 'sop-file-spacer' }),
              e('a', { className: 'sop-btn', href: fileUrl(base, file.rel), download: true }, '下载'),
            ))),
        ),
        e(
          Card,
          { title: '其他阶段产物', style: { marginTop: 12 } },
          Object.entries(groups)
            .filter(([dir]) => dir !== '08_final' && dir !== '09_acceptance')
            .map(([dir, files]) => e(
              'div',
              { key: dir, style: { marginBottom: 12 } },
              e('div', { className: 'sop-card-title' }, `${dir} · ${files.length} 个文件`),
              e('div', { className: 'sop-files' }, files.slice(0, 8).map((file) => e(
                'div',
                { key: file.rel, className: 'sop-file' },
                e('span', { className: 'sop-file-name' }, file.name),
                e('span', { className: 'sop-file-meta' }, fmtBytes(file.size)),
                e('span', { className: 'sop-file-spacer' }),
                e('a', { className: 'sop-btn', href: fileUrl(base, file.rel), download: true }, '下载'),
              ))),
            )),
        ),
      e(
          Card,
          { title: '空间与历史记录', style: { marginTop: 12 } },
          e(
            'div',
            { className: 'sop-metrics' },
            e(Metric, { label: '运行归档', value: fmtBytes(usage.archives), sub: `runs/ · ${usage.files?.archives ?? 0} 个文件` }),
            e(Metric, { label: '引擎日志', value: fmtBytes(usage.logs), sub: `logs/ · ${usage.files?.logs ?? 0} 个文件` }),
            e(Metric, { label: '上传缓存', value: fmtBytes(usage.uploads), sub: `.runtime/uploads` }),
            e(Metric, { label: '中间轮次产物', value: fmtBytes(usage.intermediate), sub: '旧的 plan/draft/review/gate' }),
            e(Metric, { label: '可释放合计', value: fmtBytes(usage.total), sub: '清除后回收的空间' }),
          ),
          e('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10 } },
            [
              ['archives', '运行归档 runs/（每轮完整快照）'],
              ['logs', '引擎日志与尝试记录'],
              ['uploads', '上传与临时文件'],
              ['intermediate', '旧轮次产物（保留最新一轮）'],
            ].map(([key, label]) => e(
              'label',
              { key, className: 'sop-lock' },
              e('input', {
                type: 'checkbox',
                checked: scopes[key] === true,
                onChange: () => setScopes((current) => ({ ...current, [key]: !current[key] })),
              }),
              label,
            )),
          ),
          e('div', { className: 'sop-note', style: { marginTop: 8 } },
            '终稿 08_final、验收 09_acceptance、封存原文 01_input、配置 00_config 与最新一轮的 report/plan/draft/review/gate 永远保留。'),
          e(
            'div',
            { className: 'sop-console-actions', style: { marginTop: 10 } },
            e(
              Button,
              {
                kind: 'danger',
                disabled: purging === true,
                onClick: () => {
                  if (confirming !== true) {
                    setConfirming(true)
                    return
                  }
                  void purge()
                },
              },
              purging ? '清理中…' : confirming === true ? '再点一次确认删除' : '清除历史记录',
            ),
            confirming === true ? e(Button, { kind: 'ghost', onClick: () => setConfirming(false) }, '取消') : null,
            e('div', { className: 'sop-head-spacer' }),
            purgeResult === null
              ? null
              : e(Badge, { tone: 'ok' }, `已释放 ${fmtBytes(purgeResult.freedBytes)}`),
          ),
          purgeResult === null ? null : e('div', { className: 'sop-note', style: { marginTop: 8 } },
            `删除：${(purgeResult.removed ?? []).join('、') || '没有需要删除的内容'}`),
          purgeResult === null || (purgeResult.rescued ?? []).length === 0
            ? null
            : e('div', { className: 'sop-note', style: { marginTop: 4, color: 'var(--dsw-alias-state-success-primary)' } },
              `先把终稿搬回 live 目录：${(purgeResult.rescued ?? []).join('、')}`),
          purgeError.length > 0 ? e('div', { className: 'sop-warn', style: { marginTop: 8 } }, purgeError) : null,
        ),
      )
    }

    /** Settings page: engine paths, model selection, generation limits. */
    function SettingsPage(props) {
      const { base, snapshot, models, onRefresh } = props
      const [root, setRoot] = useState(snapshot?.root ?? '')
      const [python, setPython] = useState('')
      const [provider, setProvider] = useState(snapshot?.selection?.provider ?? '')
      const [model, setModel] = useState(snapshot?.selection?.model ?? '')
      const [temperature, setTemperature] = useState(String(snapshot?.limits?.temperature ?? 0.35))
      const [maxTokens, setMaxTokens] = useState(String(snapshot?.limits?.maxTokens ?? 2400))
      const [concurrency, setConcurrency] = useState(String(snapshot?.limits?.concurrency ?? 2))
      const [maxParas, setMaxParas] = useState(String(snapshot?.limits?.maxParasPerPass ?? 80))
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      const [error, setError] = useState('')

      useEffect(() => {
        setRoot(snapshot?.root ?? '')
        setProvider(snapshot?.selection?.provider ?? '')
        setModel(snapshot?.selection?.model ?? '')
      }, [snapshot?.root, snapshot?.selection?.provider, snapshot?.selection?.model])

      const providers = models.data?.providers ?? []
      const activeProvider = providers.find((entry) => entry.id === provider) ?? null
      const providerModels = activeProvider?.models ?? []

      const save = useCallback(async () => {
        setBusy(true)
        setError('')
        setNotice('')
        try {
          await postJson(apiPath(base, '/settings'), {
            root,
            python: python.trim().length > 0 ? python : undefined,
            provider,
            model,
            temperature: Number(temperature),
            maxTokens: Number(maxTokens),
            concurrency: Number(concurrency),
            maxParasPerPass: Number(maxParas),
          })
          setNotice('已保存，下一次调用立即生效')
          await onRefresh()
        } catch (failure) {
          setError(failure?.message ?? String(failure))
        } finally {
          setBusy(false)
        }
      }, [base, root, python, provider, model, temperature, maxTokens, concurrency, maxParas, onRefresh])

      return e(
        'div',
        null,
        e(
          'div',
          { className: 'sop-page-head' },
          e('div', { className: 'sop-page-title' }, '设置'),
          e('div', { className: 'sop-page-hint' }, '引擎路径、harness 模型与生成参数'),
        ),
        e(
          Card,
          { title: '引擎' },
          e('div', { className: 'sop-kv' },
            e('b', null, '根目录'),
            e('input', { className: 'sop-input', value: root, onChange: (event) => setRoot(event.target.value) })),
          e('div', { className: 'sop-kv', style: { marginTop: 8 } },
            e('b', null, '解释器'),
            e('input', { className: 'sop-input', value: python, placeholder: '留空沿用当前（64 位解释器路径）', onChange: (event) => setPython(event.target.value) })),
          e('div', { className: 'sop-note' },
            `当前解释器：${snapshot?.root ? '已配置' : '未配置'}。引擎要求 64 位 Python 与 CUDA 就绪，检测才跑得动。`),
        ),
        e(
          Card,
          { title: '模型（来自 harness）', style: { marginTop: 12 } },
          models.loading
            ? e('div', { className: 'sop-note' }, '读取模型目录…')
            : providers.length === 0
              ? e('div', { className: 'sop-warn' }, models.error || '当前没有可用的模型提供方')
              : e(
                'div',
                null,
                e(
                  'div',
                  { className: 'sop-row' },
                  e('div', { className: 'sop-col' },
                    e('div', { className: 'sop-note' }, '提供方'),
                    e('select', {
                      className: 'sop-select',
                      style: { width: '100%' },
                      value: provider,
                      onChange: (event) => {
                        const next = event.target.value
                        setProvider(next)
                        const found = providers.find((entry) => entry.id === next)
                        setModel(found?.models?.[0]?.id ?? '')
                      },
                    }, providers.map((entry) => e('option', { key: entry.id, value: entry.id }, entry.name)))),
                  e('div', { className: 'sop-col' },
                    e('div', { className: 'sop-note' }, '模型'),
                    e('select', {
                      className: 'sop-select',
                      style: { width: '100%' },
                      value: model,
                      onChange: (event) => setModel(event.target.value),
                    }, providerModels.map((entry) => e('option', { key: entry.id, value: entry.id }, entry.description ? `${entry.name} — ${entry.description}` : entry.name)))),
                ),
                e('div', { className: 'sop-note', style: { marginTop: 8 } },
                  '改写、处方审核、保真复核、报告解读都用这个组合。空则自动取第一个可用模型。'),
              ),
        ),
        e(
          Card,
          { title: '生成参数', style: { marginTop: 12 } },
          e(
            'div',
            { className: 'sop-row' },
            e('div', { className: 'sop-col' }, e('div', { className: 'sop-note' }, '温度'), e('input', { className: 'sop-input', value: temperature, onChange: (event) => setTemperature(event.target.value) })),
            e('div', { className: 'sop-col' }, e('div', { className: 'sop-note' }, '输出 token 上限'), e('input', { className: 'sop-input', value: maxTokens, onChange: (event) => setMaxTokens(event.target.value) })),
            e('div', { className: 'sop-col' }, e('div', { className: 'sop-note' }, '并发调用'), e('input', { className: 'sop-input', value: concurrency, onChange: (event) => setConcurrency(event.target.value) })),
            e('div', { className: 'sop-col' }, e('div', { className: 'sop-note' }, '单轮最多段数'), e('input', { className: 'sop-input', value: maxParas, onChange: (event) => setMaxParas(event.target.value) })),
          ),
          e('div', { className: 'sop-note', style: { marginTop: 8 } },
            '散文改写建议温度 0.3–0.5；并发 2–3 之间比较稳，太高容易被提供方限流。'),
        ),
        e(
          'div',
          { style: { marginTop: 14, display: 'flex', gap: 10, alignItems: 'center' } },
          e(Button, { kind: 'primary', onClick: () => { void save() }, disabled: busy }, busy ? '保存中…' : '保存'),
          notice.length > 0 ? e('span', { className: 'sop-note', style: { color: 'var(--dsw-alias-state-success-primary)' } }, notice) : null,
          error.length > 0 ? e('span', { className: 'sop-warn' }, error) : null,
        ),
      )
    }

    /* ------------------------------------------------------------------ shell */

    /**
     * Page shell: header, step navigation, routed page body.
     * @param {object} props - injected services and page state.
     * @returns {any} React tree.
     */
    function Shell(props) {
      const { base, t, navigate, layout } = props
      const [page, setPage] = useState('intake')
      const [focus, setFocus] = useState({})
      // The plugin's own step rail starts collapsed: the harness sidebar already
      // occupies the left edge, and the paper needs the width.
      const [navCollapsed, setNavCollapsed] = useState(true)
      const snapshot = usePoll(`${base}/state`, 3500, true)
      const models = usePoll(`${base}/models`, 60000, true)
      const [selectedProvider, setSelectedProvider] = useState('')
      const [selectedModel, setSelectedModel] = useState('')
      const [saveState, setSaveState] = useState('idle')

      // Opening the plugin gives the page back to the paper: if the harness
      // conversation sidebar is expanded, collapse it once. The main column's
      // left edge reports the sidebar width, so an already-collapsed rail is
      // left untouched.
      useEffect(() => {
        if (layout === undefined || layout === null || typeof layout.toggleSidebar !== 'function') return
        let timer = null
        let tries = 0
        const check = () => {
          tries += 1
          const rect = document.querySelector('.sop-root')?.getBoundingClientRect()
          const left = rect === undefined ? 0 : rect.left
          if (left > 120) {
            layout.toggleSidebar()
            return
          }
          if (tries < 6) timer = setTimeout(check, 220)
        }
        timer = setTimeout(check, 40)
        return () => { if (timer !== null) clearTimeout(timer) }
      }, [layout])

      useEffect(() => {
        const selection = snapshot.data?.selection
        if (selection === undefined || selection === null) return
        setSelectedProvider(selection.provider ?? '')
        setSelectedModel(selection.model ?? '')
      }, [snapshot.data?.selection?.provider, snapshot.data?.selection?.model])

      const go = useCallback((next, nextFocus) => {
        setPage(next)
        setFocus(nextFocus ?? {})
      }, [])

      const saveSelection = useCallback(async (provider, model) => {
        const current = snapshot.data?.selection ?? {}
        if (provider === (current.provider ?? '') && model === (current.model ?? '')) return
        setSaveState('saving')
        try {
          await postJson(apiPath(base, '/settings'), { provider, model })
          setSaveState('saved')
          await snapshot.reload()
          setTimeout(() => setSaveState('idle'), 1500)
        } catch {
          setSaveState('error')
        }
      }, [base, snapshot])

      const providers = models.data?.providers ?? []
      const activeProvider = providers.find((entry) => entry.id === selectedProvider) ?? providers[0] ?? null
      const providerModels = activeProvider?.models ?? []

      const stepState = useMemo(() => {
        const stages = snapshot.data?.engineState?.stages ?? {}
        const hasReport = (snapshot.data?.tags ?? []).length > 0
        const rounds = snapshot.data?.rounds?.rounds ?? []
        const gates = snapshot.data?.rounds?.gates ?? []
        const lastGate = gates.length > 0 ? gates[gates.length - 1] : null
        return {
          intake: snapshot.data?.input?.present ? (snapshot.data?.input?.sealed ? 'done' : 'running') : 'idle',
          report: hasReport ? 'done' : 'idle',
          detect: rounds.length > 0 ? 'done' : hasReport ? 'running' : stages.step1?.status === 'running' ? 'running' : 'idle',
          review: lastGate === null ? (rounds.length > 0 ? 'running' : 'idle') : lastGate.verdict === 'PASS' ? 'done' : 'failed',
          deliver: snapshot.data?.engineState?.status === 'completed' || snapshot.data?.engineState?.status === 'unconverged' ? 'done' : 'idle',
        }
      }, [snapshot.data])

      let body
      if (page === 'intake') body = e(IntakePage, { base, snapshot: snapshot.data, models, onRefresh: snapshot.reload, navigate: go })
      else if (page === 'report') body = e(ReportPage, { base, snapshot: snapshot.data, models, onRefresh: snapshot.reload, navigate: go, focus })
      else if (page === 'review') body = e(ReviewPage, { base, snapshot: snapshot.data, navigate: go, focus })
      else if (page === 'deliver') body = e(DeliverPage, { base, snapshot: snapshot.data, navigate: go })
      else if (page === 'settings') body = e(SettingsPage, { base, snapshot: snapshot.data, models, onRefresh: snapshot.reload })
      else body = e(DetectPage, { base, snapshot: snapshot.data, navigate: go, focus })

      const pipeline = snapshot.data?.pipeline ?? {}
      const engineState = snapshot.data?.engineState ?? {}
      const ai = snapshot.data?.job ?? null

      return e(
        'div',
        { className: 'sop-root' },
        e('style', null, CSS),
        e('style', null, SPIN_CSS),
        e(
          'header',
          { className: 'sop-head' },
          e('div', null,
            e('div', { className: 'sop-head-title' }, t('title')),
            e('div', { className: 'sop-head-sub' }, t('subtitle'))),
          e('div', { className: 'sop-head-spacer' }),
          snapshot.data?.input?.present
            ? e(Badge, { tone: 'ok' }, `${snapshot.data.input.filename ?? '已封存'} · ${snapshot.data.input.chars ?? '—'} 字`)
            : e(Badge, { tone: 'warn' }, '未封存输入'),
          pipeline.running
            ? e(Badge, { tone: 'warn' }, e(Spinner, { margin: 4 }), `引擎 ${pipeline.kind ?? ''}`)
            : null,
          ai?.status === 'running' ? e(Badge, { tone: 'warn' }, e(Spinner, { margin: 4 }), `AI ${ai.kind} ${ai.done}/${ai.total}`) : null,
          e(
            'div',
            { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            e('span', { className: 'sop-note' }, t('model')),
            e('select', {
              className: 'sop-select',
              style: { maxWidth: 150 },
              value: activeProvider?.id ?? '',
              onChange: (event) => {
                const next = event.target.value
                const found = providers.find((entry) => entry.id === next)
                const nextModel = found?.models?.[0]?.id ?? ''
                setSelectedProvider(next)
                setSelectedModel(nextModel)
                void saveSelection(next, nextModel)
              },
            }, providers.length === 0
              ? e('option', { value: '' }, '（无）')
              : providers.map((entry) => e('option', { key: entry.id, value: entry.id }, entry.name))),
            e('select', {
              className: 'sop-select',
              style: { maxWidth: 190 },
              value: selectedModel,
              onChange: (event) => {
                setSelectedModel(event.target.value)
                void saveSelection(activeProvider?.id ?? '', event.target.value)
              },
            }, providerModels.length === 0
              ? e('option', { value: '' }, '（默认）')
              : providerModels.map((entry) => e('option', { key: entry.id, value: entry.id }, entry.name))),
            saveState === 'saved' ? e(Badge, { tone: 'ok' }, t('saved')) : null,
            saveState === 'error' ? e(Badge, { tone: 'high' }, '保存失败') : null,
          ),
          layout === undefined || layout === null
            ? null
            : e(Button, {
              kind: 'ghost',
              title: '显示或隐藏左侧会话栏（打开本页时默认收起，把宽度还给纸面）',
              onClick: () => layout.toggleSidebar(),
            }, '会话栏'),
        ),
        e(
          'div',
          { className: 'sop-body' },
          e(
            'nav',
            { className: 'sop-nav', 'data-collapsed': String(navCollapsed) },
            e(
              'button',
              {
                type: 'button',
                className: 'sop-nav-toggle',
                title: navCollapsed ? '展开步骤栏' : '收起步骤栏',
                onClick: () => setNavCollapsed(!navCollapsed),
              },
              navCollapsed ? '»' : '« 收起',
            ),
            STEPS.map((step) => e(
              'button',
              {
                key: step.key,
                type: 'button',
                className: 'sop-nav-item',
                title: `${step.index} ${step.label}`,
                'data-active': String(page === step.key),
                onClick: () => go(step.key),
              },
              e('span', { className: 'sop-nav-index' }, step.index),
              e('span', { className: 'sop-nav-label' }, step.label),
              e('span', { className: 'sop-nav-state' }, stepState[step.key] === 'done' ? '●' : stepState[step.key] === 'failed' ? '▲' : stepState[step.key] === 'running' ? '◐' : ''),
            )),
            e('div', { style: { height: 1, background: 'var(--dsw-alias-border-l1)', margin: '8px 4px' } }),
            e(
              'button',
              {
                type: 'button',
                className: 'sop-nav-item',
                title: '设置',
                'data-active': String(page === 'settings'),
                onClick: () => go('settings'),
              },
              e('span', { className: 'sop-nav-index' }, '⚙'),
              e('span', { className: 'sop-nav-label' }, t('settings')),
            ),
            navCollapsed ? null : e('div', { style: { padding: '10px 10px 0' } },
              e('div', { className: 'sop-note' },
                engineState.status ? `${engineState.status}${engineState.verdict ? ` · ${engineState.verdict}` : ''}` : '等待启动')),
          ),
          e('main', { className: 'sop-main', 'data-scroll': page === 'detect' || page === 'review' ? 'off' : 'on' },
            snapshot.error.length > 0
              ? e('div', { className: 'sop-warn', style: { marginBottom: 12 } }, `接口不可用：${snapshot.error}`)
              : null,
            body),
        ),
      )
    }

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'sop-aigc: dictionaries')
        const t = ctx.locale.bind(NS)
        const base = (typeof globalThis === 'object' && globalThis.__DSH_SOP_AIGC__?.apiPrefix) || '/sop-aigc/api'

        /** Panel body wrapper so the page owns its own layout. */
        function SopPanel() {
          return e(Shell, { base, t, navigate: () => {}, layout: ctx.layout })
        }

        /** Sidebar launcher icon. */
        function SopIcon(props) {
          const size = props.size ?? 20
          return e(
            'svg',
            { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
            e('path', { d: 'M6 3h9l4 4v14H6z', stroke: 'currentColor', strokeWidth: 1.5, strokeLinejoin: 'round' }),
            e('path', { d: 'M9 9h7M9 12.5h7M9 16h4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
            e('path', { d: 'M15 3v4h4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinejoin: 'round' }),
          )
        }

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'sop-aigc',
          locale: NS,
        }, SopPanel))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'sop-aigc',
          order: 12,
          locale: NS,
          label: () => t('panel'),
        }, SopIcon))
      },
    }
  },
})
