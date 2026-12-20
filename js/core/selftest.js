/*
 * selftest.js — the 26 in-browser self-tests (Tests button / window.ATLAS).
 *
 * Each test is a small deterministic check against the same modules the
 * live loop uses; runSelfTests executes them in order and reports by group.
 * Node-side coverage lives in tests/core.test.js and tests/i18n.test.js.
 */
import {
  angleDelta,
  bboxFromAngles,
  bboxIoU,
  clamp,
  mulberry32,
  wrapAngle
} from "./utils.js";
import { projectAzEl, unprojectPixel, verticalFov } from "./geometry.js";
import { KalmanFilter } from "./kalman.js";
import { hungarian } from "./hungarian.js";
import { PIDController } from "./pid.js";
import { SortTracker, resetTrackIdCounter } from "./tracker.js";
import { MetricsEngine } from "./metrics.js";
import { Scene } from "./scene.js";
import { SCENARIOS, DETECTOR_DEFAULTS } from "./constants.js";
import {
  DICTIONARIES,
  checkParity,
  getLocale,
  isStorageAvailable,
  missingPlaceholders,
  setLocale,
  t
} from "../i18n/index.js";

export const TEST_GROUPS = [
  "geometry",
  "filter",
  "assignment",
  "control",
  "tracking",
  "metrics",
  "localisation",
  "determinism",
  "i18n",
  "ui"
];

