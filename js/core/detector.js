/*
 * detector.js — classical image-space insect detector (480 × 270 working image).
 *
 * Pipeline: subtract the background (exact plate in simulation, adaptive
 * median model warped by the camera pose otherwise), threshold the maximum
 * RGB residual, clean the mask morphologically, label connected components,
 * gate by area/shape/confidence, then non-maximum-suppress. The detector
 * only ever sees pixels — never simulator coordinates (except Oracle mode).
 */
import { DETECTOR_DEFAULTS } from "./constants.js";
import { clamp, sigmoid } from "./utils.js";

/** Median of one channel across calibration samples (tiny insertion sort). */
function medianSmall(samples, count, offset, stride) {
  // Insertion sort on a tiny reusable buffer.
  const buf = medianSmall.buffer;
  for (let i = 0; i < count; i++) buf[i] = samples[i][offset];
  for (let i = 1; i < count; i++) {
    const v = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > v) {
      buf[j + 1] = buf[j];
      j -= 1;
    }
    buf[j + 1] = v;
  }
  void stride;
  return buf[count >> 1];
}
medianSmall.buffer = new Uint8Array(64);

export class InsectDetector {
  constructor(options = {}) {
    this.width = options.detectorWidth ?? DETECTOR_DEFAULTS.detectorWidth;
    this.height = Math.round(this.width * 9 / 16);
    this.canvas = document.createElement("canvas");
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.bgCanvas = document.createElement("canvas");
    this.bgCanvas.width = this.width;
    this.bgCanvas.height = this.height;
    this.bgCtx = this.bgCanvas.getContext("2d", { willReadFrequently: true });
    this.bgR = new Float32Array(this.width * this.height);
    this.bgG = new Float32Array(this.width * this.height);
    this.bgB = new Float32Array(this.width * this.height);
    this.warpedR = new Float32Array(this.width * this.height);
    this.warpedG = new Float32Array(this.width * this.height);
    this.warpedB = new Float32Array(this.width * this.height);
    this.mask = new Uint8Array(this.width * this.height);
    this.tmp = new Uint8Array(this.width * this.height);
    this.visited = new Uint8Array(this.width * this.height);
    this.stack = new Int32Array(this.width * this.height);
    this.score = new Float32Array(this.width * this.height);
    this.smooth = new Float32Array(this.width * this.height);
    this.calibrationSamples = [];
    this.calibrationIndex = 0;
    this.calibrationTarget = options.calibrationFrames ?? DETECTOR_DEFAULTS.calibrationFrames;
    this.calibrating = false;
    this.calibrated = false;
    this.progress = 0;
    this.lastCam = null;
    this.frames = 0;
    this.lastStats = {
      threshold: 0,
      components: 0,
      accepted: 0,
      ms: 0,
      calibrated: false
    };
    this.fovH = 58;
    this.sensorW = 960;
    this.sensorH = 540;
    this.bgAlpha = options.bgAlpha ?? DETECTOR_DEFAULTS.bgAlpha;
    this.minArea = options.minArea ?? DETECTOR_DEFAULTS.minArea;
    this.maxArea = options.maxArea ?? DETECTOR_DEFAULTS.maxArea;
    this.maxBlobPx = options.maxBlobPx ?? DETECTOR_DEFAULTS.maxBlobPx ?? 46;
    this.sensitivity = options.sensitivity ?? DETECTOR_DEFAULTS.sensitivity;
    this.border = options.border ?? DETECTOR_DEFAULTS.border;
    this.time = 0;
    this.lastDetectionCounts = 0;
  }

  /** Live-tune sensitivity/gates; changing the working width resets calibration. */
  configure(options = {}) {
    let reset = false;
    if (options.detectorWidth && options.detectorWidth !== this.width) {
      this.width = options.detectorWidth;
      this.height = Math.round(this.width * 9 / 16);
      this._resize();
      reset = true;
    }
    if (options.sensitivity !== undefined) this.sensitivity = clamp(options.sensitivity, 0, 1);
    if (options.minArea !== undefined) this.minArea = Math.max(2, Math.round(options.minArea));
    if (options.maxArea !== undefined) this.maxArea = Math.max(this.minArea + 8, Math.round(options.maxArea));
    if (options.maxBlobPx !== undefined) this.maxBlobPx = clamp(Math.round(options.maxBlobPx), 12, 400);
    if (options.bgAlpha !== undefined) this.bgAlpha = clamp(options.bgAlpha, 0.002, 0.2);
    if (reset) this.calibrated = false;
  }

