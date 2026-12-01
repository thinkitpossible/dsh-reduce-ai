/* SOP 本地仪器台：无框架、无外部资源，所有动态文本均通过 textContent 写入。 */
(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const STATUS_LABELS = { idle: "待机", running: "运行中", waiting: "等待草稿", completed: "已完成", failed: "失败", unconverged: "未收敛", stopped: "已停止" };
  const STAGE_LABELS = { idle: "待机", pending: "待机", running: "运行中", active: "运行中", in_progress: "运行中", waiting: "等待输入", completed: "已完成", done: "已完成", pass: "已通过", passed: "已通过", success: "已完成", failed: "失败", fail: "失败", skipped: "已跳过", unconverged: "未收敛" };
  const STEP_ALIASES = [
    ["step0", "step_0", "0", "detect", "step0_calibration", "step0_prep", "step1_detect"],
    ["step1", "step_1", "1", "plan"],
    ["step2", "step_2", "2", "draft", "polish"],
    ["step3", "step_3", "3", "stage"],
    ["step4", "step_4", "4", "review"],
    ["step5", "step_5", "5", "gate"],
  ];
  const STATUS_RANK = { idle: 0, pending: 0, skipped: 1, running: 2, active: 2, in_progress: 2, waiting: 3, done: 4, completed: 4, pass: 4, passed: 4, success: 4, failed: 5, fail: 5, unconverged: 5 };
  const REPORT_TAGS = ["v0", "v1", "v2", "v3"];
  const INPUT_SUFFIXES = [".docx", ".md", ".markdown", ".txt"];
  const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
  const CIRCUMFERENCE = 326.73;
  const ui = {
    snapshot: null,
    reports: Object.fromEntries(REPORT_TAGS.map(tag => [tag, undefined])),
    selectedTag: "v0",
    reportTouched: false,
    reportSignature: "",
    reportsLoading: false,
    pollBusy: false,
    runPending: false,
    stopPending: false,
    followLog: true,
    lastLog: null,
    toastTimer: null,
    uploadFile: null,
    uploadBusy: false,
    inputSeal: null,
  };

  async function api(path, options = {}) {
    const response = await fetch(path, {
      cache: "no-store",
      ...options,
      headers: { "Accept": "application/json", ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.method && options.method.toUpperCase() !== "GET" && ui.snapshot?.session_token ? { "X-SOP-Token": ui.snapshot.session_token } : {}),
        ...(options.headers || {}) },
    });
    let payload = {};
    try { payload = await response.json(); } catch { payload = { error: `HTTP ${response.status}` }; }
    if (!response.ok) {
      const error = new Error(payload.error || `请求失败（${response.status}）`);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  function text(selector, value) {
    const node = typeof selector === "string" ? $(selector) : selector;
    const formatted = value === null || value === undefined || value === "" ? "—" : String(value);
    if (node && node.textContent !== formatted) node.textContent = formatted;
  }

  function clamp(value, min = 0, max = 100) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : min;
  }

  function canonicalStageStatus(value) {
    const raw = String(value || "idle").toLowerCase();
    if (["done", "pass", "passed", "success"].includes(raw)) return "completed";
    if (["active", "in_progress"].includes(raw)) return "running";
    if (raw === "fail") return "failed";
    return STAGE_LABELS[raw] ? raw : "idle";
  }

  function stageEntry(stages, index, currentRound) {
    if (Array.isArray(stages)) {
      const byId = stages.find(item => item && typeof item === "object" && String(item.id ?? item.step ?? item.key ?? "").toLowerCase().replace(/[^a-z0-9]/g, "") === `step${index}`);
      return byId || stages[index] || null;
    }
    if (!stages || typeof stages !== "object") return null;
    const lowered = Object.fromEntries(Object.entries(stages).map(([key, value]) => [key.toLowerCase(), value]));
    for (const alias of STEP_ALIASES[index]) {
      if (lowered[alias] !== undefined) return lowered[alias];
    }
    const dynamicAliases = [
      [],
      [`plan_v${Math.max(0, currentRound - 1)}`, `plan_v${currentRound}`],
      [`draft_v${Math.max(1, currentRound)}`, `polish_v${Math.max(1, currentRound)}`],
      [`stage_v${Math.max(1, currentRound)}`],
      [`review_v${Math.max(1, currentRound)}`],
      [`gate_round${Math.max(1, currentRound)}`],
    ];
    for (const alias of dynamicAliases[index]) {
      if (lowered[alias] !== undefined) return lowered[alias];
    }
    return null;
  }

  function currentStepIndex(value) {
    if (typeof value === "number") return Math.round(clamp(value, 0, 5));
    const match = String(value ?? "0").match(/[0-5]/);
    return match ? Number(match[0]) : 0;
  }

  function stageMeta(entry) {
    if (!entry || typeof entry !== "object") return "";
    const details = entry.meta && typeof entry.meta === "object" ? entry.meta : {};
    const candidates = [entry.message, entry.at, details.summary, details.verdict, details.tag && `标签 ${details.tag}`, Number.isFinite(details.items) && `${details.items} 项处方`, Number.isFinite(details.changed) && `${details.changed} 段修改`];
    return candidates.filter(Boolean).slice(0, 2).join(" · ");
  }

  function renderSteps(state) {
    const overall = STATUS_LABELS[state.status] ? state.status : "idle";
    const current = currentStepIndex(state.current_step);
    const currentRound = Number(state.current_round) || 0;
    $$(".step-row").forEach((row, index) => {
      const entry = stageEntry(state.stages, index, currentRound);
      const rawStatus = typeof entry === "string" ? entry : entry?.status;
      let status = canonicalStageStatus(rawStatus);
      if (!entry) {
        if (overall === "completed") status = "completed";
        else if (overall === "running" && current === index) status = "running";
        else if (overall === "waiting" && current === index) status = "waiting";
        else if (["failed", "unconverged"].includes(overall) && current === index) status = overall;
        else if ((overall === "running" || ["failed", "unconverged"].includes(overall)) && index < current) status = "completed";
      }
      if (overall === "unconverged" && index === 5 && rawStatus) status = "unconverged";
      row.dataset.status = status;
      text($(".step-state", row), STAGE_LABELS[status] || status);
      text($(".step-copy small", row), stageMeta(entry) || (status === "running" ? "正在采集本轮信号" : ""));
      if (entry && typeof entry === "object" && entry.label) text($(".step-copy h3", row), entry.label);
    });
  }

  function waitingPath(state) {
    const value = state.waiting_for;
    if (typeof value === "string" && value) return value;
    if (Array.isArray(value)) return value.map(item => typeof item === "string" ? item : item?.path || item?.relpath || JSON.stringify(item)).join("\n");
    if (value && typeof value === "object") return value.path || value.relpath || value.file || value.draft || value.message || JSON.stringify(value, null, 2);
    const round = Math.max(1, Number(state.current_round) || 1);
    return `05_draft/draft_v${round}.json`;
  }

  function renderControls(state) {
    const busy = ["running", "waiting"].includes(state.status) || Boolean(state.process_running);
    const runButton = $("#run-button");
    const stopButton = $("#stop-button");
    runButton.disabled = busy || ui.runPending;
    stopButton.disabled = (!busy && !state.process_running) || ui.stopPending;
    text($("#run-button span"), ui.runPending ? "正在启动…" : state.status === "waiting" ? "续跑实验" : busy ? "实验运行中" : "启动实验");
    text($("#stop-button span"), ui.stopPending ? "正在停止…" : "停止当前子进程");
    $$('input[name="mode"], #fresh').forEach(input => { input.disabled = busy || ui.runPending; });
    renderUpload();
  }

  // ---------------------------------------------------------------- 输入封存

  function suffixOf(name) {
    const match = String(name || "").toLowerCase().match(/\.[a-z0-9]+$/);
    return match ? match[0] : "";
  }

  function formatStamp(value) {
    const raw = String(value || "");
    if (!raw) return "—";
    return raw.replace("T", " ").replace(/(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/, "") || "—";
  }

  function setUploadNote(message, state = "") {
    const node = $("#upload-note");
    node.textContent = message;
    if (state) node.dataset.state = state;
    else delete node.dataset.state;
  }

  function renderUpload() {
    const busy = Boolean(ui.snapshot && (ui.snapshot.process_running || ["running", "waiting"].includes(ui.snapshot.status)));
    const file = ui.uploadFile;
    const supported = file ? INPUT_SUFFIXES.includes(suffixOf(file.name)) : false;
    const oversized = file ? file.size > MAX_UPLOAD_BYTES : false;
    $("#upload-button").disabled = ui.uploadBusy || busy || !supported || oversized;
    text($("#upload-button span"), ui.uploadBusy ? "正在封存…" : busy ? "实验运行中" : "封存输入");
    $("#file-input").disabled = ui.uploadBusy || busy;
    $("#drop-zone").setAttribute("aria-busy", String(ui.uploadBusy));
  }

  function setUploadFile(file) {
    ui.uploadFile = file || null;
    const zone = $("#drop-zone");
    zone.classList.toggle("has-file", Boolean(file));
    if (!file) {
      text("#drop-title", "把文章拖到这里，或点击选择文件");
      text("#drop-note", "支持 Word .docx、Markdown .md、纯文本 .txt。封存后，本次实验只读这一份输入。");
      setUploadNote("尚未选择文件。");
      renderUpload();
      return;
    }
    const suffix = suffixOf(file.name);
    const supported = INPUT_SUFFIXES.includes(suffix);
    const oversized = file.size > MAX_UPLOAD_BYTES;
    text("#drop-title", file.name);
    text("#drop-note", `${formatSize(file.size)} · ${suffix || "未知格式"} · ${supported ? (oversized ? "超过 8 MB 上限" : "待封存") : "格式不被接受"}`);
    if (!supported) setUploadNote(`不支持 ${suffix || "该"} 格式；请改用 .docx / .md / .txt。`, "error");
    else if (oversized) setUploadNote(`文件 ${formatSize(file.size)} 超过 8 MB 上限。`, "error");
    else setUploadNote(`已选择《${file.name}》，点击「封存输入」交给流程。`);
    renderUpload();
  }

  function renderInput(input) {
    const meta = input && typeof input === "object" ? input : {};
    if (meta.filename) ui.inputSeal = meta;
    const ready = Boolean(meta.filename);
    const chars = Number(meta.chars);
    const paragraphs = Number(meta.paragraphs);
    text("#input-name", ready ? meta.filename : "尚未封存文章");
    $("#input-name").classList.toggle("is-muted", !ready);
    text("#input-scale", ready && chars ? `${chars.toLocaleString("zh-CN")} 字 · ${paragraphs || "—"} 段` : "—");
    $("#input-scale").classList.toggle("is-muted", !(ready && chars));
    text("#input-digest", ready && meta.sha8 ? `sha256:${meta.sha8}…` : "—");
    $("#input-digest").classList.toggle("is-muted", !(ready && meta.sha8));
    text("#input-sealed", ready ? formatStamp(meta.uploaded_at) : "—");
    $("#input-sealed").classList.toggle("is-muted", !ready);
    text("#intake-hint", ready
      ? `六步流程以《${meta.filename}》为唯一输入；启动前会清除旧轮次并归档到 runs/。`
      : "封存后，下方六步流程会以这份文章为唯一输入重新开始。");
  }

  function readLocalFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取本地文件失败"));
      reader.onload = () => resolve(reader.result);
      if (suffixOf(file.name) === ".docx") reader.readAsArrayBuffer(file);
      else reader.readAsText(file, "utf-8");
    });
  }

  function toBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  }

  function renderErrors(errors) {
    const list = Array.isArray(errors) ? errors : errors ? [errors] : [];
    $("#error-panel").hidden = list.length === 0;
    const target = $("#error-list");
    target.replaceChildren();
    list.forEach(item => {
      const li = document.createElement("li");
      li.textContent = typeof item === "string" ? item : item.message || item.error || JSON.stringify(item);
      target.append(li);
    });
  }

  function renderLog(lines, logFile) {
    const normalized = Array.isArray(lines) ? lines.join("\n") : String(lines || "");
    text("#log-file", logFile || "尚未指定日志文件");
    if (normalized === ui.lastLog) return;
    ui.lastLog = normalized;
    const target = $("#log-lines");
    target.replaceChildren();
    if (!normalized) {
      const empty = document.createElement("p");
      empty.className = "log-empty";
      empty.textContent = "等待第一条实验记录。";
      target.append(empty);
      return;
    }
    normalized.split("\n").forEach((line, index) => {
      const row = document.createElement("div");
      row.className = "log-line";
      const number = document.createElement("span");
      number.textContent = String(index + 1).padStart(3, "0");
      const code = document.createElement("code");
      code.textContent = line || " ";
      row.append(number, code);
      target.append(row);
    });
    if (ui.followLog) requestAnimationFrame(() => { $("#log-viewport").scrollTop = $("#log-viewport").scrollHeight; });
  }

  function renderStatus(state) {
    ui.snapshot = state;
    const status = STATUS_LABELS[state.status] ? state.status : "idle";
    $("#status-badge").dataset.state = status;
    text("#status-label", STATUS_LABELS[status]);
    text("#server-clock", String(state.server_time || "").replace("T", " "));
    text("#status-message", state.message || STATUS_LABELS[status]);
    text("#current-step-label", `STEP ${String(currentStepIndex(state.current_step)).padStart(2, "0")}`);
    text("#current-round", state.current_round ?? 0);
    text("#max-rounds", state.max_rounds ?? 3);
    text("#run-id", state.run_id || state.managed_run_id || "—");
    text("#verdict", state.verdict || "待判定");
    const progress = clamp(state.progress);
    text("#progress-number", Math.round(progress));
    $("#progress-native").value = progress;
    $("#progress-native").textContent = `${progress}%`;
    $("#progress-ring").setAttribute("stroke-dashoffset", String(CIRCUMFERENCE * (1 - progress / 100)));
    $("#waiting-panel").hidden = !(status === "waiting" || state.waiting_for);
    text("#waiting-path", waitingPath(state));
    renderSteps(state);
    renderControls(state);
    renderErrors(state.errors);
    renderLog(String(state.log_tail || "").split("\n").filter((_, index, all) => !(all.length === 1 && !all[0])), state.active_log_file || state.log_file);
    renderMetrics();
    renderInput(state.input);
  }

  function findNumber(objects, keys) {
    for (const object of objects) {
      if (!object || typeof object !== "object") continue;
      for (const key of keys) {
        const value = Number(object[key]);
        if (object[key] !== null && object[key] !== "" && Number.isFinite(value)) return value;
      }
    }
    return null;
  }

  function percent(value, digits = 2) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
    const ratio = Math.abs(Number(value)) > 1 ? Number(value) / 100 : Number(value);
    return (ratio * 100).toFixed(digits);
  }

  function latestReport() {
    const tag = [...REPORT_TAGS].reverse().find(key => ui.reports[key]);
    return tag ? { tag, report: ui.reports[tag] } : null;
  }

  function renderMetrics() {
    const baseline = ui.reports.v0?.metrics || {};
    const latest = latestReport();
    const current = latest?.report?.metrics || {};
    const stateMetrics = ui.snapshot?.metrics || {};
    const v0 = findNumber([baseline, stateMetrics], ["composite", "v0_composite", "baseline_composite", "ai_score_v0"]);
    const score = findNumber([current, stateMetrics], ["composite", "current_composite", "final_composite", "ai_score_current"]);
    const change = findNumber([stateMetrics, latest?.report, current], ["change_ratio_doc", "change_ratio_body", "change_ratio_full", "modification_rate", "changed_ratio", "change_ratio"]);
    const disagree = findNumber([current, stateMetrics], ["mean_disagree", "disagreement", "mean_disagreement"]);
    text("#metric-v0", percent(v0));
    text("#metric-current", percent(score));
    text("#metric-change", percent(change));
    text("#metric-disagree", percent(disagree));
    if (v0 !== null && score !== null) {
      const delta = (score - v0) * (Math.max(Math.abs(score), Math.abs(v0)) <= 1 ? 100 : 1);
      text("#metric-delta", `${delta <= 0 ? "下降" : "上升"} ${Math.abs(delta).toFixed(2)} 个百分点`);
    } else text("#metric-delta", "基线与当前轮次");
    $("#score-meter").value = score === null ? 0 : clamp(Math.abs(score) > 1 ? score / 100 : score, 0, 1);
    text("#metric-caption", latest ? `BASELINE V0 / CURRENT ${latest.tag.toUpperCase()}` : "等待报告信号");
  }

  function make(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function renderReport(tag) {
    ui.selectedTag = tag;
    $$(".report-tabs button").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.tag === tag)));
    const report = ui.reports[tag];
    const target = $("#report-content");
    target.replaceChildren();
    $("#report-download").href = `/api/file?relpath=${encodeURIComponent(`03_report/report_${tag}.json`)}`;
    if (!report) {
      target.append(make("p", "empty-copy", `报告 ${tag.toUpperCase()} 尚未生成。完成对应轮次后，仪器台会自动归档。`));
      text("#report-json", "{}");
      return;
    }
    const metrics = report.metrics || {};
    const summary = make("dl", "report-summary");
    [["综合分", `${percent(metrics.composite)}%`], ["正文段落", report.paragraphs_body ?? report.paragraphs ?? "—"], ["判分字数", report.judgeable_chars ?? metrics.judgeable_chars ?? "—"]].forEach(([label, value]) => {
      const cell = make("div");
      cell.append(make("dt", "", label), make("dd", "", String(value)));
      summary.append(cell);
    });
    const meta = make("p", "report-meta", `${report.generated_at || "未标时间"} · ${report.calibration || "standard"} 标定\nRUN ${report.run_id || "—"}`);
    const riskTitle = make("div", "risk-heading");
    riskTitle.append(make("span", "", "TOP RISK / 重点段落"), make("span", "", `可靠性：${metrics.reliability || "—"}`));
    const riskList = make("ol", "risk-list");
    const rows = Array.isArray(report.rows) ? [...report.rows] : [];
    rows.sort((a, b) => Number(b.fused || 0) - Number(a.fused || 0)).slice(0, 5).forEach(row => {
      const item = make("li");
      item.append(make("b", "", row.para_id || "—"), make("span", "", row.text || row.band || "—"), make("strong", "", `${percent(row.fused, 1)}%`));
      riskList.append(item);
    });
    if (!rows.length) riskList.append(make("li", "", "该报告未附逐段明细"));
    target.append(summary, meta, riskTitle, riskList);
    const raw = { ...report };
    delete raw.rows;
    text("#report-json", JSON.stringify(raw, null, 2));
  }

  async function selectReport(tag, focus = false) {
    ui.reportTouched = true;
    if (ui.reports[tag] === undefined) {
      try { ui.reports[tag] = await api(`/api/report?tag=${tag}`); }
      catch (error) { if (error.status === 404) ui.reports[tag] = null; else throw error; }
    }
    renderReport(tag);
    if (focus) $(`.report-tabs button[data-tag="${tag}"]`)?.focus();
  }

  async function refreshReports() {
    if (ui.reportsLoading) return;
    ui.reportsLoading = true;
    try {
      await Promise.all(REPORT_TAGS.map(async tag => {
        try { ui.reports[tag] = await api(`/api/report?tag=${tag}`); }
        catch (error) { if (error.status === 404) ui.reports[tag] = null; else throw error; }
      }));
      REPORT_TAGS.forEach(tag => $(`.report-tabs button[data-tag="${tag}"]`).dataset.available = String(Boolean(ui.reports[tag])));
      if (!ui.reportTouched) {
        const latest = latestReport();
        ui.selectedTag = latest?.tag || "v0";
      }
      renderReport(ui.selectedTag);
      renderMetrics();
    } finally { ui.reportsLoading = false; }
  }

  function formatSize(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 ** 2).toFixed(1)} MB`;
  }

  function downloadLink(item, className = "") {
    const link = make("a", className);
    link.href = item.url || `/api/file?relpath=${encodeURIComponent(item.relpath)}`;
    link.download = item.name;
    link.setAttribute("aria-label", `下载 ${item.name}`);
    return link;
  }

  function renderArtifacts(payload) {
    const items = Array.isArray(payload.artifacts) ? payload.artifacts : [];
    text("#artifact-count", `${String(items.length).padStart(2, "0")} ITEMS`);
    const primary = $("#primary-downloads");
    primary.replaceChildren();
    const primaryItems = [items.find(item => item.name === "final.docx"), items.find(item => item.name === "final.md"), items.find(item => item.name.includes("证据包") && item.kind === "zip")].filter(Boolean);
    primaryItems.forEach((item, index) => {
      const link = downloadLink(item, "primary-download");
      const labels = { docx: "FINAL MANUSCRIPT / WORD", md: "FINAL MANUSCRIPT / SOURCE", zip: "AUDIT EVIDENCE / ARCHIVE" };
      link.append(make("small", "", labels[item.kind] || `DELIVERY / ${item.kind.toUpperCase()}`), make("strong", "", item.name), make("span", "", index === 0 ? "↓" : "↙"));
      primary.append(link);
    });
    const tbody = $("#artifact-list");
    tbody.replaceChildren();
    if (!items.length) {
      const row = make("tr");
      const cell = make("td", "empty-row", "尚未发现交付产物。运行完成后将在此归档。");
      cell.colSpan = 5;
      row.append(cell);
      tbody.append(row);
      return;
    }
    items.forEach(item => {
      const row = make("tr");
      const fileCell = make("td");
      const link = downloadLink(item);
      link.textContent = item.name;
      fileCell.append(link, make("small", "", item.relpath));
      const download = downloadLink(item);
      download.textContent = "↓";
      const downloadCell = make("td", "download-cell");
      downloadCell.append(download);
      row.append(fileCell, make("td", "", item.category === "08_final" ? "终稿" : "验收"), make("td", "", formatSize(item.size)), make("td", "", String(item.modified || "—").replace("T", " ").slice(0, 19)), downloadCell);
      tbody.append(row);
    });
  }

  async function refreshArtifacts() {
    renderArtifacts(await api("/api/artifacts"));
  }

  function toast(message, error = false) {
    const node = $("#toast");
    clearTimeout(ui.toastTimer);
    node.textContent = message;
    node.classList.toggle("error", error);
    node.classList.add("visible");
    ui.toastTimer = setTimeout(() => node.classList.remove("visible"), 4200);
  }

  async function poll() {
    if (ui.pollBusy) return;
    ui.pollBusy = true;
    try {
      const state = await api("/api/status");
      const signature = `${state.current_round}|${state.status}|${state.verdict || ""}|${state.updated_at || ""}`;
      const changed = signature !== ui.reportSignature;
      renderStatus(state);
      if (changed) {
        ui.reportSignature = signature;
        await Promise.all([refreshReports(), refreshArtifacts()]);
      }
    } catch (error) {
      $("#status-badge").dataset.state = "failed";
      text("#status-label", "连接中断");
      text("#status-message", error.message || "无法读取本地状态");
    } finally { ui.pollBusy = false; }
  }

  $("#upload-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (ui.uploadBusy) return;
    const file = ui.uploadFile;
    if (!file) { setUploadNote("先选择一份 .docx / .md / .txt 文件。", "error"); return; }
    const suffix = suffixOf(file.name);
    if (!INPUT_SUFFIXES.includes(suffix)) { setUploadNote(`不支持 ${suffix || "该"} 格式。`, "error"); return; }
    if (file.size > MAX_UPLOAD_BYTES) { setUploadNote("文件超过 8 MB 上限。", "error"); return; }
    ui.uploadBusy = true;
    renderUpload();
    setUploadNote("正在读取并封存：纯文本会先转成流程可解析的 .docx…");
    try {
      const payload = { filename: file.name };
      const data = await readLocalFile(file);
      if (typeof data === "string") payload.text = data;
      else payload.content_b64 = toBase64(data);
      const result = await api("/api/upload", { method: "POST", body: JSON.stringify(payload) });
      setUploadFile(null);
      ui.inputSeal = result.input;
      renderInput(result.input);
      setUploadNote(`已封存《${result.input.filename}》：${result.input.chars} 字 / ${result.input.paragraphs} 段。可启动实验。`, "ok");
      toast(`输入已封存：${result.input.filename}（${result.input.chars} 字）`);
      $("#fresh").checked = true;
      text("#fresh-description", "清除本轮续跑标记，从初始阶段启动");
      ui.reportSignature = "";
      await poll();
      $("#run-button").focus();
    } catch (error) {
      setUploadNote(error.message, "error");
      toast(error.message, true);
    } finally {
      ui.uploadBusy = false;
      renderUpload();
    }
  });

  $("#file-input").addEventListener("change", event => {
    setUploadFile(event.target.files && event.target.files[0]);
  });

  const dropZone = $("#drop-zone");
  ["dragenter", "dragover"].forEach(name => {
    dropZone.addEventListener(name, event => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      dropZone.classList.add("is-dragover");
    });
  });
  ["dragleave", "dragend"].forEach(name => {
    dropZone.addEventListener(name, () => dropZone.classList.remove("is-dragover"));
  });
  dropZone.addEventListener("drop", event => {
    event.preventDefault();
    dropZone.classList.remove("is-dragover");
    const dropped = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (dropped) setUploadFile(dropped);
    else setUploadNote("拖入的内容不是文件。", "error");
  });
  // 阻止浏览器在拖到页面其它位置时直接打开文件。
  ["dragover", "drop"].forEach(name => {
    window.addEventListener(name, event => {
      if (event.target === dropZone || dropZone.contains(event.target)) return;
      event.preventDefault();
    });
  });

  $("#run-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (ui.runPending) return;
    ui.runPending = true;
    renderControls(ui.snapshot || {});
    const mode = $('input[name="mode"]:checked').value;
    const fresh = $("#fresh").checked;
    try {
      const result = await api("/api/run", { method: "POST", body: JSON.stringify({ mode, fresh }) });
      toast(`实验 ${result.run_id} 已进入后台运行。`);
      ui.reportSignature = "";
      await poll();
    } catch (error) {
      toast(error.status === 409 ? `已有任务运行：${error.message}` : error.message, true);
    } finally {
      ui.runPending = false;
      if (ui.snapshot) renderControls(ui.snapshot);
    }
  });

  $("#stop-button").addEventListener("click", async () => {
    if (ui.stopPending) return;
    ui.stopPending = true;
    renderControls(ui.snapshot || {});
    try {
      const result = await api("/api/stop", { method: "POST", body: "{}" });
      toast(result.stopped ? "已停止本状态台启动的当前子进程。" : result.message || "当前没有可停止的子进程。");
      await poll();
    } catch (error) { toast(error.message, true); }
    finally {
      ui.stopPending = false;
      if (ui.snapshot) renderControls(ui.snapshot);
    }
  });

  $$('input[name="mode"]').forEach(input => input.addEventListener("change", () => {
    const manual = $("#mode-manual").checked;
    text("#mode-note", manual ? "手动模式会在草稿缺口处等待；保存指定 JSON 后，以续跑方式回到流程。" : "自动模式将在质量门禁后推进；出现草稿缺口时转入等待。");
  }));
  $("#fresh").addEventListener("change", () => text("#fresh-description", $("#fresh").checked ? "清除本轮续跑标记，从初始阶段启动" : "保留现有实验状态，从最近断点继续"));
  $("#follow-log").addEventListener("click", () => {
    ui.followLog = !ui.followLog;
    $("#follow-log").setAttribute("aria-pressed", String(ui.followLog));
    if (ui.followLog) $("#log-viewport").scrollTop = $("#log-viewport").scrollHeight;
  });
  $("#refresh-log").addEventListener("click", async () => {
    try {
      const result = await api("/api/logs?tail=200");
      ui.lastLog = null;
      renderLog(result.lines, result.log_file);
      toast("运行轨迹已刷新。");
    } catch (error) { toast(error.message, true); }
  });
  $$(".report-tabs button").forEach(button => {
    button.addEventListener("click", () => selectReport(button.dataset.tag).catch(error => toast(error.message, true)));
    button.addEventListener("keydown", event => {
      const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const current = REPORT_TAGS.indexOf(button.dataset.tag);
      const next = event.key === "Home" ? 0 : event.key === "End" ? 3 : (current + (event.key === "ArrowRight" ? 1 : -1) + 4) % 4;
      selectReport(REPORT_TAGS[next], true).catch(error => toast(error.message, true));
    });
  });

  // Initial requests establish a complete first paint; subsequent status polls run every 2 seconds.
  poll();
  setInterval(poll, 2000);
})();
