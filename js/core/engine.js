/*
 * engine.js — simulation/live engine: the frame loop and system wiring.
 *
 * Every rendered frame runs exactly one fresh capture through
 * detect → track → control → measure, so detection never reads a stale
 * image. Two image sources feed the same loop: the simulated world
 * (default) and the live webcam, where a digital pan-tilt crop replaces
 * the rendered sensor (see liveCamera.js).
 */
import {
  APP,
  CAMERA,
  DETECTOR_DEFAULTS,
  DEFAULT_PID,
  FOV_PRESETS,
  LIVE_CAMERA,
  PID_PRESETS,
  SCENARIOS,
  TRACKER_DEFAULTS
} from "./constants.js";
import { LiveCameraFeed } from "./liveCamera.js";
import { angleDelta, clamp, bboxFromAngles } from "./utils.js";
import { inView } from "./geometry.js";
import { Scene } from "./scene.js";
import { PanTiltCamera } from "./camera.js";
import { InsectDetector } from "./detector.js";
import { SortTracker, resetTrackIdCounter } from "./tracker.js";
import { CameraController } from "./controller.js";
import { MetricsEngine } from "./metrics.js";
import { suggestGains } from "./pid.js";
import { SimRenderer, DISPLAY_W, DISPLAY_H } from "../render/renderer.js";

const LOW_LIGHT = 0.3;
const STATUS_INTERVAL = 4;

/** Deep-copy the per-axis PID gains so presets cannot mutate shared state. */
function copyGains(gains) {
  return {
    pan: { kp: gains.pan.kp, ki: gains.pan.ki, kd: gains.pan.kd },
    tilt: { kp: gains.tilt.kp, ki: gains.tilt.ki, kd: gains.tilt.kd }
  };
}

/** Closest ground-truth subject to a track, within a size-scaled gate. */
function nearestGt(list, track) {
  let best = null;
  let bestDist = Infinity;
  for (const gt of list) {
    const d = Math.hypot(angleDelta(gt.az, track.az), gt.el - track.el);
    const gate = Math.max(1.1, (gt.sizeDeg + (track.sizeDeg ?? 0.5)) * 2.4);
    if (d <= gate && d < bestDist) {
      bestDist = d;
      best = gt;
    }
  }
  return best;
}

export class SimulationEngine {
  constructor({ sensorCanvas, displayCanvas, initialScenario = "meadow", onEvent = null, onFrame = null, liveVideo = null } = {}) {
    this.sensorCanvas = sensorCanvas;
    this.displayCanvas = displayCanvas;
    this.onEvent = onEvent;
    this.onFrame = onFrame;
    this.started = false;
    this.recording = false;
    // Live webcam source (optional). Created lazily by the UI via setSource();
    // the simulation remains the default and needs no camera permission.
    this.liveFeed = new LiveCameraFeed(liveVideo);
    this._sourceSwitching = false;

    const scenario = SCENARIOS.find((s) => s.id === initialScenario) || SCENARIOS[0];
    const preset = FOV_PRESETS.find((p) => p.id === scenario.fovId);
    this.scenario = scenario;
    this.theme = scenario.theme;
    this.settings = {
      source: "simulation",
      scenarioId: scenario.id,
      light: scenario.light,
      wind: scenario.wind,
      occlusion: scenario.occlusion,
      insectCount: scenario.insects,
      seed: scenario.seed,
      seedOffset: 0,
      fov: preset ? preset.fov : 58,
      sensorWidth: 1280,
      sensorHeight: 720,
      fps: 30,
      detectorMode: "hybrid",
      ir: scenario.ir,
      motionBlur: true,
      speed: 1,
      policy: "confidence",
      presetName: "balanced",
      gains: copyGains(DEFAULT_PID),
      feedforward: DEFAULT_PID.feedforward,
      deadband: DEFAULT_PID.deadband,
      latencyMs: CAMERA.latencyMs,
      maxSpeed: CAMERA.maxSpeed,
      tracker: { ...TRACKER_DEFAULTS },
      detector: {
        sensitivity: DETECTOR_DEFAULTS.sensitivity,
        minArea: DETECTOR_DEFAULTS.minArea
      },
      overlays: true,
      showGroundTruth: false,
      showDetections: true
    };

    this.camera = new PanTiltCamera({ fov: this.settings.fov });
    this.renderer = new SimRenderer({ sensorCanvas, displayCanvas });
    this.renderer.setSensorSize(this.settings.sensorWidth, this.settings.sensorHeight);
    this.detector = new InsectDetector({
      detectorWidth: DETECTOR_DEFAULTS.detectorWidth,
      calibrationFrames: DETECTOR_DEFAULTS.calibrationFrames,
      sensitivity: this.settings.detector.sensitivity,
      minArea: this.settings.detector.minArea
    });
    this.renderer.setDetectorTarget(
      this.detector.canvas,
      this.detector.ctx,
      this.detector.bgCanvas,
      this.detector.bgCtx
    );
    this.tracker = new SortTracker(this.settings.tracker);
    this.controller = new CameraController({
      camera: this.camera,
      tracker: this.tracker,
      policy: this.settings.policy
    });
    this.controller.setGains({ ...this.settings.gains, feedforward: this.settings.feedforward, deadband: this.settings.deadband });
    this.controller.setActuatorLimits(this.settings.maxSpeed);
    this.metrics = new MetricsEngine({ matchIoU: DETECTOR_DEFAULTS.matchIoU });
    this.scene = new Scene({
      scenario,
      seed: this.settings.seed,
      wind: this.settings.wind,
      occlusion: this.settings.occlusion,
      insectCount: this.settings.insectCount
    });
    this.renderer.ensureWorld(scenario.theme, this.settings.seed);

    this.time = 0;
    this.running = false;
    this.singleStep = false;
    this.accumulator = 0;
    this.lastFrameTs = 0;
    this.displayFps = 60;
    this.detectionFps = 0;
    this.detections = [];
    this.trackSnapshots = [];
    this.targetGt = null;
    this.lastRender = null;
    this.backgroundCache = null;
    this.calibrating = false;
    this.calibrationProgress = 0;
    this.calibrationReason = null;
    this.calibrationFramesReady = false;
    this.lowLightActive = false;
    this.lastSatEvent = -99;
    this.lastSearchEvent = -99;
    this.lastTargetId = null;
    this.lastState = null;
    this.stepTest = { pending: false, startedAt: 0, settle: null, overshoot: null };
    this.labels = {};
    this.lastErrorPx = { x: 0, y: 0 };
    this._loop = this._loop.bind(this);

    this.scene.reset();
    this.camera.reset(0, 0);
  }

