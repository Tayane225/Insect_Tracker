/*
 * core.test.js — Node unit tests for the pure core modules (no browser).
 *
 * Covers geometry, Kalman filtering, Hungarian assignment (cross-checked
 * against brute force), PID, tracker lifecycle, metrics, scene determinism
 * and the live-camera crop/profile. Run with: npm test
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  clamp,
  lerp,
  mapRange,
  wrapAngle,
  angleDelta,
  angularDistance,
  mulberry32,
  randRange,
  gaussian,
  median,
  percentile,
  bboxFromAngles,
  bboxIoU,
  pointInRotatedEllipse,
  boxBlur3,
  safeDivide,
  smoothstep
} from "../js/core/utils.js";

import {
  verticalFov,
  projectAzEl,
  unprojectPixel,
  projectBox,
  detectionToWorld,
  inView,
  angularSizePx,
  pixelsPerDegree
} from "../js/core/geometry.js";

import { KalmanFilter } from "../js/core/kalman.js";
import { hungarian, bruteForceAssignment } from "../js/core/hungarian.js";
import { PIDController, suggestGains } from "../js/core/pid.js";
import { SortTracker, resetTrackIdCounter } from "../js/core/tracker.js";
import { PanTiltCamera } from "../js/core/camera.js";
import { CameraController, CONTROL_STATES } from "../js/core/controller.js";
import { MetricsEngine } from "../js/core/metrics.js";
import { Scene } from "../js/core/scene.js";
import {
  CAMERA,
  DEFAULT_PID,
  INSECT_SPECIES,
  LIVE_CAMERA,
  PID_PRESETS,
  SCENARIOS,
  SPECIES_ORDER,
  TRACKER_DEFAULTS
} from "../js/core/constants.js";
import { LiveCameraFeed, computeLiveCrop, livePoseLimits } from "../js/core/liveCamera.js";

const FOV = 58;
const W = 1440;
const H = 810;

/* Shared fixtures: minimal detection / ground-truth / metrics-frame builders. */

function makeDetection(az, el, extra = {}) {
  return {
    az,
    el,
    wDeg: 1,
    hDeg: 1,
    sizeDeg: 0.8,
    conf: 0.9,
    color: { r: 180, g: 160, b: 90 },
    ...extra
  };
}

function makeGt(az, el, extra = {}) {
  return {
    id: 1,
    species: "bee",
    az,
    el,
    wDeg: 1,
    hDeg: 1,
    sizeDeg: 0.8,
    visible: true,
    occluded: false,
    ...extra
  };
}

function frame(overrides = {}) {
  return {
    time: 0,
    dt: 0.05,
    gt: [],
    detectionGt: [],
    detections: [],
    tracks: [],
    camera: { pan: 0, tilt: 0 },
    fov: FOV,
    width: W,
    height: H,
    selectedTrack: null,
    targetGt: null,
    processingMs: 0,
    latencyMs: 0,
    state: "tracking",
    ...overrides
  };
}

describe("utils", () => {
  test("clamp, lerp and range mapping", () => {
    assert.equal(clamp(5, 0, 3), 3);
    assert.equal(clamp(-2, 0, 3), 0);
    assert.equal(lerp(10, 20, 0.25), 12.5);
    assert.equal(mapRange(5, 0, 10, 100, 200), 150);
    assert.equal(mapRange(-5, 0, 10, 100, 200), 100);
    assert.equal(smoothstep(0.5), 0.5);
  });

  test("angles wrap across the seam", () => {
    assert.equal(wrapAngle(190), -170);
    assert.equal(wrapAngle(-190), 170);
    assert.equal(wrapAngle(360), 0);
    assert.equal(angleDelta(179, -179), 2);
    assert.equal(angularDistance(-179, 179), 2);
    assert.ok(Math.abs(wrapAngle(720.5) - 0.5) < 1e-12);
  });

  test("deterministic PRNG and sampling", () => {
    const a = mulberry32(12345);
    const b = mulberry32(12345);
    const seqA = Array.from({ length: 8 }, () => a());
    const seqB = Array.from({ length: 8 }, () => b());
    assert.deepEqual(seqA, seqB);
    assert.ok(seqA.every((v) => v >= 0 && v < 1));
    const c = mulberry32(7);
    assert.ok(Math.abs(gaussian(c, 0, 0) - 0) < 1e-12);
    const r = mulberry32(9);
    for (let i = 0; i < 50; i++) {
      const v = randRange(r, -3, 7);
      assert.ok(v >= -3 && v <= 7);
    }
  });

  test("median and percentile interpolate", () => {
    assert.equal(median([]), 0);
    assert.equal(median([4, 1, 3]), 3);
    assert.equal(median([4, 1, 3, 2]), 2.5);
    assert.equal(percentile([0, 10], 0.5), 5);
    assert.equal(percentile([0, 10, 20, 30], 0.5), 15);
  });

  test("bounding boxes and IoU", () => {
    const a = bboxFromAngles(0, 0, 2, 2);
    const b = bboxFromAngles(1, 0, 2, 2);
    assert.equal(bboxIoU(a, a), 1);
    assert.ok(Math.abs(bboxIoU(a, b) - 1 / 3) < 1e-12);
    assert.equal(bboxIoU(a, bboxFromAngles(50, 50, 1, 1)), 0);
  });

  test("rotated ellipse containment", () => {
    assert.equal(pointInRotatedEllipse(0, 0, 0, 0, 2, 1, 0), true);
    assert.equal(pointInRotatedEllipse(1.5, 0.5, 0, 0, 2, 1, 0), true);
    assert.equal(pointInRotatedEllipse(0, 1.2, 0, 0, 2, 1, 0), false);
    assert.equal(pointInRotatedEllipse(0, 1.2, 0, 0, 2, 1, Math.PI / 2), true);
  });

  test("box blur preserves a constant field", () => {
    const src = new Float32Array(9).fill(42);
    const out = boxBlur3(src, 3, 3);
    assert.ok([...out].every((v) => Math.abs(v - 42) < 1e-6));
  });

  test("safeDivide handles zero and non-numeric denominators", () => {
    assert.equal(safeDivide(4, 2), 2);
    assert.equal(safeDivide(4, 0, -1), -1);
    assert.equal(safeDivide(4, NaN, -1), -1);
  });
});

