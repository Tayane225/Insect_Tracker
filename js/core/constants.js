/*
 * constants.js — every tunable default in one place.
 *
 * Scenarios, species, camera limits, PID/detector/tracker defaults and UI
 * metadata live here so the engine, renderer and interface share one
 * source of truth (and tests can pin the values down).
 */

// Application identity and persisted-preferences key.
export const APP = {
  name: "ATLAS",
  version: "1.0.0",
  build: "2026.10",
  defaultLocale: "en",
  storageKey: "atlas.insect-tracker.v1"
};

// Angular world extent and the equirectangular backdrop resolution.
export const WORLD = {
  azMin: -140,
  azMax: 140,
  elMin: -70,
  elMax: 70,
  mapWidth: 4096,
  mapHeight: 2048
};

// Virtual pan-tilt mount: travel, speed, latency and jitter defaults.
export const CAMERA = {
  defaultPan: 0,
  defaultTilt: 0,
  defaultFov: 58,
  panMin: -100,
  panMax: 100,
  tiltMin: -38,
  tiltMax: 38,
  maxSpeed: 95,
  acceleration: 320,
  latencyMs: 65,
  timeConstant: 0.035,
  jitterDeg: 0.006
};

// Horizontal field-of-view presets offered in the Sensor panel.
export const FOV_PRESETS = [
  { id: "wide", fov: 70, labelKey: "optics.wide" },
  { id: "standard", fov: 58, labelKey: "optics.standard" },
  { id: "tele", fov: 42, labelKey: "optics.tele" }
];

// Sensor resolutions offered in the Sensor panel (detector stays at 480×270).
export const SENSOR_PRESETS = [
  { id: "640x360", width: 640, height: 360, label: "640 × 360" },
  { id: "960x540", width: 960, height: 540, label: "960 × 540" },
  { id: "1280x720", width: 1280, height: 720, label: "1280 × 720" }
];

export const FPS_OPTIONS = [24, 30, 60];

// Species flight/appearance parameters (size, speed, agility, wingbeat, colours).
export const INSECT_SPECIES = {
  bee: {
    id: "bee",
    nameKey: "species.bee",
    sizeDeg: 0.58,
    speed: 46,
    agility: 7.5,
    turnBias: 0.55,
    wingHz: 11,
    color: "#f2b544",
    accent: "#2a1c0d",
    wing: "#f8e9bf",
    shimmer: 0.25,
    trail: "#f2b544"
  },
  moth: {
    id: "moth",
    nameKey: "species.moth",
    sizeDeg: 1.02,
    speed: 24,
    agility: 3.4,
    turnBias: 0.2,
    wingHz: 7,
    color: "#d8c7a3",
    accent: "#5b4a35",
    wing: "#e8dcc4",
    shimmer: 0.15,
    trail: "#d8c7a3"
  },
  fly: {
    id: "fly",
    nameKey: "species.fly",
    sizeDeg: 0.44,
    speed: 64,
    agility: 13,
    turnBias: 0.9,
    wingHz: 18,
    color: "#7c8d90",
    accent: "#131a1c",
    wing: "#dce6e6",
    shimmer: 0.4,
    trail: "#7c8d90"
  },
  butterfly: {
    id: "butterfly",
    nameKey: "species.butterfly",
    sizeDeg: 1.38,
    speed: 20,
    agility: 4.2,
    turnBias: 0.15,
    wingHz: 4.5,
    color: "#e68a3c",
    accent: "#27160c",
    wing: "#efc176",
    shimmer: 0.2,
    trail: "#e68a3c"
  },
  syrphid: {
    id: "syrphid",
    nameKey: "species.syrphid",
    sizeDeg: 0.52,
    speed: 36,
    agility: 8.5,
    turnBias: 0.7,
    wingHz: 13,
    color: "#e4d34e",
    accent: "#28220d",
    wing: "#f6edb4",
    shimmer: 0.3,
    trail: "#e4d34e"
  }
};