export const REQUIRED_RENDERER_LABELS = [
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
  "fps",
  "lux",
  "pan",
  "tilt",
  "latency",
  "rmse",
  "state",
  "locked",
  "coasting",
  "states.calibrating",
  "states.searching",
  "states.acquiring",
  "states.tracking",
  "states.coasting",
  "states.holding"
];

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function close(actual, expected, tolerance, label) {
  assert(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, received ${actual}`
  );
}

function makeGt(id, az, el, sizeDeg = 0.6, visible = true) {
  return {
    id,
    species: "bee",
    az,
    el,
    wDeg: sizeDeg * 1.18,
    hDeg: sizeDeg * 0.94,
    sizeDeg,
    angularBox: bboxFromAngles(az, el, sizeDeg * 1.18, sizeDeg * 0.94),
    occluded: !visible,
    visible
  };
}

function makeDet(az, el, sizeDeg = 0.6, conf = 0.9) {
  return {
    az,
    el,
    wDeg: sizeDeg * 1.18,
    hDeg: sizeDeg * 0.94,
    sizeDeg,
    conf
  };
}

function makeTrack(id, az, el, sizeDeg = 0.6) {
  return { id, az, el, sizeDeg, wDeg: sizeDeg * 1.18, hDeg: sizeDeg * 0.94, confirmed: true };
}

function makeDetection(az, el, sizeDeg = 0.6, conf = 0.9) {
  return makeDet(az, el, sizeDeg, conf);
}

function deterministicScene(seed, scenario = SCENARIOS[0]) {
  return new Scene({
    scenario,
    seed,
    wind: scenario.wind,
    occlusion: scenario.occlusion,
    insectCount: scenario.insects
  });
}

function stepScene(scene, steps, dt = 1 / 30) {
  for (let i = 1; i <= steps; i++) scene.update(dt, i * dt);
}

function snapshotScene(scene) {
  return scene.insects.map((i) => [i.az, i.el, i.vaz, i.vel, i.sizeDeg]);
}

function matrixCost(cost, assignment) {
  let total = 0;
  for (let i = 0; i < assignment.length; i++) {
    const j = assignment[i];
    if (j >= 0 && j < cost[i].length) total += cost[i][j];
  }
  return total;
}

function permutations(n) {
  const result = [];
  const used = new Array(n).fill(false);
  const current = new Array(n);
  const walk = (depth) => {
    if (depth === n) {
      result.push([...current]);
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      used[i] = true;
      current[depth] = i;
      walk(depth + 1);
      used[i] = false;
    }
  };
  walk(0);
  return result;
}

function bruteForceCost(cost) {
  const rows = cost.length;
  const cols = cost[0].length;
  if (rows > cols) return bruteForceCost(cost[0].map((_, c) => cost.map((row) => row[c])));
  let best = Infinity;
  for (const perm of permutations(cols)) {
    let total = 0;
    for (let i = 0; i < rows; i++) total += cost[i][perm[i]];
    if (total < best) best = total;
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

const geometryTests = [
  {
    id: "angleWrap",
    group: "geometry",
    run() {
      const cases = [
        [190, -170],
        [-190, 170],
        [540, 180],
        [0, 0],
        [180, 180],
        [-180, -180]
      ];
      for (const [input, expected] of cases) {
        close(wrapAngle(input), expected, 1e-9, `wrapAngle(${input})`);
      }
      close(angleDelta(179, -179), 2, 1e-9, "angleDelta(179, -179)");
      close(angleDelta(-20, 30), 50, 1e-9, "angleDelta(-20, 30)");
      return `190° → ${wrapAngle(190)}° · shortest path 179° → −179° = ${angleDelta(179, -179)}°`;
    }
  },
  {
    id: "projectionRoundTrip",
    group: "geometry",
    run() {
      const camera = { pan: 12, tilt: -5 };
      const fov = 58;
      const width = 1280;
      const height = 720;
      let worst = 0;
      for (const az of [-25, 12, 24]) {
        for (const el of [-15, -5, 10]) {
          const pixel = projectAzEl(az, el, camera, fov, width, height);
          const back = unprojectPixel(pixel.x, pixel.y, camera, fov, width, height);
          worst = Math.max(worst, Math.abs(back.az - az), Math.abs(back.el - el));
          close(back.az, az, 1e-9, "round-trip azimuth");
          close(back.el, el, 1e-9, "round-trip elevation");
        }
      }
      close(projectAzEl(12, -5, camera, fov, width, height).x, width / 2, 1e-9, "optical centre x");
      close(verticalFov(fov, width, height), fov * (height / width), 1e-9, "vertical FOV");
      return `9 poses round-tripped · worst error ${worst.toExponential(1)}° · vFOV ${verticalFov(fov, width, height).toFixed(2)}°`;
    }
  },
  {
    id: "bboxIoU",
    group: "geometry",
    run() {
      const a = bboxFromAngles(0, 0, 2, 2);
      const b = bboxFromAngles(1, 0, 2, 2);
      const far = bboxFromAngles(20, 20, 2, 2);
      close(bboxIoU(a, a), 1, 1e-9, "self IoU");
      close(bboxIoU(a, b), 1 / 3, 1e-9, "half-overlap IoU");
      close(bboxIoU(a, far), 0, 1e-9, "disjoint IoU");
      return `self 1.000 · 50% overlap ${bboxIoU(a, b).toFixed(3)} · disjoint 0.000`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Filtering                                                           */
/* ------------------------------------------------------------------ */

const filterTests = [
  {
    id: "kalmanPrediction",
    group: "filter",
    run() {
      const kf = new KalmanFilter({ processNoise: 0.75 });
      kf.init(2, -1, 8, 3);
      kf.predict(0.5);
      close(kf.az, 6, 1e-9, "predicted azimuth");
      close(kf.el, 0.5, 1e-9, "predicted elevation");
      const future = kf.predicted(2);
      close(future.az, 22, 1e-9, "future azimuth");
      close(future.el, 6.5, 1e-9, "future elevation");
      const velocity = kf.velocity();
      close(velocity.vaz, 8, 1e-9, "velocity azimuth");
      close(velocity.vel, 3, 1e-9, "velocity elevation");
      return `8°/s × 0.5 s → ${kf.az.toFixed(1)}° · +2 s → ${future.az.toFixed(1)}°`;
    }
  },
  {
    id: "kalmanConvergence",
    group: "filter",
    run() {
      const kf = new KalmanFilter({ processNoise: 0.75 });
      const rng = mulberry32(99);
      kf.init(0, 0, 0, 0);
      kf.setMeasurementNoise(0.08);
      const dt = 1 / 30;
      let t = 0;
      for (let i = 0; i < 90; i++) {
        t += dt;
        kf.predict(dt);
        const noise = () => (rng() - 0.5) * 0.12;
        kf.update(4.5 * t + noise(), -1.5 * t + noise(), 0.08);
      }
      const pos = kf.position();
      const vel = kf.velocity();
      const posError = Math.hypot(pos.az - 4.5 * t, pos.el + 1.5 * t);
      assert(posError < 0.4, `position error ${posError.toFixed(3)}° exceeds 0.4°`);
      close(vel.vaz, 4.5, 0.7, "azimuth velocity");
      close(vel.vel, -1.5, 0.7, "elevation velocity");
      return `${90} updates · position error ${posError.toFixed(3)}° · v̂ ${vel.vaz.toFixed(2)} / ${vel.vel.toFixed(2)} °/s`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Assignment                                                          */
/* ------------------------------------------------------------------ */

const assignmentTests = [
  {
    id: "hungarianSquare",
    group: "assignment",
    run() {
      const cost = [
        [1, 2],
        [2, 1]
      ];
      const { assignment, cost: total } = hungarian(cost);
      assert(assignment.length === 2, "assignment length");
      assert(assignment[0] !== assignment[1], "rows must map to distinct columns");
      close(total, 2, 1e-9, "optimal cost");
      return `[[1,2],[2,1]] → [${assignment.join(", ")}] · cost ${total}`;
    }
  },
  {
    id: "hungarianRectangular",
    group: "assignment",
    run() {
      const wide = [
        [1, 5, 9],
        [8, 2, 3]
      ];
      const wideResult = hungarian(wide);
      close(wideResult.cost, 3, 1e-9, "2×3 cost");
      assert(wideResult.assignment[0] === 0 && wideResult.assignment[1] === 1, "2×3 pairing");
      const tall = [
        [1, 8],
        [5, 2],
        [9, 3]
      ];
      const tallResult = hungarian(tall);
      close(tallResult.cost, 3, 1e-9, "3×2 cost");
      assert(tallResult.assignment.length === 3, "3×2 assignment length");
      return `2×3 → cost ${wideResult.cost} · 3×2 → [${tallResult.assignment.join(", ")}] cost ${tallResult.cost}`;
    }
  },
  {
    id: "hungarianOptimality",
    group: "assignment",
    run() {
      const cost = [
        [7, 3, 9, 2],
        [4, 8, 1, 6],
        [6, 5, 8, 3],
        [2, 7, 4, 9]
      ];
      const { assignment, cost: total } = hungarian(cost);
      const best = bruteForceCost(cost);
      close(total, best, 1e-9, "optimal assignment");
      return `4×4 assignment [${assignment.join(", ")}] · cost ${total} = brute-force ${best}`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Control                                                             */
/* ------------------------------------------------------------------ */

const controlTests = [
  {
    id: "pidProportional",
    group: "control",
    run() {
      const pid = new PIDController({ kp: 2, ki: 0, kd: 0, outMin: -100, outMax: 100, deadband: 0 });
      const first = pid.compute(5, 0.1);
      close(first, 10, 1e-9, "proportional output");
      close(pid.compute(2.5, 0.1), 5, 1e-9, "halved error");
      return `Kp 2 × error 5° → ${first.toFixed(1)}°/s · error 2.5° → 5.0°/s`;
    }
  },
  {
    id: "pidIntegral",
    group: "control",
    run() {
      const pid = new PIDController({ kp: 0, ki: 1, kd: 0, outMin: -100, outMax: 100, deadband: 0, integralLimit: 50 });
      const first = pid.compute(1, 0.5);
      const second = pid.compute(1, 0.5);
      close(first, 0.5, 1e-9, "first integral step");
      close(second, 1, 1e-9, "accumulated integral");
      assert(second > first, "integral action must accumulate");
      return `Ki 1 · 1° for 1.0 s → ${second.toFixed(2)}°/s accumulated`;
    }
  },
  {
    id: "pidAntiWindup",
    group: "control",
    run() {
      const pid = new PIDController({
        kp: 100,
        ki: 1,
        kd: 0,
        outMin: -5,
        outMax: 5,
        deadband: 0,
        integralLimit: 100
      });
      let output = 0;
      for (let i = 0; i < 20; i++) output = pid.compute(100, 0.1);
      close(output, 5, 1e-9, "saturated output");
      close(pid.integral, 0, 1e-9, "integral must not wind up while saturated");
      const released = pid.compute(0, 0.1);
      close(released, 0, 1e-9, "zero error releases output");
      return `20 saturated steps · output ${output.toFixed(1)}°/s · integral ${pid.integral.toFixed(3)}`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Tracking                                                            */
/* ------------------------------------------------------------------ */

const trackingTests = [
  {
    id: "trackerAssociation",
    group: "tracking",
    run() {
      resetTrackIdCounter(1);
      const tracker = new SortTracker({ minHits: 1, gateDeg: 10 });
      const first = tracker.update([makeDetection(0, 0)], 0);
      const id = first[0].id;
      const second = tracker.update([makeDetection(1, 0.2)], 0.1);
      assert(second.length === 1, "one confirmed track expected");
      assert(second[0].id === id, "track identity must be preserved");
      assert(tracker.tracks.length === 1, "must not spawn a duplicate track");
      return `T${id} associated across 1.0° motion · ${tracker.tracks.length} track`;
    }
  },
  {
    id: "trackerIdentity",
    group: "tracking",
    run() {
      resetTrackIdCounter(100);
      const tracker = new SortTracker({ minHits: 1, gateDeg: 12 });
      const ids = [];
      for (let i = 0; i < 12; i++) {
        const confirmed = tracker.update([makeDetection(i * 0.8, i * 0.15)], i * 0.05);
        if (confirmed.length) ids.push(confirmed[0].id);
      }
      assert(new Set(ids).size === 1, `identity switched: ${[...new Set(ids)].join(", ")}`);
      assert(ids[0] === 100, "first track id should be 100 after reset");
      return `12 frames · one stable identity T${ids[0]} across 8.8° of motion`;
    }
  },
  {
    id: "trackerCoast",
    group: "tracking",
    run() {
      resetTrackIdCounter(1);
      const tracker = new SortTracker({ minHits: 1, maxAge: 1.2, gateDeg: 10 });
      tracker.update([makeDetection(0, 0)], 0);
      tracker.update([makeDetection(2, 0)], 0.1);
      tracker.update([], 0.2);
      const confirmed = tracker.update([], 0.3);
      assert(tracker.tracks.length === 1, "track should coast through a short occlusion");
      assert(confirmed.length === 1, "coasting track remains confirmed");
      assert(tracker.tracks[0].misses >= 2, "miss counter should advance");
      const predicted = tracker.tracks[0].positionAt(0.2);
      assert(predicted.az > 0, "Kalman prediction should continue forward motion");
      return `2 missed frames · T1 still confirmed · predicted az ${predicted.az.toFixed(2)}°`;
    }
  },
  {
    id: "trackerDeletion",
    group: "tracking",
    run() {
      resetTrackIdCounter(1);
      const tracker = new SortTracker({ minHits: 1, maxAge: 0.4, gateDeg: 10 });
      tracker.update([makeDetection(0, 0)], 0);
      assert(tracker.tracks.length === 1, "track should exist after detection");
      tracker.update([], 0.2);
      assert(tracker.tracks.length === 1, "track should still coast at 0.2 s");
      tracker.update([], 0.6);
      assert(tracker.tracks.length === 0, "stale track should be deleted after maxAge");
      assert(tracker.update([], 0.65).length === 0, "no confirmed tracks after deletion");
      return `maxAge 400 ms · deleted after 600 ms of missing detections`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Metrics                                                             */
/* ------------------------------------------------------------------ */

const metricsTests = [
  {
    id: "metricsPrecisionRecall",
    group: "metrics",
    run() {
      const metrics = new MetricsEngine({ matchIoU: 0.5 });
      const gt = [makeGt(1, 0, 0)];
      metrics.record({
        time: 0,
        dt: 0.033,
        gt,
        detectionGt: gt,
        detections: [makeDet(0, 0)],
        tracks: [],
        camera: { pan: 0, tilt: 0 },
        fov: 58,
        width: 1440,
        height: 810,
        processingMs: 1,
        latencyMs: 65,
        state: "tracking"
      });
      let snap = metrics.snapshot(0);
      close(snap.detection.precision, 1, 1e-9, "perfect precision");
      close(snap.detection.recall, 1, 1e-9, "perfect recall");

      const gt2 = [makeGt(1, 10, 0)];
      metrics.record({
        time: 0.033,
        dt: 0.033,
        gt: gt2,
        detectionGt: gt2,
        detections: [makeDet(30, 15)],
        tracks: [],
        camera: { pan: 0, tilt: 0 },
        fov: 58,
        width: 1440,
        height: 810,
        processingMs: 1,
        latencyMs: 65,
        state: "tracking"
      });
      snap = metrics.snapshot(0.033);
      close(snap.detection.precision, 0.5, 1e-9, "mixed precision");
      close(snap.detection.recall, 0.5, 1e-9, "mixed recall");
      return `perfect 1.00 / 1.00 · after a false positive and miss 0.50 / 0.50`;
    }
  },
  {
    id: "metricsMOTA",
    group: "metrics",
    run() {
      const metrics = new MetricsEngine();
      const gt = [makeGt(1, 0, 0), makeGt(2, 10, 0)];
      const base = {
        dt: 0.033,
        gt,
        detectionGt: gt,
        detections: [],
        camera: { pan: 0, tilt: 0 },
        fov: 58,
        width: 1440,
        height: 810,
        processingMs: 1,
        latencyMs: 65,
        state: "tracking"
      };
      metrics.record({ ...base, time: 0, tracks: [makeTrack(101, 0, 0), makeTrack(102, 10, 0)] });
      metrics.record({ ...base, time: 0.033, tracks: [makeTrack(101, 0, 0), makeTrack(999, 40, 0)] });
      const snap = metrics.snapshot(0.033);
      assert(snap.tracking.gtCount === 4, "four ground-truth instances expected");
      assert(snap.tracking.fp === 1, `one false positive expected, got ${snap.tracking.fp}`);
      assert(snap.tracking.fn === 1, `one false negative expected, got ${snap.tracking.fn}`);
      close(snap.tracking.mota, 0.5, 1e-9, "MOTA");
      return `2 GT × 2 frames · 1 FP + 1 FN · MOTA ${(snap.tracking.mota * 100).toFixed(1)}%`;
    }
  },
  {
    id: "metricsAP",
    group: "metrics",
    run() {
      const metrics = new MetricsEngine({ apIoU: 0.5 });
      for (let i = 0; i < 4; i++) {
        const gt = [makeGt(1, 0, 0)];
        metrics.record({
          time: i * 0.2,
          dt: 0.2,
          gt,
          detectionGt: gt,
          detections: [makeDet(0, 0, 0.6, 0.9)],
          tracks: [],
          camera: { pan: 0, tilt: 0 },
          fov: 58,
          width: 1440,
          height: 810,
          processingMs: 1,
          latencyMs: 65,
          state: "tracking"
        });
      }
      const snap = metrics.snapshot(0.8);
      assert(snap.detection.ap > 0.98, `AP should be 1.0 for perfect detections, got ${snap.detection.ap}`);
      assert(snap.detection.meanIou > 0.99, "mean IoU should be 1.0");
      return `4 perfect frames · AP@0.5 ${snap.detection.ap.toFixed(3)} · mean IoU ${snap.detection.meanIou.toFixed(3)}`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Localisation                                                        */
/* ------------------------------------------------------------------ */

const localisationTests = [
  {
    id: "sceneBounds",
    group: "localisation",
    run() {
      const scenario = SCENARIOS.find((s) => s.id === "hedge") || SCENARIOS[0];
      const scene = deterministicScene(7129, scenario);
      stepScene(scene, 1500);
      let maxAz = 0;
      let maxEl = 0;
      for (const insect of scene.insects) {
        assert(Number.isFinite(insect.az) && Number.isFinite(insect.el), "non-finite insect pose");
        assert(Math.abs(insect.az) <= 85, `azimuth ${insect.az.toFixed(2)}° escaped the world`);
        assert(Math.abs(insect.el) <= 32, `elevation ${insect.el.toFixed(2)}° escaped the world`);
        assert(insect.sizeDeg > 0.2 && insect.sizeDeg < 2, "implausible insect size");
        maxAz = Math.max(maxAz, Math.abs(insect.az));
        maxEl = Math.max(maxEl, Math.abs(insect.el));
      }
      return `1500 steps · ${scene.insects.length} insects inside ±85° / ±32° · peak ${maxAz.toFixed(1)}° / ${maxEl.toFixed(1)}°`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Determinism                                                         */
/* ------------------------------------------------------------------ */

const determinismTests = [
  {
    id: "sceneDeterminism",
    group: "determinism",
    run() {
      const a = deterministicScene(1847);
      const b = deterministicScene(1847);
      const c = deterministicScene(1848);
      stepScene(a, 180);
      stepScene(b, 180);
      stepScene(c, 180);
      const sa = snapshotScene(a);
      const sb = snapshotScene(b);
      const sc = snapshotScene(c);
      for (let i = 0; i < sa.length; i++) {
        for (let j = 0; j < sa[i].length; j++) {
          close(sa[i][j], sb[i][j], 1e-9, `seed 1847 insect ${i} channel ${j}`);
        }
      }
      let different = false;
      for (let i = 0; i < sa.length; i++) {
        if (Math.abs(sa[i][0] - sc[i][0]) > 1e-6 || Math.abs(sa[i][1] - sc[i][1]) > 1e-6) {
          different = true;
          break;
        }
      }
      assert(different, "different seeds produced identical populations");
      const first = `${sa[0][0].toFixed(2)}° / ${sa[0][1].toFixed(2)}°`;
      return `seed 1847 reproduces exactly · seed 1848 diverges · insect 1 at ${first}`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Bilingual                                                           */
/* ------------------------------------------------------------------ */

const i18nTests = [
  {
    id: "i18nParity",
    group: "i18n",
    run() {
      const parity = checkParity();
      assert(parity.ok, `missing in fr: ${parity.missingInFr.join(", ")}; extra in fr: ${parity.extraInFr.join(", ")}`);
      assert(parity.enKeys.length > 400, "dictionary unexpectedly small");
      return `${parity.enKeys.length} keys in English · ${parity.frKeys.length} in French · no gaps`;
    }
  },
  {
    id: "i18nPlaceholders",
    group: "i18n",
    run() {
      const keys = Object.keys(DICTIONARIES.en);
      const broken = [];
      let checked = 0;
      for (const key of keys) {
        if (!/\{\w+\}/.test(DICTIONARIES.en[key] || "")) continue;
        checked += 1;
        const missing = missingPlaceholders(key);
        if (missing.length) broken.push(`${key}: ${missing.join(", ")}`);
      }
      assert(!broken.length, `placeholder mismatch: ${broken.slice(0, 4).join(" · ")}`);
      const sample = ["app.title", "nav.help", "target.azimuth", "metrics.map"];
      for (const key of sample) {
        assert(DICTIONARIES.en[key] && DICTIONARIES.fr[key], `missing translated key ${key}`);
      }
      assert(DICTIONARIES.fr["app.title"] !== DICTIONARIES.en["app.title"], "French app title is not translated");
      return `${checked} parameterised strings verified · sample translations present in both locales`;
    }
  }
];

/* ------------------------------------------------------------------ */
/* Interface                                                           */
/* ------------------------------------------------------------------ */

const uiTests = [
  {
    id: "uiLabels",
    group: "ui",
    run() {
      const missing = [];
      for (const key of REQUIRED_RENDERER_LABELS) {
        for (const locale of ["en", "fr"]) {
          const value = DICTIONARIES[locale][`canvas.${key}`];
          if (!value) missing.push(`${locale}:canvas.${key}`);
        }
      }
      for (const id of ["viewport", "targetPanel", "controlPanel", "detectorPanel", "analytics"]) {
        if (!document.getElementById(id)) missing.push(`#${id}`);
      }
      assert(!missing.length, `missing labels or elements: ${missing.slice(0, 6).join(", ")}`);
      return `${REQUIRED_RENDERER_LABELS.length} labels × 2 locales · viewport and 4 panel anchors present`;
    }
  },
  {
    id: "detectorPipeline",
    group: "ui",
    run() {
      const canvas = document.createElement("canvas");
      canvas.width = DETECTOR_DEFAULTS.detectorWidth;
      canvas.height = Math.round(DETECTOR_DEFAULTS.detectorWidth * 9 / 16);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const paintBackground = () => {
        const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
        gradient.addColorStop(0, "#b9c2a4");
        gradient.addColorStop(1, "#a6b394");
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      };
      paintBackground();

      const detector = new InsectDetectorLike();
      detector.beginCalibration(0);
      for (let i = 0; i < 40; i++) {
        detector.addCalibrationFrame(canvas, { pan: 0, tilt: 0 }, 58, canvas.width, canvas.height);
      }
      detector.finishCalibration({ pan: 0, tilt: 0 });
      assert(detector.calibrated, "detector failed to calibrate from clean frames");

      ctx.fillStyle = "#101410";
      ctx.fillRect(canvas.width / 2 - 6, canvas.height / 2 - 6, 12, 12);
      const result = detector.detect(
        canvas,
        { pan: 0, tilt: 0 },
        58,
        canvas.width,
        canvas.height,
        1,
        { mode: "hybrid" }
      );
      assert(result.detections.length >= 1, "dark insect blob was not detected");
      const det = result.detections[0];
      assert(Math.abs(det.az) < 6 && Math.abs(det.el) < 6, "detection far from the drawn blob");
      assert(det.conf > 0.28, "detection confidence below acceptance threshold");
      return `calibrated on 15 frames · 12×12 px blob → ${result.detections.length} detection · conf ${det.conf.toFixed(2)} · ${result.stats.ms.toFixed(1)} ms`;
    }
  },
  {
    id: "canvas",
    group: "ui",
    run() {
      const viewport = document.getElementById("viewport");
      const sensor = document.getElementById("sensorCanvas");
      assert(viewport instanceof HTMLCanvasElement, "viewport canvas missing");
      assert(sensor instanceof HTMLCanvasElement, "hidden sensor canvas missing");
      assert(viewport.width === 1440 && viewport.height === 810, "viewport must be 1440 × 810");
      const ctx = viewport.getContext("2d");
      assert(ctx !== null, "2D context unavailable");
      const dpr = window.devicePixelRatio || 1;
      return `viewport ${viewport.width} × ${viewport.height} · sensor ${sensor.width} × ${sensor.height} · DPR ${dpr.toFixed(2)}`;
    }
  },
  {
    id: "localStorage",
    group: "ui",
    run() {
      const key = "atlas.selftest.probe";
      try {
        window.localStorage.setItem(key, "ok");
        const value = window.localStorage.getItem(key);
        window.localStorage.removeItem(key);
        assert(value === "ok", "localStorage returned the wrong value");
        assert(isStorageAvailable(), "storage flagged unavailable while working");
        return "localStorage round-trip OK · language preference persistence available";
      } catch {
        assert(!isStorageAvailable(), "storage failure was not reported to the i18n layer");
        return "localStorage blocked by the browser · i18n fallback active";
      }
    }
  }
];