  _resize() {
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    this.bgCanvas.width = this.width;
    this.bgCanvas.height = this.height;
    this.bgCtx = this.bgCanvas.getContext("2d", { willReadFrequently: true });
    const n = this.width * this.height;
    this.bgR = new Float32Array(n);
    this.bgG = new Float32Array(n);
    this.bgB = new Float32Array(n);
    this.warpedR = new Float32Array(n);
    this.warpedG = new Float32Array(n);
    this.warpedB = new Float32Array(n);
    this.mask = new Uint8Array(n);
    this.tmp = new Uint8Array(n);
    this.visited = new Uint8Array(n);
    this.stack = new Int32Array(n);
    this.score = new Float32Array(n);
    this.smooth = new Float32Array(n);
    this.calibrated = false;
    this.calibrationSamples = [];
    this.calibrationIndex = 0;
  }

  /** Start collecting background samples (subjects are hidden/frozen). */
  beginCalibration(time = 0) {
    this.calibrating = true;
    this.calibrated = false;
    this.progress = 0;
    this.calibrationSamples = [];
    this.calibrationIndex = 0;
    this.lastCam = null;
    this.time = time;
    this.calibrationStartedAt = time;
  }

  /** Sample one calibration frame down to working resolution; returns progress 0–1. */
  addCalibrationFrame(sourceCanvas, camera, fovH, sensorW, sensorH) {
    this.fovH = fovH;
    this.sensorW = sensorW;
    this.sensorH = sensorH;
    if (!this.calibrating) return this.progress;
    this.calibrationIndex += 1;
    if (this.calibrationIndex % 2 === 0 || this.calibrationSamples.length < 2) {
      const data = this._sample(sourceCanvas, sensorW, sensorH);
      if (data && this.calibrationSamples.length < this.calibrationTarget) {
        this.calibrationSamples.push(data);
      }
    }
    this.progress = Math.min(1, this.calibrationSamples.length / this.calibrationTarget);
    return this.progress;
  }

  /** Freeze the per-pixel median of the samples as the background model. */
  finishCalibration(camera) {
    if (!this.calibrating) return;
    const samples = this.calibrationSamples;
    if (!samples.length) {
      this.calibrating = false;
      return;
    }
    const w = this.width;
    const h = this.height;
    const n = w * h;
    const count = samples.length;
    for (let p = 0; p < n; p++) {
      this.bgR[p] = medianSmall(samples, count, p * 3, 3);
      this.bgG[p] = medianSmall(samples, count, p * 3 + 1, 3);
      this.bgB[p] = medianSmall(samples, count, p * 3 + 2, 3);
    }
    this.calibrating = false;
    this.calibrated = true;
    this.progress = 1;
    this.calibrationSamples = [];
    this.lastCam = camera ? { pan: camera.pan, tilt: camera.tilt } : null;
    void h;
  }

  _sample(sourceCanvas, sensorW, sensorH) {
    this.ctx.imageSmoothingEnabled = true;
    if (sourceCanvas !== this.canvas) this.ctx.drawImage(sourceCanvas, 0, 0, this.width, this.height);
    const img = this.ctx.getImageData(0, 0, this.width, this.height);
    const data = img.data;
    const out = new Uint8Array(this.width * this.height * 3);
    for (let p = 0, q = 0; p < this.width * this.height; p++, q += 4) {
      out[p * 3] = data[q];
      out[p * 3 + 1] = data[q + 1];
      out[p * 3 + 2] = data[q + 2];
    }
    void sensorW;
    void sensorH;
    return out;
  }

  /** Benchmark-only detections straight from ground truth (simulation source). */
  oracleDetect(groundTruth, confidence = 0.96) {
    if (!groundTruth) return [];
    return groundTruth
      .filter((g) => g.visible !== false)
      .map((g) => ({
        az: g.az + (Math.random() - 0.5) * 0.015,
        el: g.el + (Math.random() - 0.5) * 0.015,
        wDeg: g.wDeg,
        hDeg: g.hDeg,
        sizeDeg: g.sizeDeg,
        conf: clamp(confidence - Math.random() * 0.04, 0.8, 0.99),
        source: "oracle"
      }));
  }