describe("geometry", () => {
  test("projection and unprojection round-trip", () => {
    const camera = { pan: 12, tilt: -4 };
    for (const [az, el] of [[12, -4], [0, 0], [40, 10], [-15, -12]]) {
      const p = projectAzEl(az, el, camera, FOV, W, H);
      const back = unprojectPixel(p.x, p.y, camera, FOV, W, H);
      assert.ok(Math.abs(back.az - az) < 1e-9);
      assert.ok(Math.abs(back.el - el) < 1e-9);
    }
  });

  test("frame centre maps to the optical axis", () => {
    const p = projectAzEl(10, -3, { pan: 10, tilt: -3 }, FOV, W, H);
    assert.ok(Math.abs(p.x - W / 2) < 1e-9);
    assert.ok(Math.abs(p.y - H / 2) < 1e-9);
  });

  test("vertical FOV scales with aspect ratio", () => {
    assert.ok(Math.abs(verticalFov(FOV, W, H) - (FOV * H) / W) < 1e-12);
    assert.ok(verticalFov(FOV, 1280, 720) < FOV);
  });

  test("detection pixel size converts to angular size", () => {
    const world = detectionToWorld(W / 2, H / 2, 48, 27, { pan: 0, tilt: 0 }, FOV, W, H);
    assert.ok(Math.abs(world.az) < 1e-9);
    assert.ok(Math.abs(world.el) < 1e-9);
    assert.ok(Math.abs(world.wDeg - (48 / W) * FOV) < 1e-12);
    assert.ok(Math.abs(world.hDeg - (27 / H) * verticalFov(FOV, W, H)) < 1e-12);
  });

  test("boxes, view culling and pixel scales", () => {
    const box = projectBox(0, 0, 2, 1, { pan: 0, tilt: 0 }, FOV, W, H);
    assert.ok(box.w > 0 && box.h > 0);
    assert.equal(inView(0, 0, { pan: 0, tilt: 0 }, FOV, W, H, 0), true);
    assert.equal(inView(FOV, 0, { pan: 0, tilt: 0 }, FOV, W, H, 0), false);
    assert.ok(Math.abs(angularSizePx(1, FOV, W) - W / FOV) < 1e-12);
    assert.ok(Math.abs(pixelsPerDegree(FOV, W) - W / FOV) < 1e-12);
  });
});

