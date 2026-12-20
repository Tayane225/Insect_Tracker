/*
 * metrics.js — the online referee.
 *
 * Detection is scored against visible ground truth (IoU matching),
 * tracking CLEAR-MOT style, and control by centre error of the selected
 * target. In live-camera mode there is no referee: pass hasGroundTruth
 * false to skip detection/tracking scores while centre-lock still records.
 */
import {
  DETECTOR_DEFAULTS,
  LOCK_TOLERANCE_RATIO,
  METRIC_WINDOW_SECONDS
} from "./constants.js";
import { hungarian } from "./hungarian.js";
import { bboxFromAngles, bboxIoU, clamp, safeDivide } from "./utils.js";

/** Angular box for a ground-truth record (rebuilt when not precomputed). */
function gtBox(g) {
  if (g.angularBox) return g.angularBox;
  const w = Math.max(0.1, g.wDeg ?? g.sizeDeg ?? 0.5);
  const h = Math.max(0.1, g.hDeg ?? g.sizeDeg ?? 0.5);
  return bboxFromAngles(g.az, g.el, w, h);
}

/** Optimal GT↔detection pairing by box overlap (Hungarian on 1 − IoU). */
function matchByIoU(gt, detections, minIoU) {
  if (!gt.length || !detections.length) {
    return { pairs: [], unmatchedGt: gt.map((_, i) => i), unmatchedDet: detections.map((_, i) => i), ious: [] };
  }
  const gtBoxes = gt.map(gtBox);
  const cost = [];
  for (let i = 0; i < gt.length; i++) {
    const row = [];
    for (const d of detections) {
      const dBox = bboxFromAngles(d.az, d.el, Math.max(0.1, d.wDeg), Math.max(0.1, d.hDeg));
      const iou = bboxIoU(gtBoxes[i], dBox);
      row.push(1 - iou + 1e-4);
    }
    cost.push(row);
  }
  const { assignment } = hungarian(cost);
  const pairs = [];
  const unmatchedGt = [];
  const matchedDet = new Set();
  const ious = [];
  for (let i = 0; i < gt.length; i++) {
    const j = assignment[i];
    if (j >= 0) {
      const d = detections[j];
      const dBox = bboxFromAngles(d.az, d.el, Math.max(0.1, d.wDeg), Math.max(0.1, d.hDeg));
      const iou = bboxIoU(gtBoxes[i], dBox);
      if (iou >= minIoU) {
        pairs.push([i, j, iou]);
        matchedDet.add(j);
        ious.push(iou);
        continue;
      }
    }
    unmatchedGt.push(i);
  }
  const unmatchedDet = detections.map((_, i) => i).filter((i) => !matchedDet.has(i));
  return { pairs, unmatchedGt, unmatchedDet, ious };
}

/** Optimal GT↔track pairing by angular distance, with a size-based gate. */
function matchByDistance(gt, tracks, fovH, width) {
  if (!gt.length || !tracks.length) {
    return { pairs: [], unmatchedGt: gt.map((_, i) => i), unmatchedTrack: tracks.map((_, i) => i), distances: [] };
  }
  const pxPerDeg = width / fovH;
  const cost = [];
  for (const g of gt) {
    const row = [];
    for (const t of tracks) {
      const d = Math.hypot(t.az - g.az, t.el - g.el);
      const gate = Math.max(1.0, Math.max(g.sizeDeg, t.sizeDeg) * 1.6);
      row.push(d > gate ? 1e6 : d);
    }
    cost.push(row);
  }
  const { assignment } = hungarian(cost);
  const pairs = [];
  const unmatchedGt = [];
  const matchedTrack = new Set();
  const distances = [];
  for (let i = 0; i < gt.length; i++) {
    const j = assignment[i];
    if (j >= 0 && cost[i][j] < 1e5) {
      const dDeg = cost[i][j];
      pairs.push([i, j, dDeg]);
      matchedTrack.add(j);
      distances.push(dDeg * pxPerDeg);
    } else {
      unmatchedGt.push(i);
    }
  }
  const unmatchedTrack = tracks.map((_, i) => i).filter((i) => !matchedTrack.has(i));
  return { pairs, unmatchedGt, unmatchedTrack, distances };
}