  setLabels(labels) {
    this.labels = labels || {};
    this.renderer.setLabels(this.labels);
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.running = true;
    this.beginCalibration("boot");
    requestAnimationFrame(this._loop);
  }

  stop() {
    this.started = false;
    this.liveFeed?.stop();
    if (this.settings.source === "camera") this.settings.source = "simulation";
  }

  get isLiveCamera() {
    return this.settings.source === "camera" && !!this.liveFeed?.ready;
  }

  get source() {
    return this.settings.source;
  }

  /**
   * Switch the image source. "camera" asks the browser for the webcam
   * (user gesture required), then reuses the whole loop on live frames:
   * a digital pan-tilt crop feeds the same detector, tracker and controller.
   * On any failure the simulation keeps running and the error is rethrown
   * for the UI toast. Switching back releases the camera light.
   */
  async setSource(source) {
    const next = source === "camera" ? "camera" : "simulation";
    if (next === this.settings.source || this._sourceSwitching) return this.settings.source;
    if (next === "camera") {
      this._sourceSwitching = true;
      try {
        await this.liveFeed.start({
          width: this.settings.sensorWidth,
          height: this.settings.sensorHeight,
          frameRate: this.settings.fps
        });
      } catch (error) {
        this.emit("events.cameraError", { message: error?.name || "Error" }, "detection", "danger");
        throw error;
      } finally {
        this._sourceSwitching = false;
      }
      this.settings.source = "camera";
      this.settings.speed = 1;
      if (this.settings.detectorMode === "oracle") this.settings.detectorMode = "hybrid";
      this.detector.configure({ maxArea: LIVE_CAMERA.maxArea, maxBlobPx: LIVE_CAMERA.maxBlobPx, bgAlpha: 0.02 });
      this._resetRun("liveCamera");
      this.emit("events.cameraOn", {}, "detection", "success");
      return this.settings.source;
    }
    this.liveFeed.stop();
    this.settings.source = "simulation";
    this.detector.configure({
      maxArea: DETECTOR_DEFAULTS.maxArea,
      maxBlobPx: DETECTOR_DEFAULTS.maxBlobPx,
      bgAlpha: DETECTOR_DEFAULTS.bgAlpha
    });
    this._resetRun("simulation");
    this.emit("events.cameraOff", {}, "system", "info");
    return this.settings.source;
  }

