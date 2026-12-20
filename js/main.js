/*
 * main.js — UI bootstrap and wiring.
 *
 * Owns everything the operator touches: splash flow, engine creation,
 * snapshot→DOM synchronisation (panels 01–06), transport/recording,
 * dialogs, toasts, keyboard shortcuts and live-camera switching. Rendering
 * and simulation itself live in engine.js and its core/render modules.
 */
import { SimulationEngine } from "./core/engine.js";
import {
  APP,
  FOV_PRESETS,
  KEYBOARD_SHORTCUTS,
  LIGHT_LEVELS,
  SCENARIOS,
  TARGET_POLICIES
} from "./core/constants.js";
import { projectAzEl } from "./core/geometry.js";
import {
  applyTranslations,
  formatAngle,
  formatClock,
  formatDecimal,
  formatInteger,
  formatMs,
  formatPercent,
  formatPx,
  getLocale,
  localeLabel,
  onLocaleChange,
  setLocale,
  t
} from "./i18n/index.js";
import { TrendChart } from "./ui/charts.js";
import { SELF_TESTS, runSelfTests, testName, groupName } from "./core/selftest.js";

/* ------------------------------------------------------------------ */
/* Element access                                                      */
/* ------------------------------------------------------------------ */

const dom = new Map();
function $(id) {
  let node = dom.get(id);
  if (node === undefined) {
    node = document.getElementById(id);
    dom.set(id, node);
  }
  return node;
}

const splash = $("splash");
const splashEnter = $("splashEnter");
const splashVersion = $("splashVersion");
const splashStatusText = splash?.querySelector(".splash__status span:last-child") || null;
const splashBar = splash?.querySelector(".splash__progress span") || null;

/* ------------------------------------------------------------------ */
/* Application state                                                   */
/* ------------------------------------------------------------------ */

let engine = null;
let errorChart = null;
let panTiltChart = null;
let lastSnapshot = null;
let lastUiAt = 0;
let lastChartAt = 0;
let refreshTimer = 0;
let splashDismissed = false;
let splashReady = false;
let localeReady = false;
let eventLog = [];
let eventFilter = "all";
let eventsDirty = true;
let lastTestResults = null;
let testsRunning = false;
let mediaRecorder = null;
let recordedChunks = [];
let recordStream = null;
let splashFallback = 0;
let pendingLiveCamera = false;

const UI_INTERVAL = 100;
const CHART_INTERVAL = 250;
const MAX_EVENTS = 140;
const MAX_TOASTS = 4;

/* ------------------------------------------------------------------ */
/* Formatting helpers                                                  */
/* ------------------------------------------------------------------ */

function isEl(node) {
  return node instanceof HTMLElement;
}

function setText(target, value) {
  const node = typeof target === "string" ? $(target) : target;
  if (isEl(node) && node.textContent !== String(value)) node.textContent = String(value);
}

function setHidden(target, hidden) {
  const node = typeof target === "string" ? $(target) : target;
  if (isEl(node) && node.hidden !== Boolean(hidden)) node.hidden = Boolean(hidden);
}

function setValue(target, value, { force = false } = {}) {
  const node = typeof target === "string" ? $(target) : target;
  if (!node) return;
  if (!force && document.activeElement === node) return;
  const next = String(value);
  if (node.value !== next) node.value = next;
}

function setChecked(target, value) {
  const node = typeof target === "string" ? $(target) : target;
  if (node && node.checked !== Boolean(value)) node.checked = Boolean(value);
}

function setDisabled(target, value) {
  const node = typeof target === "string" ? $(target) : target;
  if (node && node.disabled !== Boolean(value)) node.disabled = Boolean(value);
}

function setAttr(target, name, value) {
  const node = typeof target === "string" ? $(target) : target;
  if (node && node.getAttribute(name) !== value) node.setAttribute(name, value);
}