export const SPECIES_ORDER = ["bee", "moth", "fly", "butterfly", "syrphid"];

// The six field scenarios: light, wind, occlusion, population and species mix.
export const SCENARIOS = [
  {
    id: "meadow",
    nameKey: "scenario.meadow.name",
    descKey: "scenario.meadow.desc",
    tagKey: "scenario.meadow.tag",
    theme: "meadow",
    seed: 1847,
    light: 0.88,
    wind: 0.34,
    occlusion: 0.18,
    insects: 3,
    fovId: "standard",
    ir: false,
    species: { bee: 0.35, moth: 0.2, fly: 0.2, butterfly: 0.15, syrphid: 0.1 },
    accent: "#c8dc6a"
  },
  {
    id: "dusk",
    nameKey: "scenario.dusk.name",
    descKey: "scenario.dusk.desc",
    tagKey: "scenario.dusk.tag",
    theme: "dusk",
    seed: 3261,
    light: 0.32,
    wind: 0.22,
    occlusion: 0.24,
    insects: 3,
    fovId: "standard",
    ir: false,
    species: { moth: 0.45, bee: 0.15, fly: 0.15, butterfly: 0.15, syrphid: 0.1 },
    accent: "#e9a06a"
  },
  {
    id: "night",
    nameKey: "scenario.night.name",
    descKey: "scenario.night.desc",
    tagKey: "scenario.night.tag",
    theme: "night",
    seed: 9013,
    light: 0.09,
    wind: 0.1,
    occlusion: 0.16,
    insects: 2,
    fovId: "standard",
    ir: true,
    species: { moth: 0.6, butterfly: 0.15, fly: 0.15, bee: 0.1 },
    accent: "#8fb7c8"
  },
  {
    id: "greenhouse",
    nameKey: "scenario.greenhouse.name",
    descKey: "scenario.greenhouse.desc",
    tagKey: "scenario.greenhouse.tag",
    theme: "greenhouse",
    seed: 4772,
    light: 0.72,
    wind: 0.06,
    occlusion: 0.1,
    insects: 4,
    fovId: "standard",
    ir: false,
    species: { syrphid: 0.35, bee: 0.25, fly: 0.25, moth: 0.15 },
    accent: "#b9d9a6"
  },
  {
    id: "hedge",
    nameKey: "scenario.hedge.name",
    descKey: "scenario.hedge.desc",
    tagKey: "scenario.hedge.tag",
    theme: "hedge",
    seed: 7129,
    light: 0.52,
    wind: 0.58,
    occlusion: 0.46,
    insects: 5,
    fovId: "standard",
    ir: false,
    species: { fly: 0.3, bee: 0.2, moth: 0.25, syrphid: 0.15, butterfly: 0.1 },
    accent: "#a8c47c"
  },
  {
    id: "lab",
    nameKey: "scenario.lab.name",
    descKey: "scenario.lab.desc",
    tagKey: "scenario.lab.tag",
    theme: "lab",
    seed: 2503,
    light: 0.96,
    wind: 0,
    occlusion: 0,
    insects: 2,
    fovId: "standard",
    ir: false,
    species: { bee: 0.5, moth: 0.3, fly: 0.2 },
    accent: "#cfd1c4"
  }
];

// Detector methods exposed in the Detector panel (Hybrid is the reported default).
export const DETECTORS = [
  {
    id: "hybrid",
    nameKey: "detector.hybrid.name",
    descKey: "detector.hybrid.desc",
    badgeKey: "detector.hybrid.badge"
  },
  {
    id: "motion",
    nameKey: "detector.motion.name",
    descKey: "detector.motion.desc",
    badgeKey: "detector.motion.badge"
  },
  {
    id: "oracle",
    nameKey: "detector.oracle.name",
    descKey: "detector.oracle.desc",
    badgeKey: "detector.oracle.badge"
  }
];