  _loop(ts) {
    if (!this.started) return;
    const now = ts / 1000;
    if (!this.lastFrameTs) this.lastFrameTs = now;
    const realDt = clamp(now - this.lastFrameTs, 0, 0.2);
    this.lastFrameTs = now;
    if (realDt > 0) {
      this.displayFps = this.displayFps * 0.92 + (1 / realDt) * 0.08;
    }

    if (this.singleStep && !this.running) {
      this.singleStep = false;
      const dt = 1 / this.settings.fps;
      this._advance(dt);
      this._capture();
      this._process(dt);
    } else if (this.running) {
      // One simulation step and one fresh sensor frame per rendered frame. Detection always
      // reads the frame it just captured, never a stale buffer.
      const dt = clamp(realDt * this.settings.speed, 1 / 240, 0.1);
      this._advance(dt);
      this._capture();
      this._process(dt);
    } else {
      // Paused: keep the sensor and overlays live without advancing the simulation.
      this._capture();
    }

    this._present();
    this.onFrame?.({
      displayFps: this.displayFps,
      detectionFps: this.detectionFps,
      time: this.time,
      calibrating: this.calibrating,
      running: this.running
    });
    requestAnimationFrame(this._loop);
  }

  /** Advance clock and actuator pose; the simulated world only when not live. */
  _advance(dt) {
    this.time += dt;
    this.camera.update(dt, this.time);
    // Live camera: the world is the real room. The simulated insects stay
    // frozen and hidden; only the virtual pan-tilt pose advances.
    if (!this.isLiveCamera && !this.calibrating) this.scene.update(dt, this.time);
  }

  /** Render one fresh sensor + detector frame pair for this instant. */
  _capture() {
    if (this.isLiveCamera) {
      const fov = this.camera.fov;
      const eff = this.renderer.renderLiveCamera({
        video: this.liveFeed.video,
        feed: this.liveFeed,
        camera: this.camera,
        fov
      });
      this.camera.pan = eff.pan;
      this.camera.tilt = eff.tilt;
      this.lastRender = {
        pose: { pan: this.camera.pan, tilt: this.camera.tilt },
        fov,
        gt: [],
        at: this.time,
        live: true
      };
      if (this.calibrating) this.calibrationFramesReady = true;
      return;
    }
    const sensorW = this.sensorCanvas.width;
    const sensorH = this.sensorCanvas.height;
    const fov = this.camera.fov;
    const gt = this.calibrating
      ? []
      : this.scene.getGroundTruth(this.camera, fov, sensorW, sensorH, { margin: 0.5 });
    const input = {
      scene: this.scene,
      camera: this.camera,
      time: this.time,
      occluderTime: this.calibrating ? this.scene.time : this.time,
      theme: this.theme,
      seed: this.settings.seed,
      fov,
      light: this.settings.light,
      ir: this.settings.ir,
      motionBlur: this.settings.motionBlur,
      hideInsects: this.calibrating,
      noiseScale: 0.5,
      lowLight: this.settings.light < LOW_LIGHT
    };
    this.renderer.renderSensor(input);
    this.renderer.renderDetector(input);
    this.lastRender = {
      pose: { pan: this.camera.pan, tilt: this.camera.tilt },
      fov,
      gt,
      at: this.time
    };
    if (this.calibrating) this.calibrationFramesReady = true;
  }