function safeNumber(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function dashWhen(value, formatter) {
  return Number.isFinite(value) ? formatter(value) : "—";
}

function formatSpeed(value, digits = 1) {
  return t("units.perSecond", {
    value: t("units.degrees", { value: formatDecimal(safeNumber(value), digits) })
  });
}

function formatDeg(value, digits = 1) {
  return t("units.degrees", { value: formatDecimal(value, digits) });
}

function formatClockShort(seconds) {
  const full = formatClock(seconds);
  return seconds >= 3600 ? full : full.slice(3);
}

function scenarioOf(id) {
  return SCENARIOS.find((scenario) => scenario.id === id) || SCENARIOS[0];
}

function scenarioFov(scenario) {
  const preset = FOV_PRESETS.find((item) => item.id === scenario.fovId);
  return preset ? preset.fov : 58;
}

function speciesLabel(id) {
  return t(`species.${id || "unknown"}`);
}

function lightLabel(value) {
  const level = LIGHT_LEVELS.find((entry) => value <= entry.max) || LIGHT_LEVELS[LIGHT_LEVELS.length - 1];
  return t(level.key);
}

/* ------------------------------------------------------------------ */
/* Toasts and announcements                                            */
/* ------------------------------------------------------------------ */

function announce(message) {
  const node = $("liveRegion");
  if (!node) return;
  node.textContent = "";
  window.setTimeout(() => {
    node.textContent = message;
  }, 30);
}

function makeIcon(symbol) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${symbol}`);
  svg.appendChild(use);
  return svg;
}

function addToast(message, level = "info") {
  const host = $("toasts");
  if (!host || !message) return;
  const toast = document.createElement("div");
  toast.className = `toast${level === "info" ? "" : ` toast--${level}`}`;
  toast.setAttribute("role", "status");
  const symbol = level === "success" ? "i-check" : level === "warning" || level === "danger" ? "i-alert" : "i-activity";
  const icon = makeIcon(symbol);
  icon.classList.add("toast__icon");
  const text = document.createElement("span");
  text.className = "toast__text";
  text.textContent = message;
  toast.append(icon, text);
  host.prepend(toast);
  while (host.children.length > MAX_TOASTS) host.lastElementChild?.remove();
  window.setTimeout(() => {
    if (!toast.isConnected) return;
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 260);
  }, 3400);
  if (level === "warning" || level === "danger") announce(message);
}

/* ------------------------------------------------------------------ */
/* Localisation of engine and charts                                   */
/* ------------------------------------------------------------------ */

const RENDERER_LABEL_KEYS = [
  "tgt",
  "target",
  "gt",
  "occ",
  "err",
  "tolerance",
  "calibrating",
  "calibratingDetail",
  "paused",
  "pausedDetail",
  "searching",
  "searchingDetail",
  "lowLight",
  "rec",
  "cam",
  "liveCam",
  "fps",
  "lux",
  "pan",
  "tilt",
  "latency",
  "rmse",
  "state",
  "locked",
  "coasting"
];

const RENDERER_STATES = ["calibrating", "searching", "acquiring", "tracking", "coasting", "holding"];

function rendererLabels() {
  const labels = {};
  for (const key of RENDERER_LABEL_KEYS) labels[key] = t(`canvas.${key}`);
  labels.states = {};
  for (const state of RENDERER_STATES) labels.states[state] = t(`canvas.states.${state}`);
  return labels;
}

function chartLabels() {
  const base = {
    noData: t("charts.noData"),
    past: t("charts.past"),
    now: t("charts.now")
  };
  return {
    error: {
      ...base,
      tolerance: t("charts.tolerance"),
      tolerancePx: 72,
      unit: t("charts.px")
    },
    panTilt: {
      ...base,
      unit: t("charts.deg"),
      pan: t("charts.pan"),
      tilt: t("charts.tilt"),
      target: t("charts.target")
    }
  };
}

function updateEngineLabels() {
  if (engine) engine.setLabels(rendererLabels());
}

function updateChartLabels() {
  const labels = chartLabels();
  errorChart?.setLabels(labels.error);
  panTiltChart?.setLabels(labels.panTilt);
}

/* ------------------------------------------------------------------ */
/* Dynamic DOM construction                                            */
/* ------------------------------------------------------------------ */

function renderScenarioCards() {
  const host = $("scenarioList");
  if (!host) return;
  const active = engine?.settings?.scenarioId || "meadow";
  host.textContent = "";
  SCENARIOS.forEach((scenario, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `scenario-card${scenario.id === active ? " is-active" : ""}`;
    card.dataset.scenario = scenario.id;
    card.style.setProperty("--scenario-accent", scenario.accent);
    card.setAttribute("aria-pressed", scenario.id === active ? "true" : "false");
    card.setAttribute("aria-label", `${t(scenario.nameKey)} · ${t(scenario.tagKey)}`);

    const name = document.createElement("span");
    name.className = "scenario-card__name";
    name.textContent = t(scenario.nameKey);

    const tag = document.createElement("span");
    tag.className = "scenario-card__tag";
    tag.textContent = t(scenario.tagKey);

    const meta = document.createElement("span");
    meta.className = "scenario-card__meta";
    meta.textContent = t("scenario.meta", {
      insects: formatInteger(scenario.insects),
      fov: formatInteger(scenarioFov(scenario))
    });

    card.append(name, tag, meta);
    card.dataset.index = String(index + 1);
    host.appendChild(card);
  });
}

function renderPolicyOptions() {
  const select = $("policySelect");
  if (!select) return;
  const current = engine?.settings?.policy || select.value || "confidence";
  select.textContent = "";
  for (const policy of TARGET_POLICIES) {
    const option = document.createElement("option");
    option.value = policy.id;
    option.textContent = t(policy.nameKey);
    select.appendChild(option);
  }
  select.value = TARGET_POLICIES.some((item) => item.id === current) ? current : "confidence";
  updatePolicyHint(select.value);
}

function updatePolicyHint(policy) {
  setText("policyHint", t(`policy.${policy}Hint`));
}

function renderShortcuts() {
  const body = $("shortcutList");
  if (!body) return;
  body.textContent = "";
  for (const [key, labelKey] of KEYBOARD_SHORTCUTS) {
    const row = document.createElement("tr");
    const keyCell = document.createElement("td");
    keyCell.textContent = key;
    const actionCell = document.createElement("td");
    actionCell.textContent = t(labelKey);
    row.append(keyCell, actionCell);
    body.appendChild(row);
  }
}

function renderTestList(results = null) {
  const host = $("testList");
  if (!host) return;
  host.textContent = "";
  const byGroup = new Map();
  for (const test of SELF_TESTS) {
    if (!byGroup.has(test.group)) byGroup.set(test.group, []);
    byGroup.get(test.group).push(test);
  }
  for (const [group, tests] of byGroup.entries()) {
    const wrapper = document.createElement("div");
    wrapper.className = "test-group";
    const title = document.createElement("div");
    title.className = "test-group__title";
    title.textContent = groupName(group);
    wrapper.appendChild(title);

    for (const test of tests) {
      const result = results instanceof Map ? results.get(test.id) : null;
      const item = document.createElement("div");
      item.className = "test-item";
      item.id = `test-row-${test.id}`;
      item.dataset.test = test.id;
      item.setAttribute("role", "listitem");
      if (result?.status === "pass") item.classList.add("is-pass");
      if (result?.status === "fail") item.classList.add("is-fail");

      const dot = document.createElement("span");
      dot.className = "test-item__dot";
      const content = document.createElement("div");
      const name = document.createElement("div");
      name.className = "test-item__name";
      name.textContent = testName(test);
      const detail = document.createElement("div");
      detail.className = "test-item__detail";
      detail.textContent = result?.detail
        ? `${result.detail}${Number.isFinite(result.durationMs) ? ` · ${formatMs(result.durationMs, 0)}` : ""}`
        : "—";
      content.append(name, detail);
      const status = document.createElement("span");
      status.className = "test-item__status";
      status.textContent = result
        ? result.status === "pass"
          ? t("tests.pass")
          : t("tests.fail")
        : t("tests.notRun");

      item.append(dot, content, status);
      wrapper.appendChild(item);
    }
    host.appendChild(wrapper);
  }
}

function updateTestRow(result) {
  const row = document.getElementById(`test-row-${result.id}`);
  if (!row) return;
  row.classList.remove("is-running");
  row.classList.toggle("is-pass", result.status === "pass");
  row.classList.toggle("is-fail", result.status === "fail");
  const detail = row.querySelector(".test-item__detail");
  if (detail) {
    detail.textContent = result.detail
      ? `${result.detail}${Number.isFinite(result.durationMs) ? ` · ${formatMs(result.durationMs, 0)}` : ""}`
      : "—";
  }
  const status = row.querySelector(".test-item__status");
  if (status) status.textContent = result.status === "pass" ? t("tests.pass") : t("tests.fail");
}

/* ------------------------------------------------------------------ */
/* Event log                                                           */
/* ------------------------------------------------------------------ */

function eventParams(event) {
  const params = { ...(event.params || {}) };
  if (params.axisKey) {
    params.axis = t(`control.${params.axisKey}`);
    delete params.axisKey;
  }
  if (params.scenarioId) {
    params.scenario = t(`scenario.${params.scenarioId}.name`);
  }
  if (params.mode) {
    params.value = t(`detector.${params.mode}.name`);
  }
  if (params.locale) {
    params.language = localeLabel(params.locale);
  }
  return params;
}

function eventText(event) {
  return t(event.key, eventParams(event));
}

function renderEvents() {
  const host = $("eventList");
  if (!host) return;
  const filtered = eventFilter === "all" ? eventLog : eventLog.filter((event) => event.category === eventFilter);
  host.textContent = "";
  if (!filtered.length) {
    const empty = document.createElement("li");
    empty.className = "event-list__empty";
    empty.textContent = t("events.empty");
    host.appendChild(empty);
  } else {
    for (const event of [...filtered].reverse()) {
      const row = document.createElement("li");
      row.className = "event-item";
      row.dataset.category = event.category || "system";
      row.dataset.level = event.level || "info";
      const time = document.createElement("span");
      time.className = "event-item__time";
      time.textContent = formatClockShort(safeNumber(event.time));
      const dot = document.createElement("span");
      dot.className = "event-item__dot";
      const text = document.createElement("span");
      text.className = "event-item__text";
      text.textContent = eventText(event);
      row.append(time, dot, text);
      host.appendChild(row);
    }
  }
  const count = filtered.length;
  setText("eventCount", t("events.count", { count: formatInteger(count) }));
  eventsDirty = false;
}

function pushEvent(event) {
  const normalized = {
    key: event.key,
    params: event.params || {},
    category: event.category || "system",
    level: event.level || "info",
    time: safeNumber(event.time)
  };
  eventLog.push(normalized);
  if (eventLog.length > MAX_EVENTS) eventLog.splice(0, eventLog.length - MAX_EVENTS);
  eventsDirty = true;
  if (normalized.level === "warning" || normalized.level === "danger") {
    addToast(eventText(normalized), normalized.level);
  }
  if (normalized.level === "danger") announce(eventText(normalized));
  renderEvents();
}

function clearEvents() {
  eventLog = [];
  renderEvents();
}

function setEventFilter(filter) {
  eventFilter = filter;
  for (const button of $("eventFilters")?.querySelectorAll("button") || []) {
    const active = button.dataset.filter === filter;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
  renderEvents();
}

/* ------------------------------------------------------------------ */
/* Engine creation and bootstrap                                       */
/* ------------------------------------------------------------------ */

function createEngine() {
  engine = new SimulationEngine({
    sensorCanvas: $("sensorCanvas"),
    displayCanvas: $("viewport"),
    initialScenario: "meadow",
    onEvent: pushEvent,
    onFrame: handleFrame,
    liveVideo: $("liveVideo")
  });
  engine.setLabels(rendererLabels());
  window.ATLAS = {
    engine,
    snapshot: () => engine.getSnapshot(),
    enter: enterStation,
    runSelfTests: runTests,
    setSource: (source) => setSource(source),
    setLocale,
    getLocale
  };
}

function handleFrame(info) {
  if (splashDismissed) return;
  const progress = info.calibrating ? Math.max(0, Math.min(1, engine?.detector?.progress ?? 0)) : 1;
  if (splashBar) {
    splashBar.style.animation = "none";
    splashBar.style.transition = "width 140ms linear";
    splashBar.style.width = `${Math.max(6, Math.round(progress * 100))}%`;
  }
  const status = info.calibrating
    ? `${t("sensor.calibrating")} · ${formatInteger(progress * 100)} %`
    : t("app.ready");
  setText(splashStatusText, status);
  if (!info.calibrating) enableSplash();
}

function enableSplash() {
  if (splashReady) return;
  splashReady = true;
  splashEnter.disabled = false;
  setText(splashStatusText, t("app.ready"));
  if (splashBar) {
    splashBar.style.animation = "none";
    splashBar.style.width = "100%";
  }
  try {
    splashEnter.focus({ preventScroll: true });
  } catch {
    splashEnter.focus();
  }
}

function enterStation() {
  if (splashDismissed || splashEnter.disabled) return;
  splashDismissed = true;
  splash.classList.add("is-hidden");
  document.body.classList.remove("is-booting");
  document.body.classList.add("is-entered");
  window.setTimeout(() => {
    splash?.remove();
  }, 700);
  $("viewport")?.focus({ preventScroll: true });
  announce(t("app.ready"));
  if (pendingLiveCamera) {
    pendingLiveCamera = false;
    setSource("camera");
  }
}

/* ------------------------------------------------------------------ */
/* Snapshot synchronisation                                            */
/* ------------------------------------------------------------------ */

function refreshUI(force = false) {
  if (!engine) return;
  const snapshot = engine.getSnapshot();
  lastSnapshot = snapshot;
  const now = performance.now();
  if (!force && now - lastUiAt < UI_INTERVAL * 0.65) return;
  lastUiAt = now;

  syncHeader(snapshot);
  syncScene(snapshot);
  syncSensor(snapshot);
  syncSource(snapshot);
  syncTarget(snapshot);
  syncControl(snapshot);
  syncDetector(snapshot);
  syncMetrics(snapshot);
  syncInputs(snapshot);
  updateTransportUI(snapshot);

  if (eventsDirty) renderEvents();

  if (now - lastChartAt >= CHART_INTERVAL || force) {
    lastChartAt = now;
    drawCharts(snapshot, force);
  }
}

function syncHeader(snapshot) {
  const state = snapshot.paused ? "paused" : snapshot.calibrating ? "calibrating" : snapshot.control.state;
  const chip = $("liveStatus");
  if (chip) chip.dataset.state = state;
  setText("liveStatusText", t(state === "paused" ? "header.paused" : `state.${state}`));
  setText("missionClock", formatClock(snapshot.time));
  setText("headerFps", formatInteger(snapshot.displayFps));
  setText(
    "footerRate",
    `${t("units.fps", { value: formatInteger(snapshot.detectionFps) })} · ${formatInteger(snapshot.displayFps)} ${t("header.fps")}`
  );
  setText("footerBuild", `${APP.name} v${APP.version} · ${APP.build}`);

  const stageText = snapshot.calibrating
    ? t("sensor.calibrationProgress", { percent: formatInteger((snapshot.calibrationProgress || 0) * 100) })
    : snapshot.paused
      ? t("header.paused")
      : t("header.live");
  setText("stageCalibrationText", stageText);
}

function syncScene(snapshot) {
  const scenario = snapshot.scenario;
  const fov = snapshot.settings.fov;
  setText("scenarioTag", t(scenario.tagKey));
  setText("scenarioName", t(scenario.nameKey));
  setText("scenarioDesc", t(scenario.descKey));
  setText("sceneInsects", t("controls.insectsValue", { count: formatInteger(snapshot.scene.insects) }));
  setText("sceneSpeed", formatSpeed(snapshot.scene.avgSpeed));
  setText(
    "sceneOccluders",
    `${formatInteger(snapshot.scene.occluders)} · ${formatPercent(snapshot.settings.occlusion * 100, 0)}`
  );
  setText("scenarioSeed", formatInteger(snapshot.settings.seed));

  setText("stageScenarioName", t(scenario.nameKey));
  setText("stageScenarioTag", t(scenario.tagKey));
  setText("stageInsects", t("controls.insectsValue", { count: formatInteger(snapshot.scene.insects) }));
  setText("stageLux", t("units.lux", { value: formatInteger(snapshot.lux) }));
  setText("analyticsScenario", t(scenario.nameKey));
  if (snapshot.source === "camera") {
    setText("stageScenarioName", t("source.cameraLive"));
    setText("stageScenarioTag", t("source.cameraTag"));
    setText("stageInsects", t("controls.insectsValue", { count: formatInteger(snapshot.confirmedTracks) }));
    setText("stageLux", t("source.live"));
    setText("analyticsScenario", t("source.cameraLive"));
    setText("sceneInsects", t("controls.insectsValue", { count: formatInteger(snapshot.confirmedTracks) }));
  }

  const active = scenario.id;
  for (const card of $("scenarioList")?.querySelectorAll("[data-scenario]") || []) {
    const isActive = card.dataset.scenario === active;
    card.classList.toggle("is-active", isActive);
    card.setAttribute("aria-pressed", isActive ? "true" : "false");
  }

  const stageChip = $("stageCalibrationChip");
  if (stageChip) stageChip.dataset.state = snapshot.calibrating ? "calibrating" : snapshot.paused ? "paused" : "tracking";

  // Keep the stationary scenario description panel in sync if the locale changed.
  setText("fovSelect", $("fovSelect")?.value);
  void fov;
}

function syncSensor(snapshot) {
  const calibrating = snapshot.calibrating;
  const progress = Math.max(0, Math.min(1, snapshot.calibrationProgress || 0));
  const percent = Math.round(progress * 100);
  const card = $("calibrationCard");
  card?.classList.toggle("is-ready", !calibrating);
  setText("calibrationText", calibrating ? t("sensor.calibrating") : t("sensor.calibrated"));
  setText("calibrationPct", `${formatInteger(percent)}%`);
  const bar = $("calibrationBar");
  if (bar) bar.style.width = `${calibrating ? Math.max(2, percent) : 100}%`;

  const lightLevel = lightLabel(snapshot.settings.light);
  setText(
    "lightValue",
    `${lightLevel} · ${t("controls.lightValue", {
      percent: formatInteger(snapshot.settings.light * 100),
      lux: formatInteger(snapshot.lux)
    })}`
  );
  setText(
    "insectValue",
    t("controls.insectsValue", {
      count: formatInteger(snapshot.source === "camera" ? snapshot.confirmedTracks : snapshot.scene.insects)
    })
  );
  setText("occlusionValue", formatPercent(snapshot.settings.occlusion * 100, 0));
  setText("windValue", formatPercent(snapshot.settings.wind * 100, 0));

  setValue("sensorRes", `${snapshot.settings.sensorWidth}x${snapshot.settings.sensorHeight}`);
  setValue("sensorFps", snapshot.settings.fps);
  setValue("fovSelect", snapshot.settings.fov);

  setValue("lightRange", Math.round(snapshot.settings.light * 100));
  setValue("insectRange", snapshot.scene.insects);
  setValue("occlusionRange", Math.round(snapshot.settings.occlusion * 100));
  setValue("windRange", Math.round(snapshot.settings.wind * 100));
  setValue("seedInput", snapshot.settings.seed);
  setChecked("irToggle", snapshot.settings.ir);
  setChecked("motionBlurToggle", snapshot.settings.motionBlur);

  setText(
    "detectorStatus",
    calibrating ? t("detector.calibrating") : t("detector.calibrated")
  );
  const detectorChip = $("detectorStatusChip");
  if (detectorChip) detectorChip.dataset.state = calibrating ? "calibrating" : "tracking";
}

function syncSource(snapshot) {
  const live = snapshot.source === "camera";
  document.body.classList.toggle("live-camera", live);
  for (const button of $("sourceModes")?.querySelectorAll("[data-source]") || []) {
    const active = button.dataset.source === snapshot.source;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
  const cam = snapshot.liveCamera || {};
  setText(
    "cameraStatus",
    live
      ? cam.ready
        ? `${t("source.live")} · ${formatInteger(cam.width || 0)} × ${formatInteger(cam.height || 0)}`
        : t("source.live")
      : t("source.off")
  );
  // Simulation-only controls are disabled in live mode (the engine also ignores them).
  const simOnlyIds = ["lightRange", "insectRange", "occlusionRange", "windRange", "seedInput", "seedApplyBtn", "regenBtn", "irToggle", "motionBlurToggle", "sensorFps", "speedRange", "gtToggle"];
  for (const id of simOnlyIds) setDisabled(id, live);
  for (const card of $("scenarioList")?.querySelectorAll("[data-scenario]") || []) {
    card.disabled = live;
    card.setAttribute("aria-disabled", live ? "true" : "false");
  }
}

function syncTarget(snapshot) {
  const hasTarget = Boolean(snapshot.target);
  setHidden("targetEmpty", hasTarget);
  setHidden("targetContent", !hasTarget);

  setDisabled("releaseTargetBtn", !hasTarget);
  setDisabled("nextTargetBtn", snapshot.confirmedTracks === 0);

  if (!hasTarget) {
    if (snapshot.control.state) {
      // The empty state copy already describes the search loop.
    }
    return;
  }

  const target = snapshot.target;
  const state = snapshot.control.state;
  const species = snapshot.targetSpecies || "unknown";
  setText("targetId", String(target.id).padStart(2, "0"));
  setText(
    "targetSpecies",
    snapshot.source === "camera" ? t("species.movingObject") : speciesLabel(species)
  );
  setText("targetState", t(`state.${state}`));
  const chip = $("targetStateChip");
  if (chip) chip.dataset.state = state;
  setText("targetConfidence", formatPercent(target.confidence * 100, 0));
  setText("targetAz", formatAngle(target.az, 2));
  setText("targetEl", formatAngle(target.el, 2));
  setText("targetErrX", formatPx(snapshot.targetErrorPx.x, 1));
  setText("targetErrY", formatPx(snapshot.targetErrorPx.y, 1));
  setText("targetErrorPx", formatPx(Math.hypot(snapshot.targetErrorPx.x, snapshot.targetErrorPx.y), 1));
  setText("targetSpeed", formatSpeed(Math.hypot(target.vaz, target.vel)));
  setText("targetAge", t("units.seconds", { value: formatDecimal(target.age, 1) }));
  setText(
    "targetTrackCount",
    t("target.trackCountValue", {
      confirmed: formatInteger(snapshot.confirmedTracks),
      total: formatInteger(snapshot.totalTracks)
    })
  );
  setHidden("targetOccludedChip", !(snapshot.targetGt && snapshot.targetGt.occluded));
  setHidden("targetManualChip", snapshot.control.manualId === null);

  let statusKey = "target.statusAcquiring";
  if (snapshot.locked) statusKey = "target.statusLocked";
  else if (state === "coasting") statusKey = "target.statusCoasting";
  else if (state === "searching") statusKey = "target.statusSearching";
  setText("targetStatusNote", t(statusKey));

  const policy = snapshot.settings.policy;
  if ($("policySelect")?.value !== policy) {
    setValue("policySelect", policy);
    updatePolicyHint(policy);
  }
}

function syncControl(snapshot) {
  const state = snapshot.control.state;
  const chip = $("controlStateChip");
  if (chip) chip.dataset.state = state;
  setText("controlState", t(`state.${state}`));

  const custom = snapshot.settings.presetName === "custom";
  setHidden("presetCustomChip", !custom);
  for (const button of document.querySelectorAll("[data-preset]")) {
    const active = !custom && button.dataset.preset === snapshot.settings.presetName;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }

  const camera = snapshot.camera;
  setText(
    "gimbalTravel",
    t("control.travelValue", {
      pan: formatDecimal(camera.travelPan || 0, 1),
      tilt: formatDecimal(camera.travelTilt || 0, 1)
    })
  );
  setText("panAngle", formatAngle(camera.pan, 1));
  setText("tiltAngle", formatAngle(camera.tilt, 1));
  setText("panSpeed", formatSpeed(camera.panVel));
  setText("tiltSpeed", formatSpeed(camera.tiltVel));
  setText("panCommand", formatSpeed(snapshot.control.command.pan));
  setText("tiltCommand", formatSpeed(snapshot.control.command.tilt));

  const gains = snapshot.settings.gains;
  setValue("panKp", gains.pan.kp);
  setValue("panKi", gains.pan.ki);
  setValue("panKd", gains.pan.kd);
  setValue("tiltKp", gains.tilt.kp);
  setValue("tiltKi", gains.tilt.ki);
  setValue("tiltKd", gains.tilt.kd);

  const feedforward = clamp(snapshot.settings.feedforward * 100, 0, 150);
  setValue("feedforward", Math.round(feedforward));
  setText("feedforwardValue", formatPercent(feedforward, 0));
  setValue("deadband", snapshot.settings.deadband);
  setText("deadbandValue", formatDeg(snapshot.settings.deadband, 3));
  setValue("latency", Math.round(snapshot.settings.latencyMs));
  setText("latencyValue", formatMs(snapshot.settings.latencyMs, 0));
  setValue("maxSpeed", Math.round(snapshot.settings.maxSpeed));
  setText("maxSpeedValue", formatSpeed(snapshot.settings.maxSpeed, 0));

  setDisabled("stepTestBtn", Boolean(snapshot.stepTest?.pending));
}

function syncDetector(snapshot) {
  const mode = snapshot.settings.detectorMode;
  for (const card of $("detectorModes")?.querySelectorAll("[data-mode]") || []) {
    const active = card.dataset.mode === mode;
    card.classList.toggle("is-active", active);
    card.setAttribute("aria-pressed", active ? "true" : "false");
    // Oracle reads simulator positions — meaningless (and unavailable) on a real camera.
    if (card.dataset.mode === "oracle") {
      card.disabled = snapshot.source === "camera";
      card.setAttribute("aria-disabled", snapshot.source === "camera" ? "true" : "false");
    }
  }
  setHidden("oracleWarning", mode !== "oracle");
  setText("detectorMethod", t(`detector.${mode}.name`));
  setText(
    "detectorStatus",
    snapshot.calibrating ? t("detector.calibrating") : t("detector.calibrated")
  );

  const sensitivity = snapshot.settings.detector.sensitivity * 100;
  setValue("sensitivity", Math.round(sensitivity));
  setText("sensitivityValue", t("detector.sensitivityValue", { value: formatInteger(sensitivity) }));
  setValue("minArea", snapshot.settings.detector.minArea);
  setText("minAreaValue", t("detector.minSizeValue", { value: formatInteger(snapshot.settings.detector.minArea) }));

  const stats = snapshot.detectorStats || {};
  setText("detThreshold", Number.isFinite(stats.threshold) ? formatDecimal(stats.threshold, 1) : "—");
  setText("detComponents", formatInteger(stats.components || 0));
  setText("detAccepted", formatInteger(stats.accepted || 0));
  setText("detMs", formatMs(stats.ms || 0, 1));

  const tracker = snapshot.settings.tracker;
  setValue("gate", tracker.gateDeg);
  setText("gateValue", t("detector.gateValue", { value: formatDecimal(tracker.gateDeg, 1) }));
  setValue("maxAge", Math.round(tracker.maxAge * 1000));
  setText("maxAgeValue", t("detector.maxAgeValue", { value: formatInteger(tracker.maxAge * 1000) }));
  setValue("minHits", tracker.minHits);
  setText("minHitsValue", t("detector.minHitsValue", { value: formatInteger(tracker.minHits) }));
  setValue("appearance", tracker.colorWeight);
  setText("appearanceValue", t("detector.appearanceValue", { value: formatDecimal(tracker.colorWeight, 2) }));
}

function syncMetrics(snapshot) {
  const m = snapshot.metrics;
  const detection = m.detection;
  const tracking = m.tracking;
  const control = m.control;
  const latency = m.latency;

  setText("metricRmse", control.frames ? formatPx(control.rmse, 1) : "—");
  setText("metricMaxError", control.frames ? formatPx(control.maxErr, 1) : "—");
  setText("metricBias", `${formatDecimal(control.biasX, 1)} / ${formatDecimal(control.biasY, 1)} px`);
  setText("metricLock", formatPercent(control.lockPct, 1));
  setText("metricFrames", formatInteger(control.frames));
  setText("metricGt", formatInteger(tracking.gtCount));

  setText("metricF1", formatPercent(detection.f1 * 100, 0));
  setText("metricPrecision", formatPercent(detection.precision * 100, 0));
  setText("metricRecall", formatPercent(detection.recall * 100, 0));
  setText("metricMap", formatDecimal(detection.ap, 3));
  setText("metricMeanIou", formatDecimal(detection.meanIou, 2));
  setText("metricDetections", formatInteger(m.counts.detections));

  setText("metricMota", formatPercent(tracking.mota * 100, 1));
  setText("metricMotp", formatPx(tracking.motp, 1));
  setText("metricIds", formatInteger(tracking.idSwitches));
  setText("metricLatency", formatMs(latency.loop, 1));
  setText("metricProcessing", formatMs(latency.processing, 1));
  setText("metricTracks", formatInteger(tracking.active));

  setText("metricSettle", control.settleMs === null ? "—" : formatMs(control.settleMs, 0));
  setText("metricOvershoot", control.overshootPct === null ? "—" : formatPercent(control.overshootPct, 1));
  setText("metricMotp2", formatPx(tracking.motp, 1));
  setText("metricIds2", formatInteger(tracking.idSwitches));
  setText("metricTrackCount", formatInteger(tracking.active));
  setText("metricLosses", formatInteger(control.losses));

  if (snapshot.source === "camera" || m.scoredGroundTruth === false) {
    // No referee on a real camera: detection/tracking scores would be fake 0%.
    setText("metricF1", "—");
    setText("metricPrecision", "—");
    setText("metricRecall", "—");
    setText("metricMap", "—");
    setText("metricMeanIou", "—");
    setText("metricMota", "—");
    setText("metricMotp", "—");
    setText("metricMotp2", "—");
    setText("metricIds", "—");
    setText("metricIds2", "—");
    setText("metricGt", "—");
  }

  setText("sessionTime", formatClockShort(m.elapsed));
  const elapsedNode = document.querySelector('[data-dynamic="sessionElapsed"]');
  if (elapsedNode) setText(elapsedNode, t("metrics.sessionElapsed", { time: formatClockShort(m.elapsed) }));
}

function syncInputs(snapshot) {
  setChecked("overlaysToggle", snapshot.settings.overlays);
  setChecked("gtToggle", snapshot.settings.showGroundTruth);
  setChecked("detToggle", snapshot.settings.showDetections);
  setValue("speedRange", snapshot.settings.speed);
  setText("speedValue", t("transport.speedValue", { value: formatDecimal(snapshot.settings.speed, 2) }));
  updateFocusUI();
}

function updateTransportUI(snapshot = null) {
  const running = snapshot ? snapshot.running : engine?.running;
  const live = (snapshot?.source || engine?.settings?.source) === "camera";
  const labelKey = live ? (running ? "transport.pauseLive" : "transport.playLive") : running ? "transport.pause" : "transport.play";
  setText("playLabel", t(labelKey));
  setAttr("playBtn", "title", t(labelKey));
  setAttr("playBtn", "aria-label", t(labelKey));
  const playIcon = $("playIcon");
  const playUse = playIcon?.querySelector("use");
  if (playUse) playUse.setAttribute("href", running ? "#i-pause" : "#i-play");

  const recording = Boolean(engine?.recording || (mediaRecorder && mediaRecorder.state === "recording"));
  const recordLabelKey = recording ? "transport.stopRecord" : "transport.record";
  setText("recordLabel", t(recordLabelKey));
  setAttr("recordBtn", "title", t(recordLabelKey));
  setAttr("recordBtn", "aria-label", t(recordLabelKey));
  $("recordBtn")?.classList.toggle("is-recording", recording);
  const recordUse = $("recordIcon")?.querySelector("use");
  if (recordUse) recordUse.setAttribute("href", recording ? "#i-stop" : "#i-record");

  const focus = document.body.classList.contains("focus-mode");
  const focusUse = $("focusIcon")?.querySelector("use");
  if (focusUse) focusUse.setAttribute("href", focus ? "#i-compress" : "#i-expand");
}

function updateFocusUI() {
  const active = document.body.classList.contains("focus-mode");
  const button = $("focusToggle");
  if (!button) return;
  button.setAttribute("aria-pressed", active ? "true" : "false");
  button.setAttribute("aria-label", t(active ? "nav.exitFullscreen" : "nav.fullscreen"));
  button.setAttribute("title", t(active ? "nav.exitFullscreen" : "nav.fullscreen"));
  const use = $("focusIcon")?.querySelector("use");
  if (use) use.setAttribute("href", active ? "#i-compress" : "#i-expand");
}

function drawCharts(snapshot, force = false) {
  if (!errorChart || !panTiltChart) return;
  const labels = chartLabels();
  errorChart.setLabels(labels.error);
  panTiltChart.setLabels(labels.panTilt);
  errorChart.draw(snapshot.metrics.history, snapshot.time, labels.error);
  panTiltChart.draw(snapshot.metrics.history, snapshot.time, labels.panTilt);
  void force;
}

/* ------------------------------------------------------------------ */
/* Controls                                                            */
/* ------------------------------------------------------------------ */

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

function toggleFlag(id, setter) {
  const box = $(id);
  if (!box) return;
  box.checked = !box.checked;
  setter(box.checked);
}

function toggleRunning() {
  if (!engine) return;
  const running = engine.toggleRunning();
  engine.emit(
    running ? "events.resumed" : "events.paused",
    {},
    "system",
    "info"
  );
  addToast(t(running ? "transport.simulationResumed" : "transport.simulationPaused"), "info");
  updateTransportUI(engine.getSnapshot());
}

function stepOnce() {
  if (!engine) return;
  engine.setRunning(false);
  engine.stepOnce();
  addToast(t("transport.frameStep"), "info");
  updateTransportUI(engine.getSnapshot());
}

function resetScenario() {
  if (!engine) return;
  engine.resetScenario();
  addToast(t("transport.resetDone"), "success");
  refreshUI(true);
}

async function setSource(source) {
  if (!engine) return;
  const next = source === "camera" ? "camera" : "simulation";
  if (engine.settings.source === next) return;
  try {
    await engine.setSource(next);
  } catch (error) {
    console.error(error);
    // The engine already emitted events.cameraError, which toasts as danger.
    refreshUI(true);
    return;
  }
  addToast(t(next === "camera" ? "toast.cameraOn" : "toast.cameraOff"), next === "camera" ? "success" : "info");
  refreshUI(true);
}

function selectScenario(id) {
  if (!engine) return;
  if (engine.settings.source === "camera") {
    addToast(t("source.simOnly"), "warning");
    return;
  }
  const scenario = SCENARIOS.find((item) => item.id === id);
  if (!scenario) return;
  engine.loadScenario(id);
  engine.emit("events.scenarioChanged", { scenarioId: id }, "system", "info");
  renderScenarioCards();
  refreshUI(true);
}

function setLighting(value, { commit = false } = {}) {
  if (!engine) return;
  const light = clamp(value / 100, 0.02, 1);
  engine.setLighting(light, { recalibrate: false });
  if (commit) {
    engine.emit(
      "events.lightChanged",
      { value: Math.round(light * 100), lux: engine.getLux() },
      "system",
      "info"
    );
    engine.beginCalibration("light");
  }
  syncSensor(engine.getSnapshot());
}

function setOcclusion(value, { commit = false } = {}) {
  if (!engine) return;
  const occlusion = clamp(value / 100, 0, 1);
  engine.setOcclusion(occlusion, { recalibrate: false });
  if (commit) engine.beginCalibration("occlusion");
}

function setWind(value) {
  if (!engine) return;
  engine.setWind(clamp(value / 100, 0, 1));
}

function applyScenarioSeed() {
  if (!engine) return;
  const input = $("seedInput");
  const seed = clamp(Math.round(Number(input?.value) || 1), 1, 999999);
  engine.setSeed(seed);
  if (input) input.value = String(seed);
  refreshUI(true);
}

function recalibrate() {
  if (!engine) return;
  engine.beginCalibration("manual");
  addToast(t("toast.calibrating"), "info");
}

function changeSensorResolution() {
  if (!engine) return;
  const [width, height] = String($("sensorRes")?.value || "1280x720").split("x").map(Number);
  engine.setResolution(width, height);
  engine.emit("events.resolutionChanged", { value: `${width} × ${height}` }, "system", "info");
}

function changeSensorFps() {
  if (!engine) return;
  const fps = Number($("sensorFps")?.value) || 30;
  engine.setSensorFps(fps);
  engine.emit("events.sensorFps", { value: fps }, "system", "info");
  refreshUI(true);
}

function changeFov() {
  if (!engine) return;
  const fov = Number($("fovSelect")?.value) || 58;
  engine.emit("events.fovChanged", { value: fov }, "system", "info");
  engine.setFov(fov);
  refreshUI(true);
}

function changeIR() {
  if (!engine) return;
  const enabled = Boolean($("irToggle")?.checked);
  engine.emit(enabled ? "events.irOn" : "events.irOff", {}, "system", "info");
  engine.setIR(enabled);
  refreshUI(true);
}

function changeMotionBlur() {
  if (!engine) return;
  engine.setMotionBlur(Boolean($("motionBlurToggle")?.checked));
}

function setDetectorMode(mode) {
  if (!engine) return;
  engine.setDetectorMode(mode);
  engine.emit("events.detectorChanged", { mode }, "detection", mode === "oracle" ? "warning" : "info");
  syncDetector(engine.getSnapshot());
}

function applyGain(axis) {
  if (!engine) return;
  const prefix = axis === "pan" ? "pan" : "tilt";
  const kp = Number($(`${prefix}Kp`)?.value);
  const ki = Number($(`${prefix}Ki`)?.value);
  const kd = Number($(`${prefix}Kd`)?.value);
  if (![kp, ki, kd].every(Number.isFinite)) return;
  engine.setGains({ [axis]: { kp, ki, kd } });
}

function applyPreset(name) {
  if (!engine) return;
  engine.setPreset(name);
  refreshUI(true);
}

function autoTune() {
  if (!engine) return;
  engine.autoTune();
  addToast(t("events.autoTune", { latency: formatInteger(engine.settings.latencyMs) }), "success");
  refreshUI(true);
}

function injectStepTest() {
  if (!engine) return;
  engine.injectStepTest(10);
  addToast(t("toast.step"), "info");
  refreshUI(true);
}

function resetController() {
  if (!engine) return;
  engine.resetController();
  refreshUI(true);
}

function resetTracker() {
  if (!engine) return;
  engine.resetTracker();
  refreshUI(true);
}

function cycleTarget() {
  if (!engine) return;
  const id = engine.nextTarget();
  if (id === null) {
    addToast(t("toast.noTarget"), "warning");
    return;
  }
  engine.emit("events.targetSwitched", { id }, "target", "success");
  addToast(t("toast.targetSelected", { id }), "success");
  refreshUI(true);
}

function releaseTarget() {
  if (!engine) return;
  engine.releaseTarget();
  refreshUI(true);
}

function selectViewportTarget(event) {
  if (!engine || !lastSnapshot) return;
  if (lastSnapshot.calibrating) {
    addToast(t("toast.detectOffline"), "warning");
    return;
  }
  const canvas = $("viewport");
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = ((event.clientX - rect.left) / rect.width) * canvas.width;
  const y = ((event.clientY - rect.top) / rect.height) * canvas.height;
  let best = null;
  let bestDistance = Infinity;
  for (const track of lastSnapshot.tracks || []) {
    if (!track.confirmed) continue;
    const point = projectAzEl(
      track.az,
      track.el,
      lastSnapshot.camera,
      lastSnapshot.settings.fov,
      lastSnapshot.displayWidth,
      lastSnapshot.displayHeight
    );
    if (point.x < 0 || point.y < 0 || point.x > lastSnapshot.displayWidth || point.y > lastSnapshot.displayHeight) continue;
    const distance = Math.hypot(point.x - x, point.y - y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = track;
    }
  }
  if (best && bestDistance <= 64) {
    if (engine.setManualTarget(best.id)) {
      engine.emit("events.targetSwitched", { id: best.id }, "target", "success");
      addToast(t("toast.targetSelected", { id: best.id }), "success");
      refreshUI(true);
      return;
    }
  }
  addToast(t("toast.noTarget"), "warning");
}

function toggleFocus() {
  const active = document.body.classList.toggle("focus-mode");
  updateFocusUI();
  addToast(t(active ? "nav.fullscreen" : "nav.exitFullscreen"), "info");
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function fileStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function saveSnapshot() {
  if (!engine) return;
  const canvas = $("viewport");
  if (!canvas || typeof canvas.toBlob !== "function") {
    addToast(t("toast.error"), "danger");
    return;
  }
  canvas.toBlob((blob) => {
    if (!blob) {
      addToast(t("toast.error"), "danger");
      return;
    }
    downloadBlob(blob, `atlas-${getLocale()}-${fileStamp()}.png`);
    addToast(t("toast.snapshot"), "success");
    engine.emit("events.snapshot", {}, "system", "success");
  }, "image/png");
}

function pickMimeType() {
  if (typeof window.MediaRecorder === "undefined") return null;
  const candidates = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      // keep looking
    }
  }
  return "";
}

function startRecording() {
  if (!engine) return;
  const canvas = $("viewport");
  if (!canvas || typeof canvas.captureStream !== "function" || typeof window.MediaRecorder === "undefined") {
    addToast(t("toast.recordUnsupported"), "warning");
    return;
  }
  const mimeType = pickMimeType();
  if (mimeType === null) {
    addToast(t("toast.recordUnsupported"), "warning");
    return;
  }
  try {
    recordStream = canvas.captureStream(30);
    recordedChunks = [];
    mediaRecorder = mimeType
      ? new MediaRecorder(recordStream, { mimeType })
      : new MediaRecorder(recordStream);
    mediaRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size) recordedChunks.push(event.data);
    };
    mediaRecorder.onstop = () => {
      const type = mediaRecorder?.mimeType || "video/webm";
      const blob = new Blob(recordedChunks, { type });
      if (blob.size) downloadBlob(blob, `atlas-demo-${getLocale()}-${fileStamp()}.webm`);
      recordedChunks = [];
      mediaRecorder = null;
      if (recordStream) {
        for (const track of recordStream.getTracks()) track.stop();
        recordStream = null;
      }
      engine?.setRecording(false);
      updateTransportUI(engine?.getSnapshot());
      addToast(t("toast.recordingStopped"), "success");
      engine?.emit("events.recordingStopped", {}, "system", "success");
    };
    mediaRecorder.start(250);
    engine.setRecording(true);
    updateTransportUI(engine.getSnapshot());
    addToast(t("toast.recordStarted"), "success");
    engine.emit("events.recording", {}, "system", "success");
  } catch (error) {
    console.error(error);
    addToast(t("toast.recordUnsupported"), "danger");
    if (recordStream) {
      for (const track of recordStream.getTracks()) track.stop();
      recordStream = null;
    }
    mediaRecorder = null;
    engine.setRecording(false);
  }
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== "inactive") {
    mediaRecorder.stop();
  } else {
    engine?.setRecording(false);
    updateTransportUI(engine?.getSnapshot());
  }
}

function toggleRecording() {
  if (mediaRecorder && mediaRecorder.state === "recording") stopRecording();
  else startRecording();
}

/* ------------------------------------------------------------------ */
/* Dialogs and help                                                    */
/* ------------------------------------------------------------------ */

function openDialog(dialog) {
  if (!dialog || dialog.open) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

function closeDialog(dialog) {
  if (!dialog || !dialog.open) return;
  dialog.close();
}

function showHelpTab(name, focus = false) {
  const tabs = [...document.querySelectorAll("[data-help-tab]")];
  const panels = [...document.querySelectorAll("[data-help-panel]")];
  for (const tab of tabs) {
    const active = tab.dataset.helpTab === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.tabIndex = active ? 0 : -1;
    if (active && focus) tab.focus();
  }
  for (const panel of panels) {
    const active = panel.dataset.helpPanel === name;
    panel.hidden = !active;
    panel.classList.toggle("is-active", active);
  }
}

function openHelp() {
  showHelpTab("guide");
  openDialog($("helpDialog"));
}

function openTests() {
  openDialog($("testsDialog"));
  if (testsRunning) return;
  if (lastTestResults) {
    renderTestList(lastTestResults);
    return;
  }
  renderTestList();
  window.setTimeout(() => {
    if (!testsRunning) runTests();
  }, 140);
}

/* ------------------------------------------------------------------ */
/* Self-tests                                                          */
/* ------------------------------------------------------------------ */

async function runTests() {
  if (testsRunning || !engine) return;
  testsRunning = true;
  const wasRunning = engine.running;
  const results = new Map();
  const status = $("testsStatus");
  const summary = $("testsSummary");
  const bar = $("testsBar");
  const button = $("testRunBtn");

  setText(status, t("tests.running"));
  setText(summary, t("tests.note"));
  setText("testRunLabel", t("tests.running"));
  setDisabled(button, true);
  if (bar) bar.style.width = "0%";
  renderTestList();

  try {
    engine.setRunning(false);
    const outcome = await runSelfTests({
      onStart: ({ total }) => {
        if (bar) bar.style.width = "0%";
        void total;
      },
      onProgress: ({ id, index, total }) => {
        const row = document.getElementById(`test-row-${id}`);
        if (row) {
          row.classList.add("is-running");
          const state = row.querySelector(".test-item__status");
          if (state) state.textContent = t("tests.running");
        }
        if (bar) bar.style.width = `${Math.round((index / total) * 100)}%`;
      },
      onResult: (result, index, total) => {
        results.set(result.id, result);
        updateTestRow(result);
        if (bar) bar.style.width = `${Math.round(((index + 1) / total) * 100)}%`;
      }
    });
    lastTestResults = results;
    setText(status, outcome.ok ? t("tests.allPass") : t("tests.someFail"));
    setText(
      summary,
      t("tests.summary", {
        passed: formatInteger(outcome.passed),
        failed: formatInteger(outcome.failed),
        duration: formatInteger(outcome.durationMs)
      })
    );
    setText("testRunLabel", t("tests.runAgain"));
    addToast(
      outcome.ok
        ? t("toast.selfTestPass", { count: formatInteger(outcome.total) })
        : t("toast.selfTestFail", { failed: formatInteger(outcome.failed), count: formatInteger(outcome.total) }),
      outcome.ok ? "success" : "danger"
    );
    engine.emit(
      "events.selfTests",
      { passed: outcome.passed, total: outcome.total },
      "system",
      outcome.ok ? "success" : "danger"
    );
  } catch (error) {
    console.error(error);
    setText(status, t("tests.someFail"));
    setText(summary, error instanceof Error ? error.message : String(error));
    addToast(t("toast.error"), "danger");
  } finally {
    testsRunning = false;
    setDisabled(button, false);
    if (wasRunning) engine.setRunning(true);
    refreshUI(true);
  }
}

/* ------------------------------------------------------------------ */
/* Keyboard shortcuts                                                  */
/* ------------------------------------------------------------------ */

function isTextTarget(target) {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

function onKeyDown(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  if (isTextTarget(event.target)) return;

  if (!splashDismissed && event.key === "Enter") {
    if (!splashEnter.disabled) {
      event.preventDefault();
      enterStation();
    }
    return;
  }
  if (!splashDismissed) return;

  const key = event.key;
  if (event.code === "Space") {
    event.preventDefault();
    toggleRunning();
    return;
  }
  if (key === "R" || key === "r") {
    event.preventDefault();
    resetScenario();
    return;
  }
  if (key === "T" || key === "t") {
    event.preventDefault();
    cycleTarget();
    return;
  }
  if (key === "G" || key === "g") {
    event.preventDefault();
    toggleFlag("gtToggle", (value) => engine.setGroundTruth(value));
    return;
  }
  if (key === "D" || key === "d") {
    event.preventDefault();
    toggleFlag("detToggle", (value) => engine.setDetections(value));
    return;
  }
  if (key === "O" || key === "o") {
    event.preventDefault();
    toggleFlag("overlaysToggle", (value) => engine.setOverlays(value));
    return;
  }
  if (key === "F" || key === "f") {
    event.preventDefault();
    toggleFocus();
    return;
  }
  if (key === "S" || key === "s") {
    event.preventDefault();
    saveSnapshot();
    return;
  }
  if (key === "L" || key === "l") {
    event.preventDefault();
    setLocale(getLocale() === "en" ? "fr" : "en");
    return;
  }
  if (key === "?" || (key === "/" && event.shiftKey)) {
    event.preventDefault();
    openHelp();
    return;
  }
  if (/^[1-6]$/.test(key)) {
    event.preventDefault();
    selectScenario(SCENARIOS[Number(key) - 1].id);
  }
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

function on(target, event, handler, options) {
  const node = typeof target === "string" ? $(target) : target;
  node?.addEventListener(event, handler, options);
}

function wireControls() {
  on("splashEnter", "click", enterStation);
  on("scenarioList", "click", (event) => {
    const card = event.target.closest("[data-scenario]");
    if (card) selectScenario(card.dataset.scenario);
  });
  on("policySelect", "change", (event) => {
    engine.setPolicy(event.target.value);
    updatePolicyHint(event.target.value);
    refreshUI(true);
  });
  on("sourceModes", "click", (event) => {
    const button = event.target.closest("[data-source]");
    if (button && !button.disabled) setSource(button.dataset.source);
  });
  on("nextTargetBtn", "click", cycleTarget);
  on("releaseTargetBtn", "click", releaseTarget);

  on("playBtn", "click", toggleRunning);
  on("stepBtn", "click", stepOnce);
  on("resetBtn", "click", resetScenario);
  on("snapshotBtn", "click", saveSnapshot);
  on("recordBtn", "click", toggleRecording);
  on("speedRange", "input", (event) => {
    const speed = Number(event.target.value);
    engine.setSpeed(speed);
    setText("speedValue", t("transport.speedValue", { value: formatDecimal(speed, 2) }));
  });
  on("overlaysToggle", "change", (event) => engine.setOverlays(event.target.checked));
  on("gtToggle", "change", (event) => engine.setGroundTruth(event.target.checked));
  on("detToggle", "change", (event) => engine.setDetections(event.target.checked));
  on("focusToggle", "click", toggleFocus);

  on("sensorRes", "change", changeSensorResolution);
  on("sensorFps", "change", changeSensorFps);
  on("fovSelect", "change", changeFov);
  on("lightRange", "input", (event) => setLighting(Number(event.target.value)));
  on("lightRange", "change", (event) => setLighting(Number(event.target.value), { commit: true }));
  on("insectRange", "input", (event) => engine.setInsectCount(Number(event.target.value)));
  on("occlusionRange", "input", (event) => setOcclusion(Number(event.target.value)));
  on("occlusionRange", "change", (event) => setOcclusion(Number(event.target.value), { commit: true }));
  on("windRange", "input", (event) => setWind(Number(event.target.value)));
  on("irToggle", "change", changeIR);
  on("motionBlurToggle", "change", changeMotionBlur);
  on("seedApplyBtn", "click", applyScenarioSeed);
  on("seedInput", "keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyScenarioSeed();
    }
  });
  on("regenBtn", "click", () => {
    engine.regenerate();
    refreshUI(true);
  });
  on("recalibrateBtn", "click", recalibrate);

  on("detectorModes", "click", (event) => {
    const card = event.target.closest("[data-mode]");
    if (card) setDetectorMode(card.dataset.mode);
  });
  on("sensitivity", "input", (event) => {
    engine.setSensitivity(Number(event.target.value));
    setText("sensitivityValue", t("detector.sensitivityValue", { value: formatInteger(Number(event.target.value)) }));
  });
  on("minArea", "input", (event) => {
    engine.setMinArea(Number(event.target.value));
    setText("minAreaValue", t("detector.minSizeValue", { value: formatInteger(Number(event.target.value)) }));
  });
  on("gate", "input", (event) => {
    engine.setTrackerOption("gateDeg", Number(event.target.value));
    setText("gateValue", t("detector.gateValue", { value: formatDecimal(Number(event.target.value), 1) }));
  });
  on("maxAge", "input", (event) => {
    engine.setTrackerOption("maxAge", Number(event.target.value) / 1000);
    setText("maxAgeValue", t("detector.maxAgeValue", { value: formatInteger(Number(event.target.value)) }));
  });
  on("minHits", "input", (event) => {
    engine.setTrackerOption("minHits", Number(event.target.value));
    setText("minHitsValue", t("detector.minHitsValue", { value: formatInteger(Number(event.target.value)) }));
  });
  on("appearance", "input", (event) => {
    const value = Number(event.target.value);
    engine.setTrackerOption("appearance", value);
    setText("appearanceValue", t("detector.appearanceValue", { value: formatDecimal(value, 2) }));
  });
  on("resetTrackerBtn", "click", resetTracker);

  for (const prefix of ["pan", "tilt"]) {
    for (const gain of ["Kp", "Ki", "Kd"]) {
      on(`${prefix}${gain}`, "input", () => applyGain(prefix));
    }
  }
  on("feedforward", "input", (event) => {
    const value = Number(event.target.value);
    engine.setGains({ feedforward: value / 100 });
    setText("feedforwardValue", formatPercent(value, 0));
  });
  on("deadband", "input", (event) => {
    const value = Number(event.target.value);
    engine.setGains({ deadband: value });
    setText("deadbandValue", formatDeg(value, 3));
  });
  on("latency", "input", (event) => {
    const value = Number(event.target.value);
    engine.setLatency(value);
    setText("latencyValue", formatMs(value, 0));
  });
  on("maxSpeed", "input", (event) => {
    const value = Number(event.target.value);
    engine.setMaxSpeed(value);
    setText("maxSpeedValue", formatSpeed(value, 0));
  });
  for (const button of document.querySelectorAll("[data-preset]")) {
    button.addEventListener("click", () => applyPreset(button.dataset.preset));
  }
  on("autoTuneBtn", "click", autoTune);
  on("stepTestBtn", "click", injectStepTest);
  on("resetControlBtn", "click", resetController);

  on("viewport", "click", selectViewportTarget);

  on("clearEventsBtn", "click", clearEvents);
  on("eventFilters", "click", (event) => {
    const button = event.target.closest("[data-filter]");
    if (button) setEventFilter(button.dataset.filter);
  });

  on("helpBtn", "click", openHelp);
  on("testsBtn", "click", openTests);
  on("testRunBtn", "click", runTests);
  for (const close of document.querySelectorAll("[data-close-dialog]")) {
    close.addEventListener("click", () => closeDialog($(close.dataset.closeDialog)));
  }
  for (const dialog of [$("helpDialog"), $("testsDialog")]) {
    dialog?.addEventListener("click", (event) => {
      if (event.target === dialog) closeDialog(dialog);
    });
  }
  for (const tab of document.querySelectorAll("[data-help-tab]")) {
    tab.addEventListener("click", () => showHelpTab(tab.dataset.helpTab));
  }
  const helpTabs = [...document.querySelectorAll("[data-help-tab]")];
  for (const [index, tab] of helpTabs.entries()) {
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      let next = index;
      if (event.key === "ArrowLeft") next = (index - 1 + helpTabs.length) % helpTabs.length;
      if (event.key === "ArrowRight") next = (index + 1) % helpTabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = helpTabs.length - 1;
      showHelpTab(helpTabs[next].dataset.helpTab, true);
    });
  }

  for (const button of document.querySelectorAll("[data-locale-button]")) {
    button.addEventListener("click", () => setLocale(button.dataset.localeButton));
  }

  document.addEventListener("keydown", onKeyDown);
  window.addEventListener("error", (event) => {
    console.error(event.error || event.message);
    if (engine) engine.emit("events.error", {}, "system", "danger");
  });
  window.addEventListener("unhandledrejection", (event) => {
    console.error(event.reason);
    if (engine) engine.emit("events.error", {}, "system", "danger");
  });
  window.addEventListener("beforeunload", () => {
    if (mediaRecorder && mediaRecorder.state !== "inactive") mediaRecorder.stop();
    try { engine?.liveFeed?.stop(); } catch { /* camera already stopped */ }
  });
}

/* ------------------------------------------------------------------ */
/* Locale switching                                                    */
/* ------------------------------------------------------------------ */

function onLocaleChanged(locale, changed) {
  applyTranslations(document);
  renderScenarioCards();
  renderPolicyOptions();
  renderShortcuts();
  if (lastTestResults) renderTestList(lastTestResults);
  else if (!testsRunning) renderTestList();
  renderEvents();
  updateEngineLabels();
  updateChartLabels();
  updateFocusUI();
  updateTransportUI(engine?.getSnapshot());
  setText(splashStatusText, splashDismissed ? t("app.ready") : t("app.loading"));
  if (splashDismissed) {
    setText("playLabel", t(engine?.running ? "transport.pause" : "transport.play"));
  }
  if (changed && localeReady) {
    pushEvent({ key: "events.language", params: { locale }, category: "system", level: "info", time: engine?.time || 0 });
    addToast(t("toast.language", { language: localeLabel(locale) }), "info");
  }
  refreshUI(true);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function boot() {
  if (splashVersion) splashVersion.textContent = `v${APP.version}`;
  splashEnter.disabled = true;
  // ?source=camera starts the webcam right after the (gesture) Enter click.
  pendingLiveCamera = new URLSearchParams(window.location.search).get("source") === "camera";
  setLocale(getLocale(), { silent: true });
  applyTranslations(document);

  createEngine();
  renderScenarioCards();
  renderPolicyOptions();
  renderShortcuts();
  renderTestList();

  errorChart = new TrendChart($("errorChart"), { kind: "error", window: 20 });
  panTiltChart = new TrendChart($("panTiltChart"), { kind: "panTilt", window: 20 });
  updateChartLabels();

  wireControls();

  pushEvent({
    key: "events.boot",
    params: {},
    category: "system",
    level: "info",
    time: 0
  });

  engine.start();
  refreshUI(true);

  refreshTimer = window.setInterval(() => refreshUI(), UI_INTERVAL);
  splashFallback = window.setTimeout(enableSplash, 5000);

  onLocaleChange(onLocaleChanged);
  localeReady = true;

  window.addEventListener("pagehide", () => {
    window.clearInterval(refreshTimer);
    window.clearTimeout(splashFallback);
  });
}

try {
  boot();
} catch (error) {
  console.error(error);
  const status = document.querySelector(".splash__status span:last-child");
  if (status) status.textContent = error instanceof Error ? error.message : String(error);
}