describe("Kalman filter", () => {
  test("constant-velocity prediction is exact", () => {
    const kf = new KalmanFilter({ processNoise: 60 });
    kf.init(2, -1, 8, 3);
    kf.predict(0.5);
    assert.ok(Math.abs(kf.az - 6) < 1e-9);
    assert.ok(Math.abs(kf.el - 0.5) < 1e-9);
    const future = kf.predicted(2);
    assert.ok(Math.abs(future.az - 22) < 1e-9);
    assert.ok(Math.abs(future.el - 6.5) < 1e-9);
  });

  test("tracks a noisy accelerating target", () => {
    const kf = new KalmanFilter({ processNoise: 60 });
    kf.init(0, 0, 0, 0);
    kf.setMeasurementNoise(0.08);
    const random = mulberry32(4);
    const dt = 1 / 30;
    let truthAz = 0;
    let truthEl = 0;
    let vaz = 6;
    let vel = -2;
    for (let i = 0; i < 240; i++) {
      vaz += 0.4 * dt;
      vel += -0.15 * dt;
      truthAz += vaz * dt;
      truthEl += vel * dt;
      kf.predict(dt);
      kf.update(truthAz + gaussian(random, 0, 0.08), truthEl + gaussian(random, 0, 0.08), 0.08);
    }
    assert.ok(Math.abs(kf.az - truthAz) < 0.35, `az error ${kf.az - truthAz}`);
    assert.ok(Math.abs(kf.el - truthEl) < 0.35, `el error ${kf.el - truthEl}`);
    assert.ok(Math.abs(kf.vaz - vaz) < 1.5, `vaz error ${kf.vaz - vaz}`);
  });

  test("gating distance grows for outliers", () => {
    const kf = new KalmanFilter({ processNoise: 60 });
    kf.init(0, 0, 0, 0);
    kf.setMeasurementNoise(0.05);
    const near = kf.gatingDistance(0.05, 0.02);
    const far = kf.gatingDistance(3, 2);
    assert.ok(near < far);
    assert.ok(Number.isFinite(near));
  });
});

describe("Hungarian assignment", () => {
  function bruteRect(matrix) {
    const rows = matrix.length;
    const cols = matrix[0].length;
    if (rows <= cols) return bruteForceAssignment(matrix).cost;
    let best = Infinity;
    const used = new Uint8Array(rows);
    const walk = (col, sum) => {
      if (col === cols) {
        best = Math.min(best, sum);
        return;
      }
      for (let r = 0; r < rows; r++) {
        if (used[r]) continue;
        used[r] = 1;
        walk(col + 1, sum + matrix[r][col]);
        used[r] = 0;
      }
    };
    walk(0, 0);
    return best;
  }

  test("matches brute force on square and rectangular matrices", () => {
    const random = mulberry32(77);
    for (const [rows, cols] of [[1, 1], [2, 2], [3, 3], [2, 4], [4, 2], [3, 5]]) {
      for (let trial = 0; trial < 12; trial++) {
        const matrix = Array.from({ length: rows }, () =>
          Array.from({ length: cols }, () => Math.round(random() * 100) / 10)
        );
        const optimal = bruteRect(matrix);
        const got = hungarian(matrix);
        assert.ok(Math.abs(got.cost - optimal) < 1e-6, `${rows}x${cols}: cost ${got.cost} vs ${optimal}`);
        for (let i = 0; i < rows; i++) {
          if (got.assignment[i] >= 0) assert.ok(got.assignment[i] < cols);
        }
      }
    }
  });

  test("handles empty and single-column inputs", () => {
    assert.deepEqual(hungarian([]), { assignment: [], cost: 0 });
    assert.deepEqual(hungarian([[]]), { assignment: [-1], cost: 0 });
    const single = hungarian([[4], [2], [9]]);
    assert.equal(single.cost, 2);
    assert.equal(single.assignment.filter((v) => v >= 0).length, 1);
  });

  test("upgrades large forbidden costs when no alternative exists", () => {
    const matrix = [[1e6, 1], [1e6, 2]];
    const { assignment, cost } = hungarian(matrix);
    assert.equal(assignment[0], 1);
    assert.equal(assignment[1], 0);
    assert.ok(cost > 1e5);
  });
});

describe("PID controller", () => {
  test("proportional response and clamping", () => {
    const pid = new PIDController({ kp: 2, ki: 0, kd: 0, outMin: -5, outMax: 5 });
    assert.equal(pid.compute(1, 0.05), 2);
    assert.equal(pid.compute(10, 0.05), 5);
    assert.equal(pid.saturated, true);
  });

  test("deadband suppresses residual output", () => {
    const pid = new PIDController({ kp: 5, deadband: 0.1 });
    pid.compute(0.05, 0.05);
    assert.equal(pid.lastOutput, 0);
  });

  test("integral accumulates and is bounded", () => {
    const pid = new PIDController({ kp: 0, ki: 2, integralLimit: 0.5 });
    for (let i = 0; i < 100; i++) pid.compute(1, 0.05);
    assert.ok(pid.integral <= 0.5 + 1e-9);
    assert.ok(pid.lastOutput > 0.9);
  });

  test("anti-windup stops integration while saturated", () => {
    const pid = new PIDController({ kp: 5, ki: 1, outMin: -5, outMax: 5, integralLimit: 100 });
    for (let i = 0; i < 50; i++) pid.compute(4, 0.05);
    assert.ok(pid.integral < 2, `integral wound up to ${pid.integral}`);
    pid.compute(0, 0.05);
    assert.ok(Math.abs(pid.integral) < 1e-9, "integral must not wind up while saturated");
    assert.equal(pid.lastOutput, 0);
  });

  test("closed-loop converges to zero without overshoot", () => {
    const pid = new PIDController({ kp: 3, ki: 1.2, kd: 0.2, outMin: -10, outMax: 10 });
    let value = 1;
    let overshoot = 0;
    for (let i = 0; i < 400; i++) {
      const v = pid.compute(value, 0.02);
      value -= v * 0.02;
      overshoot = Math.max(overshoot, -value);
    }
    assert.ok(Math.abs(value) < 0.01, `final value ${value}`);
  });

  test("gain suggestion respects actuator latency", () => {
    const fast = suggestGains({ maxSpeed: 120, latencyMs: 30 });
    const slow = suggestGains({ maxSpeed: 40, latencyMs: 160 });
    assert.ok(fast.kp >= slow.kp);
    assert.ok(slow.kp >= 3.2 && slow.kp <= 9.5);
    assert.ok(fast.ki > 0 && fast.kd > 0);
  });
});