  /** Detect, track, control and measure on the frame just captured. */
  _process(dt) {
    if (this.calibrating) {
      this.controller.update({
        time: this.time,
        dt,
        sensorFps: this.settings.fps,
        fov: this.camera.fov,
        calibration: true,
        calibrationProgress: this.detector.progress
      });
      this.calibrationProgress = this.detector.addCalibrationFrame(
        this.renderer.detectorCanvas,
        this.camera,
        this.camera.fov,
        this.sensorCanvas.width,
        this.sensorCanvas.height
      );
      if (this.calibrationProgress >= 1) this._finishCalibration();
      this._updateLowLight();
      return;
    }

    const sensorW = this.sensorCanvas.width;
    const sensorH = this.sensorCanvas.height;
    let detections = [];
    const frame = this.lastRender;
    if (frame) {
      const live = this.isLiveCamera;
      // Oracle reads simulator positions, so it cannot exist in live mode.
      const mode = live && this.settings.detectorMode === "oracle" ? "hybrid" : this.settings.detectorMode;
      if (mode === "oracle") {
        detections = this.detector.oracleDetect(frame.gt);
      } else {
        detections = this.detector.detect(
          this.renderer.detectorCanvas,
          frame.pose,
          frame.fov,
          sensorW,
          sensorH,
          this.time,
          // Live: no exact plate exists — the adaptive background model learned
          // during calibration (median of live frames) is warped by the pose.
          live
            ? { mode, background: null, light: 0.8 }
            : { mode, background: this._backgroundPlate(frame), light: this.settings.light }
        ).detections;
      }
      this.detectionFps = this.detectionFps * 0.9 + (1 / Math.max(dt, 1e-4)) * 0.1;
    }
    this.detections = detections;

    const confirmed = this.tracker.update(detections, this.time);
    const control = this.controller.update({
      time: this.time,
      dt,
      policy: this.settings.policy,
      sensorFps: this.settings.fps,
      fov: this.camera.fov,
      calibration: false
    });

    const targetTrack = control.targetId !== null ? this.tracker.trackById(control.targetId) : null;
    const targetSnap = targetTrack ? targetTrack.snapshot(this.time) : null;
    const live = this.isLiveCamera;
    const gtCurrent = live ? [] : this.scene.getGroundTruth(this.camera, this.camera.fov, sensorW, sensorH, { margin: 1.5 });
    const gtEval = live ? [] : this.scene.getGroundTruth(this.camera, this.camera.fov, sensorW, sensorH, { margin: 0 });
    // Live centre-lock metrics measure the tracked object against the pose —
    // the track itself is the only reference a real camera can offer.
    const targetGt = live ? targetSnap : targetSnap ? nearestGt(gtCurrent, targetSnap) : null;
    this.targetGt = live ? null : targetGt;
    this.lastErrorPx = {
      x: (control.error.pan / this.camera.fov) * DISPLAY_W,
      y: (control.error.tilt / this.camera.fov) * DISPLAY_W
    };

    this.trackSnapshots = this.tracker.tracks.map((t) => t.snapshot(this.time));
    const tracksInView = confirmed.filter((t) =>
      inView(t.az, t.el, this.camera, this.camera.fov, sensorW, sensorH, 3)
    );

    this.metrics.record({
      time: this.time,
      dt,
      gt: gtEval,
      detectionGt: frame ? frame.gt : [],
      detections,
      tracks: tracksInView,
      camera: { pan: this.camera.pan, tilt: this.camera.tilt },
      fov: this.camera.fov,
      width: DISPLAY_W,
      height: DISPLAY_H,
      selectedTrack: targetSnap,
      targetGt,
      hasGroundTruth: !live,
      processingMs: this.detector.lastStats.ms,
      latencyMs: this.camera.latencyMs,
      state: control.state
    });

    this._trackEvents(control);
    this._updateLowLight();
    this._updateSaturation();
    this._updateStepTest();
  }

  /** Exact background plate for this pose (cached per frame/pose/light). */
  _backgroundPlate(frame) {
    const cache = this.backgroundCache;
    if (
      cache &&
      cache.at === frame.at &&
      cache.fov === frame.fov &&
      cache.pan === frame.pose.pan &&
      cache.tilt === frame.pose.tilt &&
      cache.light === this.settings.light &&
      cache.ir === this.settings.ir
    ) {
      return cache.canvas;
    }
    const canvas = this.renderer.renderDetectorBackground(
      frame.pose,
      frame.fov,
      this.theme,
      this.settings.seed,
      this.settings.light,
      this.settings.ir
    );
    this.backgroundCache = {
      at: frame.at,
      fov: frame.fov,
      pan: frame.pose.pan,
      tilt: frame.pose.tilt,
      light: this.settings.light,
      ir: this.settings.ir,
      canvas
    };
    return canvas;
  }

  /** Composite sensor, tracks and HUD onto the display canvas. */
  _present() {
    const sensorW = this.sensorCanvas.width;
    const sensorH = this.sensorCanvas.height;
    const frame = this.lastRender;
    const fov = frame ? frame.fov : this.camera.fov;
    const control = this.controller.snapshot(this.time);
    const targetId = this.calibrating ? null : control.targetId;
    const metrics = this.metrics.snapshot(this.time);

    this.renderer.renderDisplay({
      camera: this.camera,
      time: this.time,
      theme: this.theme,
      seed: this.settings.seed,
      fov,
      light: this.settings.light,
      ir: this.settings.ir,
      tracks: this.trackSnapshots,
      detections: this.detections,
      targetId,
      groundTruth: this.calibrating || !frame || this.isLiveCamera ? [] : frame.gt,
      showGroundTruth: this.settings.showGroundTruth && !this.calibrating && !this.isLiveCamera,
      showDetections: this.settings.showDetections && !this.calibrating,
      overlays: this.settings.overlays,
      paused: !this.running && !this.calibrating,
      calibration: this.calibrating,
      calibrationProgress: this.detector.progress,
      controlState: this.calibrating ? "calibrating" : control.state,
      metrics,
      fps: this.settings.fps,
      recording: this.recording,
      lowLight: !this.isLiveCamera && this.settings.light < LOW_LIGHT,
      liveCamera: this.isLiveCamera,
      sensorLabel: this.isLiveCamera
        ? `${this.liveFeed.state().width || sensorW} × ${this.liveFeed.state().height || sensorH}`
        : `${sensorW} × ${sensorH}`
    });
  }