/*
 * The detector constructor lives in ./detector.js, which touches document at
 * construction time. It is imported lazily so the rest of this module stays
 * usable in non-DOM environments.
 */
let detectorCtor = null;
function InsectDetectorLike() {
  if (!detectorCtor) {
    throw new Error("Detector module has not been loaded");
  }
  return new detectorCtor({
    detectorWidth: DETECTOR_DEFAULTS.detectorWidth,
    calibrationFrames: DETECTOR_DEFAULTS.calibrationFrames,
    sensitivity: DETECTOR_DEFAULTS.sensitivity,
    minArea: DETECTOR_DEFAULTS.minArea
  });
}

async function ensureDetector() {
  if (!detectorCtor) {
    const mod = await import("./detector.js");
    detectorCtor = mod.InsectDetector;
  }
}

export const SELF_TESTS = [
  ...geometryTests,
  ...filterTests,
  ...assignmentTests,
  ...controlTests,
  ...trackingTests,
  ...metricsTests,
  ...localisationTests,
  ...determinismTests,
  ...i18nTests,
  ...uiTests
];

/** Localised display name for a test definition. */
export function testName(def) {
  return t(`tests.name.${def.id}`);
}

/** Localised group name. */
export function groupName(group) {
  return t(`tests.group.${group}`);
}