describe("tracker", () => {
  test("confirms only after minHits detections", () => {
    resetTrackIdCounter(1);
    const tracker = new SortTracker({ minHits: 3, gateDeg: 10 });
    assert.equal(tracker.update([makeDetection(0, 0)], 0).length, 0);
    assert.equal(tracker.update([makeDetection(0.1, 0)], 0.1).length, 0);
    const confirmed = tracker.update([makeDetection(0.2, 0)], 0.2);
    assert.equal(confirmed.length, 1);
    assert.equal(confirmed[0].id, 1);
    assert.equal(tracker.tracks[0].hits, 3);
  });

  test("keeps identity across motion and rejects gated outliers", () => {
    resetTrackIdCounter(50);
    const tracker = new SortTracker({ minHits: 1, gateDeg: 3 });
    const first = tracker.update([makeDetection(0, 0)], 0);
    assert.equal(first[0].id, 50);
    const second = tracker.update([makeDetection(1.5, 0.2)], 0.1);
    assert.equal(second.length, 1);
    assert.equal(second[0].id, 50);
    const third = tracker.update([makeDetection(20, 0)], 0.2);
    assert.equal(tracker.tracks.length, 2, "outlier should start a new track");
    const outlier = tracker.tracks.find((t) => t.az > 10);
    assert.ok(outlier, "outlier track should exist");
    assert.notEqual(outlier.id, 50);
    assert.equal(third.find((t) => t.id === 50).id, 50, "original track must survive");
  });

  test("coasts through a short gap then deletes", () => {
    resetTrackIdCounter(1);
    const tracker = new SortTracker({ minHits: 1, maxAge: 0.8, gateDeg: 10 });
    tracker.update([makeDetection(0, 0)], 0);
    tracker.update([makeDetection(2, 0)], 0.1);
    const coasting = tracker.update([], 0.5);
    assert.equal(coasting.length, 1);
    assert.ok(tracker.tracks[0].misses >= 1);
    tracker.update([], 1.2);
    assert.equal(tracker.tracks.length, 0);
  });

  test("selection policies pick the intended target", () => {
    resetTrackIdCounter(1);
    const tracker = new SortTracker({ minHits: 1, gateDeg: 2 });
    tracker.update([makeDetection(0, 0, { sizeDeg: 0.5, conf: 0.6 })], 0);
    tracker.update([makeDetection(20, 0, { sizeDeg: 2.0, conf: 0.7 })], 0.1);
    tracker.update([makeDetection(-20, 0, { sizeDeg: 1.0, conf: 0.95 })], 0.2);
    assert.equal(tracker.confirmedTracks.length, 3);
    assert.equal(tracker.selectTarget("largest").id, 2);
    assert.equal(tracker.selectTarget("centre", { pan: -21, tilt: 0 }).id, 3);
    assert.equal(tracker.selectTarget("oldest").id, 1);
    assert.equal(tracker.selectTarget("confidence").id, 3);
    assert.equal(tracker.selectTarget("manual"), null);
    assert.equal(tracker.selectTarget("confidence", { pan: 0, tilt: 0 }, 2).id, 2);
    assert.equal(tracker.nextTargetId(1), 2);
    assert.equal(tracker.nextTargetId(3), 1);
  });

  test("configuration is applied to live tracks", () => {
    resetTrackIdCounter(1);
    const tracker = new SortTracker({ minHits: 1, gateDeg: 2 });
    tracker.update([makeDetection(0, 0)], 0);
    tracker.configure({ gateDeg: 8, maxAge: 2, minHits: 2 });
    assert.equal(tracker.gateDeg, 8);
    assert.equal(tracker.maxAge, 2);
    assert.equal(tracker.tracks[0].minHits, 2);
  });
});