  /**
   * Run the full pipeline on one fresh frame and return world-space
   * detections {az, el, wDeg, hDeg, sizeDeg, conf, color}. With `plate`
   * the background is subtracted exactly; without it, the adaptive model
   * is warped by the pose change since the last frame.
   */
  detect(sourceCanvas, camera, fovH, sensorW, sensorH, time, options = {}) {
    const started = performance.now();
    this.time = time;
    this.fovH = fovH;
    this.sensorW = sensorW;
    this.sensorH = sensorH;

    if (this.calibrating) {
      this.addCalibrationFrame(sourceCanvas, camera, fovH, sensorW, sensorH);
      this.lastStats = {
        threshold: 0,
        components: 0,
        accepted: 0,
        ms: performance.now() - started,
        calibrated: false
      };
      return { detections: [], stats: this.lastStats };
    }
    if (!this.calibrated) {
      this.lastStats = {
        threshold: 0,
        components: 0,
        accepted: 0,
        ms: performance.now() - started,
        calibrated: false
      };
      return { detections: [], stats: this.lastStats };
    }

    this.ctx.imageSmoothingEnabled = true;
    if (sourceCanvas !== this.canvas) this.ctx.drawImage(sourceCanvas, 0, 0, this.width, this.height);
    const img = this.ctx.getImageData(0, 0, this.width, this.height);
    const data = img.data;
    const w = this.width;
    const h = this.height;
    const n = w * h;
    const fovV = fovH * (sensorH / sensorW);
    const plate = options.background || null;
    let mark = performance.now();
    const timing = { read: mark - started };

    let shiftX = 0;
    let shiftY = 0;
    if (!plate && this.lastCam) {
      shiftX = ((camera.pan - this.lastCam.pan) / fovH) * w;
      shiftY = -((camera.tilt - this.lastCam.tilt) / fovV) * h;
    }

    // Bilinear warp of the background model into the current camera view. The model is
    // re-anchored to the new pose as we go, so panning does not smear the background.
    const warpedR = this.warpedR;
    const warpedG = this.warpedG;
    const warpedB = this.warpedB;
    const bgR = this.bgR;
    const bgG = this.bgG;
    const bgB = this.bgB;
    let plateData = null;
    if (plate) {
      if (plate === this.bgCanvas) {
        plateData = this.bgCtx.getImageData(0, 0, w, h).data;
      } else {
        this.bgCtx.imageSmoothingEnabled = true;
        this.bgCtx.drawImage(plate, 0, 0, w, h);
        plateData = this.bgCtx.getImageData(0, 0, w, h).data;
      }
    } else {
      const moving = Math.abs(shiftX) > 1e-6 || Math.abs(shiftY) > 1e-6;
      for (let y = 0; y < h; y++) {
        const sy = y + shiftY;
        const y0 = Math.floor(sy);
        const fy = sy - y0;
        const y0c = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0;
        const y1c = y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1;
        const rowOutside = sy < 0 || sy > h - 1;
        for (let x = 0; x < w; x++) {
          const p = y * w + x;
          const sx = x + shiftX;
          if (rowOutside || sx < 0 || sx > w - 1) {
            // Newly revealed pixels have no background estimate: adopt them immediately.
            const q = p * 4;
            const r = data[q];
            const g = data[q + 1];
            const b = data[q + 2];
            warpedR[p] = r;
            warpedG[p] = g;
            warpedB[p] = b;
            bgR[p] = r;
            bgG[p] = g;
            bgB[p] = b;
            continue;
          }
          const x0 = Math.floor(sx);
          const fx = sx - x0;
          const x1 = x0 + 1 >= w ? w - 1 : x0 + 1;
          const i00 = y0c * w + x0;
          const i10 = y0c * w + x1;
          const i01 = y1c * w + x0;
          const i11 = y1c * w + x1;
          const r = (bgR[i00] * (1 - fx) + bgR[i10] * fx) * (1 - fy) + (bgR[i01] * (1 - fx) + bgR[i11] * fx) * fy;
          const g = (bgG[i00] * (1 - fx) + bgG[i10] * fx) * (1 - fy) + (bgG[i01] * (1 - fx) + bgG[i11] * fx) * fy;
          const b = (bgB[i00] * (1 - fx) + bgB[i10] * fx) * (1 - fy) + (bgB[i01] * (1 - fx) + bgB[i11] * fx) * fy;
          warpedR[p] = r;
          warpedG[p] = g;
          warpedB[p] = b;
          if (moving) {
            bgR[p] = r;
            bgG[p] = g;
            bgB[p] = b;
          }
        }
      }
    }

    timing.plate = performance.now() - mark;
    mark = performance.now();

    // Saliency: background residual, with an optional chroma cue for low-contrast subjects.
    // With an exact background plate the residual is already clean, so chroma is not needed.
    const hybrid = !plate && options.mode !== "motion";
    const score = this.score;
    let sum = 0;
    let sumSq = 0;
    let samples = 0;
    for (let p = 0, q = 0; p < n; p++, q += 4) {
      const r = data[q];
      const g = data[q + 1];
      const b = data[q + 2];
      let s;
      if (plateData) {
        s = Math.max(
          Math.abs(r - plateData[q]),
          Math.abs(g - plateData[q + 1]),
          Math.abs(b - plateData[q + 2])
        );
      } else {
        const dr = Math.abs(r - warpedR[p]);
        const dg = Math.abs(g - warpedG[p]);
        const db = Math.abs(b - warpedB[p]);
        s = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
        if (hybrid) {
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const wr = warpedR[p];
          const wg = warpedG[p];
          const wb = warpedB[p];
          const wmx = wr > wg ? (wr > wb ? wr : wb) : (wg > wb ? wg : wb);
          const wmn = wr < wg ? (wr < wb ? wr : wb) : (wg < wb ? wg : wb);
          const chromaDelta = Math.abs((mx - mn) - (wmx - wmn));
          if (chromaDelta * 0.72 > s) s = chromaDelta * 0.72;
        }
      }
      score[p] = s;
      if ((p & 3) === 0) {
        sum += s;
        sumSq += s * s;
        samples += 1;
      }
    }

    const mean = sum / Math.max(1, samples);
    const variance = Math.max(0, sumSq / Math.max(1, samples) - mean * mean);
    const std = Math.sqrt(variance);
    const lightFactor = clamp(options.light ?? 0.8, 0, 1);
    let threshold;
    if (plateData) {
      // Plate mode: residual is dominated by sensor noise and slight resampling differences.
      // Use a low absolute threshold scaled by sensitivity and ambient light (noise rises
      // as the sensor gain increases).
      const gainPenalty = (1 - lightFactor) * 7;
      threshold = clamp(6.2 + (1 - this.sensitivity) * 6 + gainPenalty, 5.5, 20);
    } else {
      threshold = clamp((mean * 0.9 + std * 2.05 + 3) * (1.5 - this.sensitivity * 0.95), 6, 88);
    }

    const mask = this.mask;
    for (let p = 0; p < n; p++) mask[p] = score[p] > threshold ? 1 : 0;

    // Morphological closing (dilate then erode) merges wings into a body blob.
    this._dilate(mask, this.tmp, w, h);
    this._erode(this.tmp, mask, w, h);
    timing.mask = performance.now() - mark;
    mark = performance.now();

    const detections = [];
    const debugComponents = [];
    const visited = this.visited;
    visited.fill(0);
    const stack = this.stack;
    const minArea = this.minArea;
    const maxArea = this.maxArea;
    const border = this.border;
    let components = 0;
    const rejects = { area: 0, size: 0, fill: 0, aspect: 0, border: 0, faint: 0, lowConf: 0 };

    for (let start = 0; start < n; start++) {
      if (!mask[start] || visited[start]) continue;
      let sp = 0;
      stack[sp++] = start;
      visited[start] = 1;
      let area = 0;
      let minX = w, maxX = 0, minY = h, maxY = 0;
      let sumScore = 0;
      let maxScore = 0;
      let sumR = 0, sumG = 0, sumB = 0;

      while (sp > 0) {
        const p = stack[--sp];
        const x = p % w;
        const y = (p / w) | 0;
        area += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const s = score[p];
        sumScore += s;
        if (s > maxScore) maxScore = s;
        const q = p * 4;
        sumR += data[q];
        sumG += data[q + 1];
        sumB += data[q + 2];

        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;
        const ym = y > 0 ? y - 1 : 0;
        const yp = y < h - 1 ? y + 1 : h - 1;
        for (let yy = ym; yy <= yp; yy++) {
          for (let xx = xm; xx <= xp; xx++) {
            const np = yy * w + xx;
            if (mask[np] && !visited[np]) {
              visited[np] = 1;
              if (sp < stack.length) stack[sp++] = np;
            }
          }
        }
      }

      components += 1;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (debugComponents.length < 250) {
        debugComponents.push({ x: minX, y: minY, w: bw, h: bh, area, mean: +(sumScore / area).toFixed(1), max: maxScore });
      }
      if (area < minArea || area > maxArea) { rejects.area += 1; continue; }
      if (bw < 2 || bh < 2) { rejects.size += 1; continue; }
      if (bw > this.maxBlobPx || bh > this.maxBlobPx) { rejects.size += 1; continue; }
      const fill = area / (bw * bh);
      if (fill < 0.12) { rejects.fill += 1; continue; }
      const aspect = bw / bh;
      if (aspect < 0.16 || aspect > 6.2) { rejects.aspect += 1; continue; }
      if (minX <= border || minY <= border || maxX >= w - border - 1 || maxY >= h - border - 1) { rejects.border += 1; continue; }

      const meanScore = sumScore / area;
      if (meanScore < threshold + 2) { rejects.faint += 1; continue; }
      const z = clamp((meanScore - threshold) / 26, 0, 1.8);
      const conf = clamp(
        0.38 + z * 0.27 + Math.min(0.12, area / 260) + fill * 0.12 + Math.min(0.06, maxScore / 255 * 0.06),
        0.3,
        0.99
      );
      if (conf < 0.32) { rejects.lowConf += 1; continue; }

      const cx = (minX + maxX + 1) / 2;
      const cy = (minY + maxY + 1) / 2;
      const az = camera.pan + ((cx / w) - 0.5) * fovH;
      const el = camera.tilt - ((cy / h) - 0.5) * fovV;
      const wDeg = ((bw + 2) / w) * fovH;
      const hDeg = ((bh + 2) / h) * fovV;
      detections.push({
        az,
        el,
        wDeg,
        hDeg,
        sizeDeg: Math.max(wDeg, hDeg),
        conf,
        color: {
          r: sumR / area / 255,
          g: sumG / area / 255,
          b: sumB / area / 255
        },
        area,
        source: "classical"
      });
    }

    // Light non-maximum suppression for split wings.
    detections.sort((a, b) => b.conf - a.conf);
    const kept = [];
    for (const det of detections) {
      let keep = true;
      for (const other of kept) {
        const dist = Math.hypot(det.az - other.az, det.el - other.el);
        if (dist < Math.min(det.sizeDeg, other.sizeDeg) * 0.55) {
          keep = false;
          break;
        }
      }
      if (keep) kept.push(det);
    }

    // Background update, excluding foreground pixels (legacy model mode only).
    if (!plate) {
      const alpha = this.bgAlpha;
      const updateLimit = threshold * 1.15;
      for (let p = 0, q = 0; p < n; p++, q += 4) {
        if (score[p] < updateLimit) {
          const r = data[q];
          const g = data[q + 1];
          const b = data[q + 2];
          bgR[p] += (r - bgR[p]) * alpha;
          bgG[p] += (g - bgG[p]) * alpha;
          bgB[p] += (b - bgB[p]) * alpha;
        }
      }
      this.lastCam = { pan: camera.pan, tilt: camera.tilt };
    }
    this.frames += 1;
    this.lastComponents = debugComponents;

    timing.components = performance.now() - mark;
    timing.total = performance.now() - started;
    const ms = timing.total;
    this.lastStats = {
      threshold,
      components,
      accepted: kept.length,
      ms,
      calibrated: true,
      plate: Boolean(plateData),
      rejects,
      timing
    };
    this.lastDetectionCounts = kept.length;
    return { detections: kept, stats: this.lastStats };
  }