  beginCalibration(reason = "manual") {
    if (!this.started) {
      // Calibration is started explicitly by start(); avoid double work.
    }
    this.calibrating = true;
    this.calibrationProgress = 0;
    this.calibrationReason = reason;
    this.calibrationFramesReady = false;
    this.calibrationStartedAt = this.time;
    this.detector.beginCalibration(this.time);
    this.tracker.reset();
    this.controller.reset(this.time);
    this.detections = [];
    this.trackSnapshots = [];
    this.targetGt = null;
    this.lastRender = null;
    this.backgroundCache = null;
    this.lastTargetId = null;
    this.lastState = "calibrating";
    this.accumulator = 0;
    this.running = true;
    this.emit("events.calibrating", {}, "system", "info");
  }

  _finishCalibration() {
    const pose = this.lastRender?.pose ?? { pan: this.camera.pan, tilt: this.camera.tilt };
    this.detector.finishCalibration(pose);
    this.calibrating = false;
    this.calibrationProgress = 1;
    this.calibrationFramesReady = false;
    this.lastRender = null;
    this.controller.reset(this.time);
    this.detections = [];
    this.emit("events.calibrated", {}, "system", "success");
  }

  /** Translate control-state changes into user-facing log events. */
  _trackEvents(control) {
    const state = control.state;
    if (control.targetId !== this.lastTargetId) {
      if (control.targetId !== null && this.lastTargetId === null) {
        this.emit("events.targetAcquired", { id: control.targetId }, "target", "success");
      } else if (control.targetId === null && this.lastTargetId !== null) {
        this.emit("events.targetLost", { id: this.lastTargetId }, "target", "warning");
      }
      this.lastTargetId = control.targetId;
    }
    if (state === "coasting" && this.lastState !== "coasting") {
      this.emit("events.coast", {}, "target", "warning");
    }
    if (state === "tracking" && this.lastState === "coasting") {
      this.emit("events.reacquired", { id: control.targetId }, "target", "success");
    }
    if (state === "searching" && this.lastState !== "searching" && this.time - this.lastSearchEvent > 1.5) {
      this.lastSearchEvent = this.time;
      this.emit("events.search", {}, "control", "info");
    }
    this.lastState = state;
  }

  _updateLowLight() {
    if (this.isLiveCamera) { this.lowLightActive = false; return; }
    const low = this.settings.light < LOW_LIGHT;
    if (low && !this.lowLightActive) {
      this.lowLightActive = true;
      this.emit("events.lowLight", {}, "detection", "warning");
    } else if (!low && this.lowLightActive) {
      this.lowLightActive = false;
    }
  }

  _updateSaturation() {
    if (!this.camera.saturatedPan && !this.camera.saturatedTilt) return;
    if (this.time - this.lastSatEvent < 8) return;
    this.lastSatEvent = this.time;
    const axisKey = this.camera.saturatedPan ? "pan" : "tilt";
    this.emit("events.saturated", { axisKey }, "control", "warning");
  }

  _updateStepTest() {
    if (!this.stepTest.pending) return;
    const acq = this.metrics.acquisition;
    if (acq && acq.settled) {
      this.stepTest.pending = false;
      this.stepTest.settle = this.metrics.lastSettleMs;
      this.stepTest.overshoot = this.metrics.lastOvershootPct;
      this.emit(
        "events.stepResult",
        {
          settle: Math.round(this.metrics.lastSettleMs ?? 0),
          overshoot: (this.metrics.lastOvershootPct ?? 0).toFixed(1)
        },
        "control",
        "success"
      );
    } else if (this.time - this.stepTest.startedAt > 7) {
      this.stepTest.pending = false;
    }
  }