/**
 * Run every self-test in order.
 * @param {{onStart?:Function,onProgress?:Function,onResult?:Function}} options
 * @returns {Promise<{results:Array,passed:number,failed:number,total:number,durationMs:number,ok:boolean}>}
 */
export async function runSelfTests(options = {}) {
  const { onStart, onProgress, onResult } = options;
  const started = performance.now();
  const previousLocale = getLocale();
  const results = [];
  await ensureDetector();

  onStart?.({ total: SELF_TESTS.length });

  for (let index = 0; index < SELF_TESTS.length; index++) {
    const def = SELF_TESTS[index];
    const testStarted = performance.now();
    onProgress?.({ index, total: SELF_TESTS.length, id: def.id, group: def.group });
    // Yield so the dialog can paint each row and the page stays responsive.
    await new Promise((resolve) => setTimeout(resolve, 16));
    let status = "pass";
    let detail = "";
    try {
      detail = (await def.run()) || "";
    } catch (error) {
      status = "fail";
      detail = error instanceof Error ? error.message : String(error);
    }
    const durationMs = performance.now() - testStarted;
    const result = {
      id: def.id,
      group: def.group,
      name: testName(def),
      status,
      detail,
      durationMs
    };
    results.push(result);
    onResult?.(result, index, SELF_TESTS.length);
  }

  if (getLocale() !== previousLocale) setLocale(previousLocale, { silent: true });
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.length - passed;
  return {
    results,
    passed,
    failed,
    total: results.length,
    durationMs: performance.now() - started,
    ok: failed === 0
  };
}

export function testCount() {
  return SELF_TESTS.length;
}