  /** 3×3 binary dilation (first half of the morphological closing). */
  _dilate(src, dst, w, h) {
    dst.fill(0);
    for (let y = 0; y < h; y++) {
      const ym = y > 0 ? y - 1 : 0;
      const yp = y < h - 1 ? y + 1 : h - 1;
      for (let x = 0; x < w; x++) {
        const xm = x > 0 ? x - 1 : 0;
        const xp = x < w - 1 ? x + 1 : w - 1;
        const i = y * w + x;
        if (src[i] ||
            src[ym * w + xm] || src[ym * w + x] || src[ym * w + xp] ||
            src[y * w + xm] || src[y * w + xp] ||
            src[yp * w + xm] || src[yp * w + x] || src[yp * w + xp]) {
          dst[i] = 1;
        }
      }
    }
  }

  /** 3×3 binary erosion (second half of the closing). */
  _erode(src, dst, w, h) {
    dst.fill(0);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (src[i] &&
            src[i - 1] && src[i + 1] &&
            src[i - w] && src[i + w] &&
            src[i - w - 1] && src[i - w + 1] &&
            src[i + w - 1] && src[i + w + 1]) {
          dst[i] = 1;
        }
      }
    }
  }

  reset() {
    this.calibrated = false;
    this.calibrating = false;
    this.progress = 0;
    this.calibrationSamples = [];
    this.calibrationIndex = 0;
    this.lastCam = null;
    this.frames = 0;
  }
}