  emit(key, params = {}, category = "system", level = "info") {
    this.onEvent?.({ key, params, category, level, time: this.time });
  }

  getLux() {
    return Math.round(this.settings.light ** 2.4 * 20000);
  }

  get fov() {
    return this.camera.fov;
  }

  setRunning(value) {
    this.running = Boolean(value);
    if (!this.running) this.camera.hold(this.time);
    else this.accumulator = 0;
    return this.running;
  }

  toggleRunning() {
    return this.setRunning(!this.running);
  }

  stepOnce() {
    this.running = false;
    this.singleStep = true;
  }

  setSpeed(value) {
    // Live video runs in real time; time-scaling would desync the tracker.
    this.settings.speed = this.isLiveCamera ? 1 : clamp(Number(value) || 1, 0.25, 3);
  }

  setLighting(value, { recalibrate = false } = {}) {
    if (this.isLiveCamera) return;
    this.settings.light = clamp(Number(value) || 0, 0.02, 1);
    if (recalibrate) this.beginCalibration("light");
  }

  setInsectCount(value) {
    if (this.isLiveCamera) return;
    const count = clamp(Math.round(Number(value) || 1), 1, 8);
    this.settings.insectCount = count;
    this.scene.setInsectCount(count);
  }

  setOcclusion(value, { recalibrate = false } = {}) {
    if (this.isLiveCamera) return;
    this.settings.occlusion = clamp(Number(value) || 0, 0, 1);
    this.scene.setOcclusion(this.settings.occlusion);
    if (recalibrate) this.beginCalibration("occlusion");
  }

  setWind(value, { recalibrate = false } = {}) {
    if (this.isLiveCamera) return;
    this.settings.wind = clamp(Number(value) || 0, 0, 1);
    this.scene.setWind(this.settings.wind);
    if (recalibrate) this.beginCalibration("wind");
  }

  setIR(value) {
    if (this.isLiveCamera) return;
    this.settings.ir = Boolean(value);
    this.beginCalibration("ir");
  }

  setMotionBlur(value) {
    if (this.isLiveCamera) return;
    this.settings.motionBlur = Boolean(value);
  }

  setResolution(width, height) {
    const w = clamp(Math.round(width), 320, 1920);
    const h = clamp(Math.round(height), 180, 1080);
    this.settings.sensorWidth = w;
    this.settings.sensorHeight = h;
    this.renderer.setSensorSize(w, h);
    this.beginCalibration("resolution");
  }

  setSensorFps(value) {
    this.settings.fps = clamp(Math.round(Number(value) || 30), 10, 60);
    this.accumulator = 0;
  }

  setFov(value) {
    const fov = clamp(Number(value) || 58, 24, 90);
    this.settings.fov = fov;
    this.camera.setFov(fov);
    this.beginCalibration("fov");
  }

  setDetectorMode(mode) {
    let valid = ["hybrid", "motion", "oracle"].includes(mode) ? mode : "hybrid";
    if (this.isLiveCamera && valid === "oracle") valid = "hybrid";
    this.settings.detectorMode = valid;
    if (valid === "oracle") {
      this.emit("events.oracle", {}, "detection", "warning");
    }
  }

  setSensitivity(value) {
    const v = clamp(Number(value) / 100, 0, 1);
    this.settings.detector.sensitivity = v;
    this.detector.configure({ sensitivity: v });
  }

  setMinArea(value) {
    const v = clamp(Math.round(Number(value)), 2, 60);
    this.settings.detector.minArea = v;
    this.detector.configure({ minArea: v });
  }

  setTrackerOption(key, value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return;
    if (key === "appearance") {
      this.settings.tracker.colorWeight = clamp(numeric, 0, 0.8);
      this.tracker.configure({ colorWeight: this.settings.tracker.colorWeight });
      return;
    }
    const limits = {
      gateDeg: [2, 16],
      maxAge: [0.2, 2.5],
      minHits: [1, 8],
      sizeWeight: [0, 0.8]
    };
    if (!limits[key]) return;
    const [lo, hi] = limits[key];
    const next = clamp(numeric, lo, hi);
    this.settings.tracker[key] = key === "minHits" ? Math.round(next) : next;
    this.tracker.configure({ [key]: this.settings.tracker[key] });
  }

  setPolicy(policy) {
    const valid = ["confidence", "centre", "largest", "oldest", "manual"];
    this.settings.policy = valid.includes(policy) ? policy : "confidence";
    this.controller.setPolicy(this.settings.policy);
    if (this.settings.policy !== "manual") this.controller.clearManualTarget();
  }