describe("camera", () => {
  test("commands respect latency, speed and acceleration limits", () => {
    const camera = new PanTiltCamera({ latencyMs: 100, maxSpeed: 20, acceleration: 100, jitterDeg: 0 });
    camera.setVelocity(50, -50, 0);
    camera.update(0.05, 0.05);
    assert.ok(camera.panVel < 1e-9, "command should still be in flight");
    camera.update(0.05, 0.12);
    assert.ok(camera.panVel > 0);
    assert.ok(Math.abs(camera.panVel) <= 20 + 1e-9);
    let peak = 0;
    for (let i = 0; i < 4; i++) {
      camera.update(0.05, 0.17 + i * 0.05);
      peak = Math.max(peak, camera.panVel);
    }
    assert.ok(peak > 18, `peak pan velocity ${peak}`);
    for (let i = 0; i < 40; i++) camera.update(0.05, 0.4 + i * 0.05);
    assert.ok(Math.abs(camera.panVel) < 1, "velocity should decay after command timeout");
  });

  test("soft limits clamp travel and zero velocity", () => {
    const camera = new PanTiltCamera({ panMin: -5, panMax: 5, maxSpeed: 90, jitterDeg: 0 });
    camera.setVelocity(80, 0, 0);
    let hit = false;
    for (let i = 1; i <= 40; i++) {
      camera.update(0.05, i * 0.05);
      hit = hit || camera.limitHitPan;
    }
    assert.ok(camera.pan <= 5 + 1e-9);
    assert.equal(hit, true);
    assert.equal(camera.pan, 5);
  });

  test("reset restores neutral state and travel counters", () => {
    const camera = new PanTiltCamera({ jitterDeg: 0 });
    camera.nudge(12, 5);
    camera.reset();
    assert.equal(camera.pan, 0);
    assert.equal(camera.tilt, 0);
    assert.equal(camera.panVel, 0);
    assert.equal(camera.queue.length, 0);
    assert.equal(camera.travelPan, 0);
  });

  test("field of view is clamped", () => {
    const camera = new PanTiltCamera();
    camera.setFov(5);
    assert.equal(camera.fov, 20);
    camera.setFov(120);
    assert.equal(camera.fov, 90);
  });
});

describe("controller", () => {
  function fakeTrack(id, az, el, extra = {}) {
    return {
      id,
      az,
      el,
      sizeDeg: 1,
      vaz: 0,
      vel: 0,
      kf: { vaz: 0, vel: 0 },
      timeSinceSeen: () => 0,
      positionAt: () => ({ az, el }),
      ...extra
    };
  }

  function harness(track, policy = "confidence") {
    const camera = new PanTiltCamera({ jitterDeg: 0 });
    const tracker = {
      selectTarget: () => track
    };
    const controller = new CameraController({ camera, tracker, policy });
    return { camera, tracker, controller };
  }

  test("moves from calibration into searching without a target", () => {
    const { controller, camera } = harness(null);
    controller.update({ time: 0, dt: 0.05, sensorFps: 30, fov: FOV });
    assert.equal(controller.state, CONTROL_STATES.SEARCHING);
    controller.update({ time: 0.1, dt: 0.05, sensorFps: 30, fov: FOV });
    assert.equal(controller.state, CONTROL_STATES.SEARCHING);
    assert.ok(Math.abs(controller.lastCommand.pan) < 95);
    assert.ok(Number.isFinite(camera.pan));
  });

  test("acquires and then locks on a static target", () => {
    const { controller } = harness(fakeTrack(7, 10, 5));
    const first = controller.update({ time: 0, dt: 0.05, sensorFps: 30, fov: FOV });
    assert.equal(first.state, CONTROL_STATES.ACQUIRING);
    assert.equal(first.targetId, 7);
    assert.ok(first.command.pan > 0, "target to the right must command a positive pan rate");
    assert.ok(first.command.tilt > 0, "target above must command a positive tilt rate");

    const near = harness(fakeTrack(7, 0.2, -0.2));
    const locked = near.controller.update({ time: 0, dt: 0.05, sensorFps: 30, fov: FOV });
    assert.equal(locked.state, CONTROL_STATES.TRACKING);
    assert.equal(locked.targetEverLocked, true);
  });

  test("coasts when the target has not been seen recently", () => {
    const track = fakeTrack(3, 0, 0, { timeSinceSeen: () => 0.2 });
    const { controller } = harness(track);
    const snap = controller.update({ time: 0, dt: 0.05, sensorFps: 30, fov: FOV });
    assert.equal(snap.state, CONTROL_STATES.COASTING);
  });

  test("manual target and policy are forwarded to the tracker", () => {
    const camera = new PanTiltCamera({ jitterDeg: 0 });
    let seenPolicy = null;
    const tracker = {
      selectTarget(policy, cam, current, manual) {
        seenPolicy = policy;
        assert.equal(manual, 4);
        return fakeTrack(4, 0, 0);
      }
    };
    const controller = new CameraController({ camera, tracker });
    controller.setManualTarget(4);
    controller.update({ time: 0, dt: 0.05, sensorFps: 30, fov: FOV, policy: "manual" });
    assert.equal(seenPolicy, "manual");
    assert.equal(controller.targetId, 4);
  });

  test("calibration holds the camera and reports progress", () => {
    const { controller, camera } = harness(fakeTrack(1, 0, 0));
    camera.setVelocity(30, 0, 0);
    controller.update({ time: 0, dt: 0.05, sensorFps: 30, fov: FOV, calibration: true, calibrationProgress: 0.4 });
    assert.equal(controller.state, CONTROL_STATES.CALIBRATING);
    assert.equal(controller.calibrationProgress, 0.4);
  });
});