export class MetricsEngine {
  constructor(options = {}) {
    this.matchIoU = options.matchIoU ?? DETECTOR_DEFAULTS.matchIoU;
    this.apIoU = options.apIoU ?? 0.5;
    this.reset(0);
  }

  reset(time = 0) {
    this.startTime = time;
    this.time = time;
    this.gtCount = 0;
    this.detTp = 0;
    this.detFp = 0;
    this.detFn = 0;
    this.gtFrames = 0;
    this.detIouSum = 0;
    this.detMatchCount = 0;
    this.apSamples = [];
    this.apCache = null;
    this.apDirty = true;
    this.lastApTime = -10;
    this.trackGtCount = 0;
    this.trackFp = 0;
    this.trackFn = 0;
    this.idSwitches = 0;
    this.trackMatchDistSum = 0;
    this.trackMatchCount = 0;
    this.trackToGt = new Map();
    this.gtToTrack = new Map();
    this.controlFrames = 0;
    this.controlLockFrames = 0;
    this.controlErrSum = 0;
    this.controlErrSqSum = 0;
    this.controlMaxErr = 0;
    this.controlSumPx = 0;
    this.controlSumPy = 0;
    this.history = [];
    this.maxHistory = 1200;
    this.latencyProcessing = 0;
    this.latencyLoop = 0;
    this.lastDetectionCount = 0;
    this.lastTrackCount = 0;
    this.lastGtCount = 0;
    this.lastSelectedTrackId = null;
    this.acquisition = null;
    this.lastSettleMs = null;
    this.lastOvershootPct = null;
    this.lastAcquisitionAt = null;
    this.lossCount = 0;
    this.totalDetections = 0;
    this.totalTracks = 0;
    this._lastUiTime = -1;
  }

  /** Track settle time and overshoot for the current acquisition. */
  updateAcquisition(time, magPx, locked, tolPx) {
    if (!this.acquisition) {
      this.acquisition = {
        start: time,
        initial: Math.max(1, magPx),
        insideSince: null,
        crossed: false,
        overshoot: 0,
        settled: false
      };
      this.lastAcquisitionAt = time;
    }
    const acq = this.acquisition;
    if (!acq.settled) {
      if (!acq.crossed && magPx < tolPx * 0.62) acq.crossed = true;
      if (acq.crossed) acq.overshoot = Math.max(acq.overshoot, magPx);
      if (locked) {
        if (acq.insideSince === null) acq.insideSince = time;
        if (time - acq.insideSince >= 0.55) {
          acq.settled = true;
          this.lastSettleMs = (acq.insideSince - acq.start) * 1000;
          this.lastOvershootPct = clamp((acq.overshoot / acq.initial) * 100, 0, 250);
        }
      } else {
        acq.insideSince = null;
      }
    }
  }

  /**
   * Fold one frame into the accumulators: detection score, tracking score,
   * centre-error history and latency. See the file header for live mode.
   */
  record(frame) {
    const {
      time,
      dt,
      gt = [],
      detectionGt = null,
      detections = [],
      tracks = [],
      camera,
      fov,
      width,
      height,
      selectedTrack = null,
      targetGt = null,
      processingMs = 0,
      latencyMs = 0,
      state = "",
      // False for the live webcam: there is no referee, so detection/tracking
      // scores are skipped (they would read 0% for every real object) while
      // the centre-lock control metrics below keep running.
      hasGroundTruth = true
    } = frame;
    this.time = time;
    this.scoredGroundTruth = hasGroundTruth !== false;
    const evalGt = detectionGt || gt;
    const visibleGt = evalGt.filter((g) => g.visible !== false);
    this.lastGtCount = gt.length;
    this.lastDetectionCount = detections.length;
    this.lastTrackCount = tracks.length;
    this.totalDetections += detections.length;