  setGains(gains = {}) {
    if (gains.pan) {
      this.controller.pidPan.configure(gains.pan);
      for (const k of ["kp", "ki", "kd"]) {
        if (gains.pan[k] !== undefined) this.settings.gains.pan[k] = gains.pan[k];
      }
    }
    if (gains.tilt) {
      this.controller.pidTilt.configure(gains.tilt);
      for (const k of ["kp", "ki", "kd"]) {
        if (gains.tilt[k] !== undefined) this.settings.gains.tilt[k] = gains.tilt[k];
      }
    }
    if (gains.feedforward !== undefined) {
      this.settings.feedforward = gains.feedforward;
      this.controller.setGains({ feedforward: gains.feedforward });
    }
    if (gains.deadband !== undefined) {
      this.settings.deadband = gains.deadband;
      this.controller.setGains({ deadband: gains.deadband });
    }
    this.settings.presetName = "custom";
  }

  setPreset(name) {
    const preset = PID_PRESETS[name];
    if (!preset) return;
    this.settings.gains = copyGains(preset);
    this.settings.presetName = name;
    this.controller.setGains({ pan: preset.pan, tilt: preset.tilt });
  }

  autoTune() {
    const gains = suggestGains({ maxSpeed: this.settings.maxSpeed, latencyMs: this.settings.latencyMs });
    this.controller.setGains({ pan: gains, tilt: { ...gains, kp: gains.kp * 1.06, ki: gains.ki, kd: gains.kd } });
    this.settings.gains = copyGains({ pan: gains, tilt: { ...gains, kp: gains.kp * 1.06 } });
    this.settings.presetName = "custom";
    this.emit(
      "events.autoTune",
      { latency: Math.round(this.settings.latencyMs) },
      "control",
      "success"
    );
    return this.settings.gains;
  }

  setLatency(ms) {
    const latency = clamp(Number(ms) || 0, 0, 200);
    this.settings.latencyMs = latency;
    this.camera.configure({ latencyMs: latency });
  }

  setMaxSpeed(speed) {
    const maxSpeed = clamp(Number(speed) || 95, 20, 200);
    this.settings.maxSpeed = maxSpeed;
    this.camera.configure({ maxSpeed });
    this.controller.setActuatorLimits(maxSpeed);
  }

  resetTracker() {
    this.tracker.reset();
    this.controller.reset(this.time);
    this.detections = [];
    this.trackSnapshots = [];
    this.targetGt = null;
    this.metrics.acquisition = null;
    this.emit("events.trackerReset", {}, "detection", "info");
  }

  resetController() {
    this.controller.reset(this.time);
    this.metrics.acquisition = null;
    this.emit("events.controllerReset", {}, "control", "info");
  }

  setManualTarget(id) {
    const track = this.tracker.trackById(id);
    if (!track || !track.confirmed) return false;
    this.controller.setManualTarget(id);
    return true;
  }

  nextTarget() {
    const id = this.tracker.nextTargetId(this.controller.targetId);
    if (id === null) return null;
    this.controller.setManualTarget(id);
    return id;
  }

  releaseTarget() {
    this.controller.clearManualTarget();
    this.controller.targetId = null;
    this.controller.pidPan.reset();
    this.controller.pidTilt.reset();
  }

  injectStepTest(degrees = 10) {
    this.camera.pan = clamp(this.camera.pan + degrees, this.camera.panMin, this.camera.panMax);
    this.camera.panVel = 0;
    this.camera.panAccel = 0;
    this.camera.queue = [];
    this.controller.pidPan.reset();
    this.controller.pidTilt.reset();
    this.controller.targetEverLocked = false;
    this.metrics.acquisition = null;
    this.stepTest = { pending: true, startedAt: this.time, settle: null, overshoot: null };
    this.emit("events.stepTest", { degrees }, "control", "info");
  }

  setRecording(value) {
    this.recording = Boolean(value);
  }

  setOverlays(value) {
    this.settings.overlays = Boolean(value);
  }

  setGroundTruth(value) {
    this.settings.showGroundTruth = this.isLiveCamera ? false : Boolean(value);
  }

  setDetections(value) {
    this.settings.showDetections = Boolean(value);
  }