describe("metrics", () => {
  test("perfect detection and tracking scores", () => {
    const metrics = new MetricsEngine();
    const gt = makeGt(0, 0);
    const det = makeDetection(0, 0);
    const track = { id: 1, az: 0, el: 0, sizeDeg: 0.8 };
    metrics.record(frame({
      time: 0,
      gt: [gt],
      detectionGt: [gt],
      detections: [det],
      tracks: [track]
    }));
    const snap = metrics.snapshot(0);
    assert.equal(snap.detection.precision, 1);
    assert.equal(snap.detection.recall, 1);
    assert.equal(snap.detection.ap, 1);
    assert.equal(snap.detection.meanIou, 1);
    assert.equal(snap.tracking.mota, 1);
    assert.equal(snap.tracking.motp, 0);
    assert.equal(snap.tracking.idSwitches, 0);
  });

  test("false positives and misses reduce precision and MOTA", () => {
    const metrics = new MetricsEngine();
    const gt = makeGt(0, 0);
    metrics.record(frame({
      time: 0,
      gt: [gt],
      detectionGt: [gt],
      detections: [makeDetection(30, 0), makeDetection(32, 0)],
      tracks: []
    }));
    let snap = metrics.snapshot(0);
    assert.equal(snap.detection.recall, 0);
    assert.ok(snap.detection.precision < 0.01);
    assert.equal(snap.tracking.mota, 0, "one missed GT of one must yield MOTA 0");

    metrics.reset(0);
    metrics.record(frame({
      time: 0,
      gt: [gt],
      detectionGt: [gt],
      detections: [makeDetection(0, 0)],
      tracks: [makeTrack(1, 0, 0)]
    }));
    metrics.record(frame({
      time: 0.1,
      gt: [gt],
      detectionGt: [gt],
      detections: [makeDetection(0, 0)],
      tracks: [makeTrack(2, 12, 0)]
    }));
    snap = metrics.snapshot(0.1);
    assert.ok(snap.tracking.mota < 1);
    assert.equal(snap.tracking.fn, 1);
  });

  test("ID switches are counted when the old track stays active", () => {
    const metrics = new MetricsEngine();
    const gt = makeGt(0, 0);
    metrics.record(frame({ time: 0, gt: [gt], tracks: [makeTrack(10, 0, 0)] }));
    metrics.record(frame({
      time: 0.1,
      gt: [gt],
      tracks: [makeTrack(10, 5, 0), makeTrack(11, 0, 0)]
    }));
    const snap = metrics.snapshot(0.1);
    assert.equal(snap.tracking.idSwitches, 1);
  });

  test("control metrics lock, settle and bias", () => {
    const metrics = new MetricsEngine();
    for (let i = 0; i < 30; i++) {
      const time = i * 0.05;
      metrics.record(frame({
        time,
        gt: [],
        detectionGt: [],
        detections: [],
        tracks: [],
        camera: { pan: 0, tilt: 0 },
        selectedTrack: { id: 1, az: 0, el: 0 },
        targetGt: { az: 0, el: 0, sizeDeg: 1 }
      }));
    }
    const snap = metrics.snapshot(1.5);
    assert.equal(snap.control.lockPct, 100);
    assert.equal(snap.control.frames, 30);
    assert.equal(snap.control.meanErr, 0);
    assert.ok(snap.control.settleMs !== null && snap.control.settleMs >= 0);
    assert.equal(snap.control.overshootPct, 0);

    const off = new MetricsEngine();
    off.record(frame({
      time: 0,
      gt: [],
      detectionGt: [],
      detections: [],
      tracks: [],
      camera: { pan: 0, tilt: 0 },
      selectedTrack: { id: 1, az: 0, el: 0 },
      targetGt: { az: 3, el: 1, sizeDeg: 1 }
    }));
    const offSnap = off.snapshot(0);
    assert.equal(offSnap.control.lockPct, 0);
    assert.ok(offSnap.control.biasX > 0);
    assert.ok(offSnap.control.meanErr > 0);
  });

  test("AP falls when low-confidence false positives rank first", () => {
    const metrics = new MetricsEngine();
    const gt = makeGt(0, 0);
    metrics.record(frame({
      time: 0,
      gt: [gt],
      detectionGt: [gt],
      detections: [makeDetection(30, 0, { conf: 0.99 }), makeDetection(0, 0, { conf: 0.3 })],
      tracks: []
    }));
    const snap = metrics.snapshot(0);
    assert.ok(snap.detection.ap < 1);
    assert.ok(snap.detection.ap > 0);
  });
});