    if (hasGroundTruth !== false) {
    // Detection evaluation against simulator ground truth at the sensor timestamp.
    const detMatch = matchByIoU(visibleGt, detections, this.matchIoU);
    const tp = detMatch.pairs.length;
    const fp = detMatch.unmatchedDet.length;
    const fn = detMatch.unmatchedGt.length;
    this.detTp += tp;
    this.detFp += fp;
    this.detFn += fn;
    this.gtFrames += visibleGt.length;
    for (const iou of detMatch.ious) {
      this.detIouSum += iou;
      this.detMatchCount += 1;
    }

    const apMatch = matchByIoU(visibleGt, detections, this.apIoU);
    const apMatched = new Set(apMatch.pairs.map((p) => p[1]));
    for (let i = 0; i < detections.length; i++) {
      this.apSamples.push({ score: detections[i].conf ?? 0.5, tp: apMatched.has(i) ? 1 : 0 });
    }
    if (this.apSamples.length > 7000) this.apSamples.splice(0, this.apSamples.length - 7000);
    if (detections.length) this.apDirty = true;

    // Tracking evaluation (CLEAR-MOT style) uses every in-view subject, including
    // temporarily occluded ones, so that correct coasting is not penalised.
    this.trackGtCount += gt.length;
    this.totalTracks += tracks.length;
    const trMatch = matchByDistance(gt, tracks, fov, width);
    this.trackFp += trMatch.unmatchedTrack.length;
    this.trackFn += trMatch.unmatchedGt.length;
    for (const [, , distPx] of trMatch.pairs) {
      this.trackMatchDistSum += distPx;
      this.trackMatchCount += 1;
    }
    for (const [gi, ti] of trMatch.pairs) {
      const gId = gt[gi].id;
      const tId = tracks[ti].id;
      const previousTrack = this.gtToTrack.get(gId);
      if (previousTrack !== undefined && previousTrack !== tId && this.tracksStillActive(previousTrack, tracks)) {
        this.idSwitches += 1;
      }
      this.trackToGt.set(tId, gId);
      this.gtToTrack.set(gId, tId);
    }
    } // hasGroundTruth — live webcam frames skip the referee-scored blocks above.

    // Control evaluation against the selected target (ground truth in
    // simulation, the tracked object itself in live camera mode).
    if (selectedTrack && this.lastSelectedTrackId !== null && selectedTrack.id !== this.lastSelectedTrackId) {
      this.acquisition = null;
    }
    if (targetGt) {
      const errX = ((targetGt.az - camera.pan) / fov) * width;
      const errY = ((targetGt.el - camera.tilt) / fov) * width;
      const mag = Math.hypot(errX, errY);
      const tolPx = width * LOCK_TOLERANCE_RATIO;
      const locked = Math.abs(errX) <= tolPx && Math.abs(errY) <= tolPx;
      this.controlFrames += 1;
      if (locked) this.controlLockFrames += 1;
      this.controlErrSum += mag;
      this.controlErrSqSum += mag * mag;
      this.controlMaxErr = Math.max(this.controlMaxErr, mag);
      this.controlSumPx += errX;
      this.controlSumPy += errY;
      this.updateAcquisition(time, mag, locked, tolPx);
      this.history.push({
        t: time,
        ex: errX,
        ey: errY,
        mag,
        pan: camera.pan,
        tilt: camera.tilt,
        targetPan: targetGt.az,
        targetTilt: targetGt.el,
        locked,
        detections: detections.length,
        tracks: tracks.length,
        state
      });
    } else {
      this.history.push({
        t: time,
        ex: null,
        ey: null,
        mag: null,
        pan: camera.pan,
        tilt: camera.tilt,
        targetPan: null,
        targetTilt: null,
        locked: false,
        detections: detections.length,
        tracks: tracks.length,
        state
      });
      if (this.lastSelectedTrackId !== null) this.lossCount += 1;
    }
    this.lastSelectedTrackId = selectedTrack ? selectedTrack.id : null;
    if (this.history.length > this.maxHistory) this.history.splice(0, this.history.length - this.maxHistory);