  loadScenario(id) {
    if (this.isLiveCamera) return this.scenario;
    const scenario = SCENARIOS.find((s) => s.id === id);
    if (!scenario) return null;
    const preset = FOV_PRESETS.find((p) => p.id === scenario.fovId);
    this.scenario = scenario;
    this.theme = scenario.theme;
    this.settings.scenarioId = scenario.id;
    this.settings.light = scenario.light;
    this.settings.wind = scenario.wind;
    this.settings.occlusion = scenario.occlusion;
    this.settings.insectCount = scenario.insects;
    this.settings.ir = scenario.ir;
    this.settings.seed = scenario.seed;
    this.settings.seedOffset = 0;
    this.settings.fov = preset ? preset.fov : 58;
    this.camera.setFov(this.settings.fov);
    this.scene = new Scene({
      scenario,
      seed: this.settings.seed,
      wind: this.settings.wind,
      occlusion: this.settings.occlusion,
      insectCount: this.settings.insectCount
    });
    this.renderer.ensureWorld(scenario.theme, this.settings.seed);
    this._resetRun("scenario");
    return scenario;
  }

  resetScenario() {
    if (this.isLiveCamera) {
      // Transport reset in live mode relearns the background from the webcam.
      this._resetRun("liveCamera");
      return;
    }
    this._resetRun("reset");
    this.emit("events.scenarioRebuilt", { seed: this.settings.seed }, "system", "info");
  }

  _resetRun(reason) {
    this.time = 0;
    this.camera.reset(0, 0);
    this.scene.reset();
    this.tracker.reset();
    resetTrackIdCounter(1);
    this.controller.reset(0);
    this.metrics.reset(0);
    this.detections = [];
    this.trackSnapshots = [];
    this.targetGt = null;
    this.lastRender = null;
    this.lastTargetId = null;
    this.lastState = null;
    this.accumulator = 0;
    this.detectionFps = 0;
    this.beginCalibration(reason);
  }

  setSeed(seed) {
    if (this.isLiveCamera) return;
    const next = clamp(Math.round(Number(seed) || 1), 1, 999999);
    this.settings.seed = next;
    this.scene = new Scene({
      scenario: this.scenario,
      seed: next,
      wind: this.settings.wind,
      occlusion: this.settings.occlusion,
      insectCount: this.settings.insectCount
    });
    this.renderer.ensureWorld(this.theme, next);
    this._resetRun("seed");
    this.emit("events.scenarioRebuilt", { seed: next }, "system", "info");
  }

  regenerate() {
    this.setSeed((this.settings.seed % 999999) + 1);
  }

  /** Everything the UI renders, as one plain snapshot object. */
  getSnapshot() {
    const time = this.time;
    const control = this.controller.snapshot(time);
    const targetTrack = control.targetId !== null ? this.tracker.trackById(control.targetId) : null;
    const target = targetTrack ? targetTrack.snapshot(time) : null;
    const confirmed = this.tracker.tracks.filter((t) => t.confirmed);
    const metrics = this.metrics.snapshot(time);
    const tolPx = DISPLAY_W * 0.05;
    const locked =
      target !== null &&
      Math.abs(this.lastErrorPx.x) <= tolPx &&
      Math.abs(this.lastErrorPx.y) <= tolPx;
    const settings = this.settings;
    return {
      time,
      running: this.running,
      paused: !this.running,
      calibrating: this.calibrating,
      calibrationProgress: this.detector.progress,
      calibrationReason: this.calibrationReason,
      displayFps: this.displayFps,
      detectionFps: this.detectionFps,
      scenario: this.scenario,
      theme: this.theme,
      settings: {
        ...settings,
        gains: copyGains(settings.gains),
        tracker: { ...settings.tracker },
        detector: { ...settings.detector }
      },
      scene: {
        insects: this.scene.insects.length,
        occluders: this.scene.occluders.length,
        avgSpeed: this.scene.getAverageSpeed(),
        time: this.scene.time
      },
      camera: this.camera.state(time),
      control,
      target,
      targetGt: this.targetGt,
      targetSpecies: this.targetGt?.species ?? null,
      targetErrorPx: { ...this.lastErrorPx },
      locked,
      tracks: this.trackSnapshots,
      confirmedTracks: confirmed.length,
      totalTracks: this.tracker.tracks.length,
      detections: this.detections.length,
      detectionList: this.detections,
      detectorStats: { ...this.detector.lastStats },
      metrics,
      source: settings.source,
      liveCamera: this.liveFeed.state(),
      lux: this.getLux(),
      lowLight: !this.isLiveCamera && settings.light < LOW_LIGHT,
      recording: this.recording,
      stepTest: { ...this.stepTest },
      displayWidth: DISPLAY_W,
      displayHeight: DISPLAY_H,
      build: APP.build,
      version: APP.version
    };
  }
}