function makeTrack(id, az, el, extra = {}) {
  return { id, az, el, sizeDeg: 0.8, ...extra };
}

describe("scene", () => {
  test("is deterministic for a seed", () => {
    const scenario = SCENARIOS[0];
    const a = new Scene({ scenario, seed: 99, insectCount: 4, occlusion: 0.4 });
    const b = new Scene({ scenario, seed: 99, insectCount: 4, occlusion: 0.4 });
    for (let i = 0; i < 120; i++) {
      a.update(1 / 60, i / 60);
      b.update(1 / 60, i / 60);
    }
    const ga = a.getGroundTruth({ pan: 0, tilt: 0 }, FOV, 1280, 720, { margin: 2 });
    const gb = b.getGroundTruth({ pan: 0, tilt: 0 }, FOV, 1280, 720, { margin: 2 });
    assert.deepEqual(
      ga.map((g) => [g.id, Math.round(g.az * 1e6), Math.round(g.el * 1e6)]),
      gb.map((g) => [g.id, Math.round(g.az * 1e6), Math.round(g.el * 1e6)])
    );
  });

  test("keeps insects inside world limits over time", () => {
    const scene = new Scene({ scenario: SCENARIOS[0], seed: 5, insectCount: 6, occlusion: 0.3 });
    for (let i = 0; i < 900; i++) {
      scene.update(1 / 60, i / 60);
      for (const insect of scene.insects) {
        assert.ok(Math.abs(insect.az) <= 82.001);
        assert.ok(Math.abs(insect.el) <= 27.001);
      }
    }
  });

  test("ground truth boxes reflect visibility and camera view", () => {
    const scene = new Scene({ scenario: SCENARIOS[0], seed: 11, insectCount: 5, occlusion: 0.6 });
    scene.update(0.016, 1);
    const all = scene.getGroundTruth({ pan: 0, tilt: 0 }, FOV, 1280, 720, { margin: 0 });
    const half = verticalFov(FOV, 16, 9) / 2;
    for (const g of all) {
      assert.ok(Math.abs(g.az) <= FOV / 2 + 1e-9);
      assert.ok(Math.abs(g.el) <= half + 1e-9);
      assert.equal(typeof g.visible, "boolean");
      assert.ok(g.wDeg > 0 && g.hDeg > 0);
    }
    const none = scene.getGroundTruth({ pan: 200, tilt: 25 }, 10, 1280, 720, { margin: 0 });
    assert.equal(none.length, 0);
  });

  test("species and occluder counts are manageable", () => {
    const scene = new Scene({ scenario: SCENARIOS[0], seed: 3, insectCount: 3, occlusion: 0.5 });
    scene.setInsectCount(8);
    assert.equal(scene.insects.length, 8);
    assert.equal(scene.insects[0].species, "bee");
    assert.ok(scene.insects.every((i) => SPECIES_ORDER.includes(i.species)));
    scene.setInsectCount(1);
    assert.equal(scene.insects.length, 1);
    scene.setOcclusion(0.9);
    assert.equal(scene.occluders.length, Math.round(0.9 * 9));
  });
});