    this.latencyProcessing = this.latencyProcessing * 0.85 + processingMs * 0.15;
    this.latencyLoop = this.latencyProcessing + latencyMs;
    if (this.acquisition && targetGt === null) {
      this.acquisition = null;
    }
    void dt;
    void height;
  }

  tracksStillActive(trackId, tracks) {
    return tracks.some((t) => t.id === trackId);
  }

  /** 101-point interpolated average precision from confidence-ranked samples. */
  computeAP(time = this.time) {
    if (!this.apDirty || time - this.lastApTime < 0.45) return this.apCache;
    this.lastApTime = time;
    this.apDirty = false;
    if (!this.apSamples.length) {
      this.apCache = 0;
      return 0;
    }
    const sorted = [...this.apSamples].sort((a, b) => b.score - a.score);
    let tp = 0;
    let fp = 0;
    const points = [];
    for (const sample of sorted) {
      if (sample.tp) tp += 1;
      else fp += 1;
      const recall = tp / Math.max(1, this.gtTotalForAp());
      const precision = tp / Math.max(1, tp + fp);
      points.push({ recall, precision });
    }
    let ap = 0;
    for (let i = 0; i <= 100; i++) {
      const r = i / 100;
      let pMax = 0;
      for (const p of points) {
        if (p.recall >= r && p.precision > pMax) pMax = p.precision;
      }
      ap += pMax;
    }
    this.apCache = ap / 101;
    return this.apCache;
  }

  gtTotalForAp() {
    return Math.max(1, this.gtFrames);
  }

  /** All scores the telemetry panel displays, computed from the accumulators. */
  snapshot(time = this.time) {
    this.time = time;
    const precision = safeDivide(this.detTp, this.detTp + this.detFp);
    const recall = safeDivide(this.detTp, this.detTp + this.detFn);
    const f1 = safeDivide(2 * precision * recall, precision + recall);
    const meanIou = safeDivide(this.detIouSum, this.detMatchCount);
    const mota = this.trackGtCount
      ? 1 - (this.trackFp + this.trackFn + this.idSwitches) / this.trackGtCount
      : 0;
    const motp = safeDivide(this.trackMatchDistSum, this.trackMatchCount, 0);
    const lockPct = safeDivide(this.controlLockFrames, this.controlFrames) * 100;
    const meanErr = safeDivide(this.controlErrSum, this.controlFrames);
    const rmse = this.controlFrames ? Math.sqrt(this.controlErrSqSum / this.controlFrames) : 0;
    const biasX = safeDivide(this.controlSumPx, this.controlFrames);
    const biasY = safeDivide(this.controlSumPy, this.controlFrames);
    return {
      detection: {
        precision,
        recall,
        f1,
        ap: this.computeAP(time),
        meanIou,
        tp: this.detTp,
        fp: this.detFp,
        fn: this.detFn,
        total: this.totalDetections
      },
      tracking: {
        mota: clamp(mota, -2, 1),
        motp,
        idSwitches: this.idSwitches,
        gtCount: this.trackGtCount,
        fp: this.trackFp,
        fn: this.trackFn,
        active: this.lastTrackCount
      },
      control: {
        meanErr,
        rmse,
        maxErr: this.controlMaxErr,
        lockPct,
        biasX,
        biasY,
        settleMs: this.lastSettleMs,
        overshootPct: this.lastOvershootPct,
        frames: this.controlFrames,
        losses: this.lossCount
      },
      latency: {
        processing: this.latencyProcessing,
        loop: this.latencyLoop
      },
      counts: {
        detections: this.lastDetectionCount,
        tracks: this.lastTrackCount,
        gt: this.lastGtCount
      },
      scoredGroundTruth: this.scoredGroundTruth !== false,
      history: this.history,
      elapsed: Math.max(0, time - this.startTime),
      window: METRIC_WINDOW_SECONDS
    };
  }
}