// Automatic target-acquisition policies (manual lock always wins).
export const TARGET_POLICIES = [
  { id: "confidence", nameKey: "policy.confidence" },
  { id: "centre", nameKey: "policy.centre" },
  { id: "largest", nameKey: "policy.largest" },
  { id: "oldest", nameKey: "policy.oldest" },
  { id: "manual", nameKey: "policy.manual" }
];

// PID tuning presets (Smooth / Balanced / Sport) and the running defaults.
export const PID_PRESETS = {
  gentle: {
    pan: { kp: 3.1, ki: 0.16, kd: 0.12 },
    tilt: { kp: 3.6, ki: 0.18, kd: 0.14 }
  },
  balanced: {
    pan: { kp: 5.1, ki: 0.42, kd: 0.24 },
    tilt: { kp: 5.8, ki: 0.46, kd: 0.26 }
  },
  aggressive: {
    pan: { kp: 8.2, ki: 0.85, kd: 0.38 },
    tilt: { kp: 9.0, ki: 0.9, kd: 0.4 }
  }
};

export const DEFAULT_PID = {
  pan: { kp: 5.1, ki: 0.42, kd: 0.24 },
  tilt: { kp: 5.8, ki: 0.46, kd: 0.26 },
  deadband: 0.035,
  integralLimit: 28,
  derivativeFilter: 0.82,
  feedforward: 0.92,
  ffStaleLimit: 0.9
};

// Detector defaults: sensitivity, blob gates, calibration and working size.
export const DETECTOR_DEFAULTS = {
  sensitivity: 0.56,
  minArea: 4,
  maxArea: 540,
  maxBlobPx: 46,
  gateMs: 0,
  matchIoU: 0.5,
  bgAlpha: 0.022,
  detectorWidth: 480,
  calibrationSeconds: 1.15,
  calibrationFrames: 15,
  border: 3
};

// Live webcam mode: the full frame spans a fixed angular world and a digital
// pan-tilt crop (sized by the selected field of view) moves inside it, reusing
// exactly the same detector → tracker → controller loop as the simulation.
// The larger blob limits accept hands, toys or a person close to the webcam,
// which the simulation profile (tiny insects) would reject.
export const LIVE_CAMERA = {
  worldWidthDeg: 120,
  worldHeightDeg: 67.5,
  mirror: true,
  maxBlobPx: 240,
  maxArea: 16000
};

// Tracker defaults: association gate, coast time, confirmation and noise model.
export const TRACKER_DEFAULTS = {
  gateDeg: 7.5,
  maxAge: 0.95,
  minHits: 3,
  processNoise: 60,
  measurementNoise: 0.06,
  maxTracks: 24,
  colorWeight: 0.18,
  sizeWeight: 0.22
};

// Telemetry window and the centre-lock tolerance (5% of frame width).
export const METRIC_WINDOW_SECONDS = 20;
export const LOCK_TOLERANCE_RATIO = 0.05;

// Human-readable light bands used by the Illumination slider label.
export const LIGHT_LEVELS = [
  { max: 0.06, key: "light.night" },
  { max: 0.22, key: "light.veryLow" },
  { max: 0.45, key: "light.low" },
  { max: 0.7, key: "light.dusk" },
  { max: 1.01, key: "light.day" }
];

// Severity levels for the event log and toasts.
export const EVENT_LEVELS = ["info", "success", "warning", "danger"];

// Keyboard shortcuts shown in the operator guide (handled in main.js).
export const KEYBOARD_SHORTCUTS = [
  ["Space", "shortcut.playPause"],
  ["R", "shortcut.reset"],
  ["T", "shortcut.nextTarget"],
  ["G", "shortcut.groundTruth"],
  ["D", "shortcut.detections"],
  ["O", "shortcut.overlays"],
  ["F", "shortcut.focus"],
  ["S", "shortcut.snapshot"],
  ["L", "shortcut.language"],
  ["1–6", "shortcut.scenario"],
  ["?", "shortcut.help"]
];