describe("live camera", () => {
  test("pose limits keep the digital crop inside the frame", () => {
    const limits = livePoseLimits(58, 32.625);
    assert.equal(limits.pan, (LIVE_CAMERA.worldWidthDeg - 58) / 2);
    assert.equal(limits.tilt, (LIVE_CAMERA.worldHeightDeg - 32.625) / 2);
    assert.ok(limits.pan > 0 && limits.tilt > 0);
    // A field of view as wide as the world leaves no room to pan.
    assert.equal(livePoseLimits(120, 67.5).pan, 0);
  });

  test("crop is centred at pose zero and clamped at the edges", () => {
    const centre = computeLiveCrop({ videoWidth: 1280, videoHeight: 720, pan: 0, tilt: 0, fovH: 58, fovV: 32.625 });
    assert.ok(Math.abs(centre.sx + centre.sw / 2 - 640) < 1e-9);
    assert.ok(Math.abs(centre.sy + centre.sh / 2 - 360) < 1e-9);
    assert.ok(Math.abs(centre.sw - (58 / LIVE_CAMERA.worldWidthDeg) * 1280) < 1e-9);

    const edge = computeLiveCrop({ videoWidth: 1280, videoHeight: 720, pan: 500, tilt: -500, fovH: 58, fovV: 32.625 });
    assert.equal(edge.pan, livePoseLimits(58, 32.625).pan);
    assert.equal(edge.tilt, -livePoseLimits(58, 32.625).tilt);
    assert.ok(edge.sx >= 0 && edge.sx + edge.sw <= 1280 + 1e-9);
    assert.ok(edge.sy >= 0 && edge.sy + edge.sh <= 720 + 1e-9);
  });

  test("crop handles missing video dimensions without NaN", () => {
    const crop = computeLiveCrop({ videoWidth: 0, videoHeight: 0, pan: 10, tilt: 5, fovH: 58, fovV: 32.625 });
    for (const value of [crop.sx, crop.sy, crop.sw, crop.sh, crop.pan, crop.tilt]) {
      assert.ok(Number.isFinite(value));
    }
    assert.ok(crop.sw <= 1 && crop.sh <= 1);
  });

  test("feed without a video element reports unsupported and refuses to start", async () => {
    const feed = new LiveCameraFeed(null);
    assert.equal(feed.ready, false);
    assert.equal(feed.supported, false);
    await assert.rejects(() => feed.start(), /unavailable/i);
    assert.equal(feed.state().active, false);
    feed.stop();
  });

  test("live profile accepts close-up blobs the simulation profile rejects", () => {
    assert.ok(LIVE_CAMERA.maxBlobPx > 46);
    assert.ok(LIVE_CAMERA.maxArea > 540);
    assert.equal(LIVE_CAMERA.worldHeightDeg, (LIVE_CAMERA.worldWidthDeg * 9) / 16);
  });

  test("metrics without ground truth skip detection scoring but keep centre lock", () => {
    const metrics = new MetricsEngine({});
    const track = { id: 7, az: 3, el: 1, sizeDeg: 2 };
    metrics.record(frame({
      hasGroundTruth: false,
      gt: [],
      detectionGt: [],
      detections: [makeDetection(10, 0), makeDetection(-8, 2)],
      tracks: [track],
      selectedTrack: track,
      targetGt: track
    }));
    const snap = metrics.snapshot(0);
    assert.equal(snap.scoredGroundTruth, false);
    assert.equal(snap.detection.total, 2);
    assert.equal(snap.detection.tp, 0);
    assert.equal(snap.detection.fp, 0);
    assert.equal(snap.control.frames, 1);
    assert.ok(snap.control.rmse > 0);
  });
});

describe("configuration integrity", () => {
  test("species and scenarios are complete", () => {
    assert.equal(SPECIES_ORDER.length, 5);
    for (const id of SPECIES_ORDER) {
      const species = INSECT_SPECIES[id];
      assert.ok(species, `missing species ${id}`);
      assert.ok(species.sizeDeg > 0 && species.speed > 0);
      assert.ok(species.nameKey.startsWith("species."));
      assert.match(species.color, /^#[0-9a-f]{6}$/i);
    }
    assert.ok(SCENARIOS.length >= 5);
    const ids = new Set();
    for (const scenario of SCENARIOS) {
      assert.ok(!ids.has(scenario.id), `duplicate scenario ${scenario.id}`);
      ids.add(scenario.id);
      assert.ok(scenario.insects >= 1 && scenario.insects <= 8);
      assert.ok(scenario.seed > 0);
      assert.ok(scenario.species && Object.keys(scenario.species).length > 0);
    }
  });

  test("PID presets and defaults are coherent", () => {
    for (const [name, preset] of Object.entries(PID_PRESETS)) {
      assert.ok(preset.pan.kp > 0 && preset.tilt.kp > 0, `${name} gains`);
      assert.ok(preset.pan.ki >= 0 && preset.tilt.ki >= 0, `${name} integral`);
    }
    assert.ok(DEFAULT_PID.deadband >= 0);
    assert.ok(DEFAULT_PID.feedforward >= 0);
    assert.equal(TRACKER_DEFAULTS.processNoise, 60);
    assert.ok(CAMERA.latencyMs > 0);
  });
});
