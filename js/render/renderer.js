/*
 * renderer.js — all Canvas 2D painting.
 *
 * One shared scene painter feeds three targets (display sensor,
 * detector-resolution frame, background plate) so static pixels cancel
 * exactly in the detector difference. Live-camera frames skip the world
 * painter and draw the digital crop instead. Overlays (boxes, reticle,
 * HUD) are composited on the display canvas only.
 */
import { INSECT_SPECIES, LOCK_TOLERANCE_RATIO } from "../core/constants.js";
import { projectAzEl, projectBox, verticalFov } from "../core/geometry.js";
import { clamp, mulberry32, wrapAngle } from "../core/utils.js";
import { computeLiveCrop } from "../core/liveCamera.js";
import { buildWorldCanvas, drawWorldRegion } from "./background.js";

const DISPLAY_W = 1440;
const DISPLAY_H = 810;

/** Condensed UI font stack used by canvas labels. */
function font(size, weight = 600) {
  return `${weight} ${size}px Bahnschrift, "Arial Narrow", "Segoe UI", sans-serif`;
}
/** Monospace font stack for numeric HUD text. */
function mono(size, weight = 500) {
  return `${weight} ${size}px "Cascadia Mono", "Consolas", "Courier New", monospace`;
}

/** Small filled label chip; returns its size for layout chaining. */
function chip(ctx, text, x, y, options = {}) {
  const size = options.size ?? 19;
  ctx.font = options.mono === false ? font(size, 600) : mono(size, 500);
  const padX = options.padX ?? 12;
  const padY = options.padY ?? 8;
  const metrics = ctx.measureText(text);
  const w = metrics.width + padX * 2;
  const h = size + padY * 2;
  ctx.fillStyle = options.bg ?? "rgba(5, 9, 7, 0.62)";
  ctx.fillRect(x, y, w, h);
  if (options.border) {
    ctx.strokeStyle = options.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
  ctx.fillStyle = options.color ?? "#e7eadc";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + padX, y + h / 2 + 1);
  return { w, h };
}

function alignRightChip(ctx, text, right, y, options = {}) {
  const size = options.size ?? 19;
  ctx.font = options.mono === false ? font(size, 600) : mono(size, 500);
  const w = ctx.measureText(text).width + (options.padX ?? 12) * 2;
  return chip(ctx, text, right - w, y, options);
}

/** Detection/track bracket: four corners only, so the subject stays visible. */
function cornerBox(ctx, x, y, w, h, color, options = {}) {
  const length = Math.min(options.length ?? 14, w * 0.32, h * 0.32);
  const lw = options.lineWidth ?? 2;
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(x, y + length); ctx.lineTo(x, y); ctx.lineTo(x + length, y);
  ctx.moveTo(x + w - length, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + length);
  ctx.moveTo(x + w, y + h - length); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w - length, y + h);
  ctx.moveTo(x + length, y + h); ctx.lineTo(x, y + h); ctx.lineTo(x, y + h - length);
  ctx.stroke();
  if (options.fill) {
    ctx.fillStyle = options.fill;
    ctx.fillRect(x, y, w, h);
  }
}

/** Dashed circle helper (centre-lock tolerance ring). */
function dashedCircle(ctx, x, y, r, color, dash = [8, 9], width = 1.5) {
  ctx.save();
  ctx.setLineDash(dash);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

export class SimRenderer {
  constructor({ sensorCanvas, displayCanvas }) {
    this.sensorCanvas = sensorCanvas;
    this.displayCanvas = displayCanvas;
    this.sensorCtx = sensorCanvas.getContext("2d", { alpha: false });
    this.displayCtx = displayCanvas.getContext("2d", { alpha: false });
    displayCanvas.width = DISPLAY_W;
    displayCanvas.height = DISPLAY_H;
    this.worldCache = new Map();
    this.backgroundCanvas = document.createElement("canvas");
    this.backgroundCanvas.width = sensorCanvas.width;
    this.backgroundCanvas.height = sensorCanvas.height;
    this.backgroundCtx = this.backgroundCanvas.getContext("2d", { alpha: false });
    // Dedicated detector-resolution frame. Downscaling the full sensor with drawImage forces a
    // synchronous GPU readback every frame; rendering the same scene directly at the detector's
    // working resolution keeps detection on a fresh frame at a fraction of the cost.
    this.detectorCanvas = document.createElement("canvas");
    this.detectorCanvas.width = 480;
    this.detectorCanvas.height = 270;
    this.detectorCtx = this.detectorCanvas.getContext("2d", { alpha: false });
    this.detectorBackgroundCanvas = document.createElement("canvas");
    this.detectorBackgroundCanvas.width = 480;
    this.detectorBackgroundCanvas.height = 270;
    this.detectorBackgroundCtx = this.detectorBackgroundCanvas.getContext("2d", { alpha: false });
    this.noiseTiles = [];
    for (let t = 0; t < 3; t++) {
      const tile = document.createElement("canvas");
      tile.width = 512;
      tile.height = 512;
      const c = tile.getContext("2d");
      const img = c.createImageData(512, 512);
      const rng = mulberry32(100 + t * 17);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = Math.floor(rng() * 255);
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      c.putImageData(img, 0, 0);
      this.noiseTiles.push(tile);
    }
    this.noisePatterns = this.noiseTiles.map((tile, i) => ({
      pattern: this.sensorCtx.createPattern(tile, "repeat"),
      seed: i * 97
    }));
    // A 1x4 tile reproduces the scanline attenuation in a single fill instead of one
    // fillRect per scanline.
    this.scanlineTile = document.createElement("canvas");
    this.scanlineTile.width = 1;
    this.scanlineTile.height = 4;
    const scanCtx = this.scanlineTile.getContext("2d");
    scanCtx.fillStyle = "#000";
    scanCtx.fillRect(0, 0, 1, 1);
    this.scanlinePatterns = new WeakMap();
    this.labels = {};
    this.lastDisplay = { w: DISPLAY_W, h: DISPLAY_H };
  }

  setLabels(labels) {
    this.labels = labels;
  }

  setSensorSize(w, h) {
    if (this.sensorCanvas.width !== w || this.sensorCanvas.height !== h) {
      this.sensorCanvas.width = w;
      this.sensorCanvas.height = h;
      this.sensorCtx = this.sensorCanvas.getContext("2d", { alpha: false });
      this.backgroundCanvas.width = w;
      this.backgroundCanvas.height = h;
      this.backgroundCtx = this.backgroundCanvas.getContext("2d", { alpha: false });
      this.noisePatterns = this.noiseTiles.map((tile, i) => ({
        pattern: this.sensorCtx.createPattern(tile, "repeat"),
        seed: i * 97
      }));
    }
  }

  setDetectorSize(w, h) {
    if (this.detectorCanvas.width !== w || this.detectorCanvas.height !== h) {
      this.detectorCanvas.width = w;
      this.detectorCanvas.height = h;
      this.detectorCtx = this.detectorCanvas.getContext("2d", { alpha: false });
      this.detectorBackgroundCanvas.width = w;
      this.detectorBackgroundCanvas.height = h;
      this.detectorBackgroundCtx = this.detectorBackgroundCanvas.getContext("2d", { alpha: false });
    }
  }

  /**
   * Paint directly into the detector's own CPU-backed canvases. This avoids a GPU readback
   * (drawImage into the detector plus getImageData) on every frame.
   */
  setDetectorTarget(frameCanvas, frameCtx, plateCanvas, plateCtx) {
    this.detectorCanvas = frameCanvas;
    this.detectorCtx = frameCtx;
    this.detectorBackgroundCanvas = plateCanvas;
    this.detectorBackgroundCtx = plateCtx;
  }

  /**
   * Shared scene painter. The sensor, the detector frame and the background plate all go
   * through this method so static pixels cancel exactly in the difference image.
   */
  _drawFrame(ctx, sw, sh, input, subjects = true) {
    const {
      scene,
      camera,
      time = 0,
      theme,
      seed,
      fov,
      light = 1,
      ir = false,
      hideInsects = false,
      occluderTime,
      lowLight = false,
      motionBlur = false
    } = input;

    const world = this.ensureWorld(theme, seed);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    drawWorldRegion(ctx, world, camera, fov, sw, sh);

    // Ambient tint before subjects.
    if (theme === "dusk") {
      ctx.fillStyle = "rgba(255, 145, 85, 0.045)";
      ctx.fillRect(0, 0, sw, sh);
    }
    if (theme === "night") {
      ctx.fillStyle = "rgba(12, 36, 52, 0.12)";
      ctx.fillRect(0, 0, sw, sh);
    }

    if (subjects && scene) {
      if (!hideInsects) {
        const sorted = [...scene.insects].sort((a, b) => b.sizeDeg - a.sizeDeg);
        for (const insect of sorted) {
          this.drawInsect(ctx, insect, camera, fov, sw, sh, time, motionBlur);
        }
      }
      // Foreground leaves, drawn above insects. They are world-anchored and provide occlusion.
      this.drawOccluders(ctx, scene.getOccluders(occluderTime ?? time), camera, fov, sw, sh, theme, light);
    }

    // Exposure, IR look.
    const darkness = clamp(1 - light, 0, 1);
    ctx.fillStyle = `rgba(3, 7, 11, ${clamp(darkness * 0.66, 0, 0.7)})`;
    ctx.fillRect(0, 0, sw, sh);
    if (theme === "night" && !ir) {
      ctx.fillStyle = "rgba(10, 28, 46, 0.18)";
      ctx.fillRect(0, 0, sw, sh);
    }
    if (ir) {
      ctx.save();
      ctx.globalCompositeOperation = "color";
      ctx.fillStyle = "rgba(96, 220, 158, 0.92)";
      ctx.fillRect(0, 0, sw, sh);
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = "rgba(162, 255, 204, 0.075)";
      ctx.fillRect(0, 0, sw, sh);
      ctx.restore();
    } else if (light < 0.3) {
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.fillStyle = "rgba(255, 244, 214, 0.035)";
      ctx.fillRect(0, 0, sw, sh);
      ctx.restore();
    }

    // Match the sensor's scanline attenuation so it cancels in the difference image.
    ctx.save();
    ctx.globalAlpha = 0.025;
    let scan = this.scanlinePatterns.get(ctx);
    if (!scan) {
      scan = ctx.createPattern(this.scanlineTile, "repeat");
      this.scanlinePatterns.set(ctx, scan);
    }
    if (scan) {
      ctx.fillStyle = scan;
      ctx.fillRect(0, 0, sw, sh);
    } else {
      ctx.fillStyle = "#000";
      for (let y = 0; y < sh; y += 4) ctx.fillRect(0, y, sw, 1);
    }
    ctx.restore();
    ctx.restore();
  }

  /**
   * Static world plate at sensor resolution, without subjects or grain. Kept for diagnostics
   * and the non-plate background path.
   */
  renderBackground(camera, fov, theme, seed, light, ir) {
    const sw = this.sensorCanvas.width;
    const sh = this.sensorCanvas.height;
    this._drawFrame(this.backgroundCtx, sw, sh, { camera, fov, theme, seed, light, ir }, false);
    return this.backgroundCanvas;
  }

  /**
   * Static world plate at detector resolution. The detector subtracts this exactly, so static
   * flowers and texture never masquerade as moving subjects.
   */
  renderDetectorBackground(camera, fov, theme, seed, light, ir) {
    const dw = this.detectorCanvas.width;
    const dh = this.detectorCanvas.height;
    this._drawFrame(this.detectorBackgroundCtx, dw, dh, { camera, fov, theme, seed, light, ir }, false);
    return this.detectorBackgroundCanvas;
  }

  /**
   * Fresh detector-resolution scene frame, including subjects/occluders, exposure and
   * scanlines. Grain stays on the visual sensor only so the detector sees a clean downsample.
   */
  renderDetector(input) {
    const dw = this.detectorCanvas.width;
    const dh = this.detectorCanvas.height;
    this._drawFrame(this.detectorCtx, dw, dh, input, true);
    return this.detectorCanvas;
  }

  ensureWorld(theme, seed) {
    const key = `${theme}:${seed}`;
    if (!this.worldCache.has(key)) {
      if (this.worldCache.size > 2) this.worldCache.clear();
      this.worldCache.set(key, buildWorldCanvas(theme, seed));
    }
    return this.worldCache.get(key);
  }

  render(input) {
    this.renderSensor(input);
    this.renderDisplay(input);
    return this;
  }

  /**
   * Live webcam capture: draw the digital pan-tilt crop of the video into both
   * the display sensor and the detector canvas, from the same fresh frame, so
   * the detection pipeline consumes exactly what the operator sees. Returns
   * the clamped pose actually rendered (the engine adopts it as the pose).
   */
  renderLiveCamera({ video, feed = null, camera, fov }) {
    const sw = this.sensorCanvas.width;
    const sh = this.sensorCanvas.height;
    const fovV = verticalFov(fov, sw, sh);
    const vw = video?.videoWidth || 0;
    const vh = video?.videoHeight || 0;
    const crop = computeLiveCrop({
      videoWidth: vw,
      videoHeight: vh,
      pan: camera.pan,
      tilt: camera.tilt,
      fovH: fov,
      fovV
    });
    const drawInto = (ctx, w, h) => {
      ctx.fillStyle = "#050807";
      ctx.fillRect(0, 0, w, h);
      if (feed && typeof feed.draw === "function") {
        feed.draw(ctx, w, h, crop);
      } else if (video && vw > 0) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, w, h);
      }
    };
    drawInto(this.sensorCtx, sw, sh);
    this.sensorDirty = true;
    drawInto(this.detectorCtx, this.detectorCanvas.width, this.detectorCanvas.height);
    return { pan: crop.pan, tilt: crop.tilt, crop };
  }

  renderSensor(input) {
    const { time = 0, light = 1, ir = false, noiseScale = 0 } = input;
    const sw = this.sensorCanvas.width;
    const sh = this.sensorCanvas.height;
    const ctx = this.sensorCtx;

    this._drawFrame(ctx, sw, sh, input, true);

    // Sensor grain: cosmetic on the displayed sensor. The detector taps a clean
    // detector-resolution frame, like a real pipeline that denoises before detection.
    const darkness = clamp(1 - light, 0, 1);
    const grain = clamp(0.007 + darkness * 0.055 + (noiseScale ?? 0) * 0.014, 0.006, 0.11);
    ctx.save();
    const p = this.noisePatterns[0];
    if (p.pattern) {
      const ox = (Math.floor(time * 37) * 73 + p.seed) % 512;
      const oy = (Math.floor(time * 41) * 51 + p.seed * 3) % 512;
      ctx.globalAlpha = grain;
      ctx.translate(-ox, -oy);
      ctx.fillStyle = p.pattern;
      ctx.fillRect(ox, oy, sw, sh);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    }
    ctx.restore();

    // Present sensor to the display canvas.
    this.sensorDirty = true;
    return this.sensorCanvas;
  }

  renderDisplay(input) {
    const {
      camera,
      fov,
      time = 0,
      light = 1,
      ir = false,
      tracks = [],
      detections = [],
      targetId = null,
      groundTruth = [],
      showGroundTruth = false,
      showDetections = false,
      overlays = true,
      paused = false,
      calibration = false,
      calibrationProgress = 0,
      controlState = "searching",
      metrics = {},
      fps = 30,
      recording = false,
      caption = null,
      lowLight = false,
      liveCamera = false,
      sensorLabel = ""
    } = input;
    const dctx = this.displayCtx;
    dctx.imageSmoothingEnabled = true;
    dctx.drawImage(this.sensorCanvas, 0, 0, DISPLAY_W, DISPLAY_H);
    const dw = DISPLAY_W;
    const dh = DISPLAY_H;
    const displayFov = fov;
    const tolPx = Math.max(28, dw * LOCK_TOLERANCE_RATIO);

    const targetTrack = targetId !== null ? tracks.find((t) => t.id === targetId) : null;

    if (overlays) {
      this.drawGrid(dctx, dw, dh, tolPx);
      this.drawBearingTape(dctx, dw, camera, displayFov);
    }

    if (showDetections) {
      for (const det of detections) {
        const p = projectAzEl(det.az, det.el, camera, displayFov, dw, dh);
        if (p.x < 0 || p.x > dw || p.y < 0 || p.y > dh) continue;
        dctx.strokeStyle = "rgba(113, 214, 195, 0.55)";
        dctx.lineWidth = 1.4;
        dctx.beginPath();
        dctx.moveTo(p.x - 5, p.y);
        dctx.lineTo(p.x + 5, p.y);
        dctx.moveTo(p.x, p.y - 5);
        dctx.lineTo(p.x, p.y + 5);
        dctx.stroke();
      }
    }

    if (showGroundTruth && groundTruth) {
      for (const gt of groundTruth) {
        const b = projectBox(gt.az, gt.el, gt.wDeg, gt.hDeg, camera, displayFov, dw, dh);
        if (b.x + b.w < 0 || b.x > dw || b.y + b.h < 0 || b.y > dh) continue;
        dctx.save();
        dctx.setLineDash([6, 7]);
        dctx.strokeStyle = gt.occluded ? "rgba(255, 255, 255, 0.24)" : "rgba(235, 238, 221, 0.55)";
        dctx.lineWidth = 1.2;
        dctx.strokeRect(b.x, b.y, b.w, b.h);
        dctx.restore();
        dctx.font = mono(15, 500);
        dctx.fillStyle = "rgba(235, 238, 221, 0.62)";
        dctx.textAlign = "left";
        dctx.fillText(`GT ${String(gt.id).padStart(2, "0")}${gt.occluded ? " · " + this.labels.occ : ""}`, b.x + 2, b.y - 7);
      }
    }

    if (overlays) {
      const cx = dw / 2;
      const cy = dh / 2;
      dashedCircle(dctx, cx, cy, tolPx, "rgba(226, 235, 205, 0.3)", [7, 11], 1.3);
      dctx.strokeStyle = "rgba(230, 236, 214, 0.48)";
      dctx.lineWidth = 1.4;
      dctx.beginPath();
      dctx.moveTo(cx - 18, cy); dctx.lineTo(cx - 5, cy);
      dctx.moveTo(cx + 5, cy); dctx.lineTo(cx + 18, cy);
      dctx.moveTo(cx, cy - 18); dctx.lineTo(cx, cy - 5);
      dctx.moveTo(cx, cy + 5); dctx.lineTo(cx, cy + 18);
      dctx.stroke();
      dctx.fillStyle = "rgba(230, 236, 214, 0.7)";
      dctx.beginPath();
      dctx.arc(cx, cy, 2, 0, Math.PI * 2);
      dctx.fill();
      dctx.font = mono(13, 500);
      dctx.fillStyle = "rgba(226, 235, 205, 0.52)";
      dctx.textAlign = "left";
      dctx.fillText(this.labels.tolerance, cx + tolPx + 8, cy + 4);
    }

    for (const track of tracks) {
      if (track.id === targetId) continue;
      const isTentative = !track.confirmed;
      this.drawTrack(dctx, track, camera, displayFov, dw, dh, {
        color: isTentative ? "rgba(113, 214, 195, 0.4)" : "rgba(113, 214, 195, 0.78)",
        labelColor: "rgba(186, 240, 226, 0.9)",
        target: false,
        labels: this.labels,
        isTentative
      });
    }

    if (targetTrack) {
      const p = projectAzEl(targetTrack.az, targetTrack.el, camera, displayFov, dw, dh);
      if (p.x > -80 && p.x < dw + 80 && p.y > -80 && p.y < dh + 80) {
        dctx.save();
        dctx.setLineDash([4, 7]);
        dctx.strokeStyle = "rgba(255, 178, 92, 0.55)";
        dctx.lineWidth = 1.2;
        dctx.beginPath();
        dctx.moveTo(p.x, p.y);
        dctx.lineTo(dw / 2, dh / 2);
        dctx.stroke();
        dctx.restore();
      }
      this.drawTrack(dctx, targetTrack, camera, displayFov, dw, dh, {
        color: "rgba(255, 178, 92, 0.98)",
        labelColor: "#ffcf95",
        target: true,
        labels: this.labels,
        isTentative: false
      });
      this.drawTrackTrail(dctx, targetTrack, camera, displayFov, dw, dh);

      const errX = projectAzEl(targetTrack.az, targetTrack.el, camera, displayFov, dw, dh).x - dw / 2;
      const errY = projectAzEl(targetTrack.az, targetTrack.el, camera, displayFov, dw, dh).y - dh / 2;
      if (overlays) {
        dctx.font = mono(16, 500);
        dctx.fillStyle = "rgba(255, 207, 149, 0.86)";
        dctx.textAlign = "right";
        dctx.fillText(`${this.labels.err} ${Math.abs(errX).toFixed(0)} / ${Math.abs(errY).toFixed(0)} px`, dw - 26, dh - 62);
      }
    }

    if (overlays) {
      this.drawHud(dctx, {
        dw, dh, camera, fov, light, ir, fps, metrics, controlState, sensorLabel, targetTrack,
        recording, lowLight, liveCamera
      });
    }

    if (calibration) {
      this.drawCalibration(dctx, dw, dh, calibrationProgress);
    } else if (paused) {
      this.drawCenteredStatus(dctx, dw, dh, this.labels.paused, this.labels.pausedDetail, "rgba(232,236,218,0.9)");
    } else if (controlState === "searching" && !targetTrack) {
      this.drawSearch(dctx, dw, dh, time);
    }

    if (caption) {
      this.drawCaption(dctx, dw, dh, caption);
    }
    if (recording) {
      dctx.fillStyle = "rgba(255, 92, 73, 0.95)";
      dctx.beginPath();
      dctx.arc(dw - 42, 40, 7, 0, Math.PI * 2);
      dctx.fill();
      dctx.font = mono(17, 600);
      dctx.fillStyle = "rgba(255, 225, 218, 0.95)";
      dctx.textAlign = "right";
      dctx.fillText(this.labels.rec, dw - 58, 47);
    }
    dctx.textAlign = "left";
    dctx.textBaseline = "alphabetic";
    return { targetTrack };
  }

  /** Paint one insect: flapping wings, body markings and motion-blur ghosts. */
  drawInsect(ctx, insect, camera, fov, sw, sh, time, motionBlur) {
    const p = projectAzEl(insect.az, insect.el, camera, fov, sw, sh);
    const margin = 40;
    if (p.x < -margin || p.x > sw + margin || p.y < -margin || p.y > sh + margin) return;
    const species = INSECT_SPECIES[insect.species] || insect.speciesDef;
    const pxPerDeg = sw / fov;
    const s = Math.max(4, insect.sizeDeg * pxPerDeg);
    const angle = Math.atan2(-insect.vel * pxPerDeg, insect.vaz * pxPerDeg || 0.0001);
    const flap = 0.35 + 0.65 * Math.abs(Math.sin(insect.wingPhase));
    const blur = motionBlur ? 0.0028 : 0.0012;
    const vx = insect.vaz * pxPerDeg * blur;
    const vy = -insect.vel * pxPerDeg * blur;

    ctx.save();
    ctx.translate(p.x, p.y);
    if (motionBlur) {
      for (let g = 2; g >= 1; g--) {
        ctx.save();
        ctx.translate(-vx * g * 0.7, -vy * g * 0.7);
        ctx.rotate(angle);
        ctx.globalAlpha = 0.07 * g;
        ctx.fillStyle = species.wing;
        ctx.beginPath();
        ctx.ellipse(-s * 0.08, 0, s * 0.68, s * 0.26, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.rotate(angle);
    ctx.globalAlpha = 1;

    const wingAngle = (0.55 + 0.45 * flap) * 0.85;
    ctx.fillStyle = species.wing;
    ctx.strokeStyle = "rgba(20, 20, 15, 0.25)";
    ctx.lineWidth = Math.max(0.5, s * 0.02);
    if (insect.species === "butterfly" || insect.species === "moth") {
      const wingW = s * (insect.species === "butterfly" ? 0.78 : 0.65);
      const wingH = s * (insect.species === "butterfly" ? 0.56 : 0.42);
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.rotate(side * wingAngle * 0.32);
        ctx.beginPath();
        ctx.ellipse(-s * 0.12, side * s * 0.18, wingW, wingH * flap + s * 0.1, side * 0.22, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    } else {
      for (const side of [-1, 1]) {
        ctx.save();
        ctx.rotate(side * (0.55 + 0.25 * flap));
        ctx.beginPath();
        ctx.ellipse(-s * 0.06, side * s * 0.24, s * 0.52, s * 0.18, side * 0.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    // Body.
    ctx.fillStyle = species.color;
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.56, s * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(15, 17, 10, 0.45)";
    ctx.lineWidth = Math.max(0.5, s * 0.03);
    ctx.stroke();

    if (insect.species === "bee" || insect.species === "syrphid") {
      ctx.fillStyle = species.accent;
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.ellipse(i * s * 0.2 - s * 0.02, 0, s * 0.045, s * 0.19, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (insect.species === "fly") {
      ctx.fillStyle = "rgba(200, 40, 30, 0.8)";
      ctx.beginPath();
      ctx.arc(s * 0.23, 0, s * 0.11, 0, Math.PI * 2);
      ctx.fill();
    }
    // Head and specular highlight.
    ctx.fillStyle = species.accent;
    ctx.beginPath();
    ctx.arc(s * 0.48, 0, s * 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 255, 245, 0.7)";
    ctx.beginPath();
    ctx.arc(s * 0.4, -s * 0.07, s * 0.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** Foreground leaf clusters, drawn above insects so they truly occlude. */
  drawOccluders(ctx, occluders, camera, fov, sw, sh, theme, light) {
    if (!occluders.length) return;
    const fovV = verticalFov(fov, sw, sh);
    ctx.save();
    for (const o of occluders) {
      const p = projectAzEl(o.drawAz, o.drawEl, camera, fov, sw, sh);
      const w = (o.rx / fov) * sw * 2;
      const h = (o.ry / fovV) * sh * 2;
      if (p.x + w < 0 || p.x - w > sw || p.y + h < 0 || p.y - h > sh) continue;
      const hue = theme === "night" ? 125 : 88 + o.hue * 34;
      const sat = theme === "night" ? 18 : 28 + o.hue * 18;
      const lum = theme === "night" ? 6 : 9 + o.hue * 8 + light * 4;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(o.drawRotation);
      for (let leaf = 0; leaf < o.leaves; leaf++) {
        const off = (leaf - (o.leaves - 1) / 2) * w * 0.45;
        ctx.fillStyle = `hsl(${hue} ${sat}% ${lum}%)`;
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.ellipse(off, Math.abs(off) * 0.15, w * 0.52, h * 0.52, -0.25, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `hsla(${hue + 12} ${sat + 10}% ${lum + 12}%, 0.4)`;
        ctx.lineWidth = Math.max(1, w * 0.012);
        ctx.beginPath();
        ctx.moveTo(off - w * 0.36, 0);
        ctx.quadraticCurveTo(off, -h * 0.12, off + w * 0.36, 0);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** Thirds grid, frame marks and sensor corners drawn under the overlays. */
  drawGrid(ctx, dw, dh, tolPx) {
    ctx.save();
    ctx.strokeStyle = "rgba(209, 225, 194, 0.07)";
    ctx.lineWidth = 1;
    for (let i = 1; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo((dw * i) / 3, 0);
      ctx.lineTo((dw * i) / 3, dh);
      ctx.moveTo(0, (dh * i) / 3);
      ctx.lineTo(dw, (dh * i) / 3);
      ctx.stroke();
    }
    ctx.restore();

    // Frame marks and sensor corners.
    ctx.save();
    ctx.strokeStyle = "rgba(231, 238, 216, 0.38)";
    ctx.lineWidth = 2;
    const m = 22;
    const len = 28;
    ctx.beginPath();
    ctx.moveTo(m, m + len); ctx.lineTo(m, m); ctx.lineTo(m + len, m);
    ctx.moveTo(dw - m - len, m); ctx.lineTo(dw - m, m); ctx.lineTo(dw - m, m + len);
    ctx.moveTo(dw - m, dh - m - len); ctx.lineTo(dw - m, dh - m); ctx.lineTo(dw - m - len, dh - m);
    ctx.moveTo(m + len, dh - m); ctx.lineTo(m, dh - m); ctx.lineTo(m, dh - m - len);
    ctx.stroke();
    ctx.restore();
    void tolPx;
  }

  /** Heading tape at the top of the viewport, centred on the camera pan. */
  drawBearingTape(ctx, dw, camera, fov) {
    ctx.save();
    ctx.globalAlpha = 0.58;
    ctx.strokeStyle = "rgba(219, 232, 205, 0.55)";
    ctx.fillStyle = "rgba(219, 232, 205, 0.7)";
    ctx.lineWidth = 1;
    const x0 = dw * 0.31;
    const x1 = dw * 0.69;
    const y = 58;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
    for (let deg = -24; deg <= 24; deg += 4) {
      const x = dw / 2 + (deg / fov) * dw;
      if (x < x0 || x > x1) continue;
      const major = deg % 8 === 0;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - (major ? 8 : 4));
      ctx.stroke();
      if (major) {
        ctx.font = mono(12, 500);
        ctx.textAlign = "center";
        ctx.fillText(`${Math.round(camera.pan + deg)}`, x, y - 12);
      }
    }
    ctx.beginPath();
    ctx.moveTo(dw / 2, y - 16);
    ctx.lineTo(dw / 2 - 4, y - 24);
    ctx.lineTo(dw / 2 + 4, y - 24);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /** Corner brackets plus ID/confidence label for one track. */
  drawTrack(ctx, track, camera, fov, dw, dh, options) {
    const b = projectBox(track.az, track.el, Math.max(0.15, track.wDeg), Math.max(0.15, track.hDeg), camera, fov, dw, dh);
    if (b.x + b.w < -10 || b.x > dw + 10 || b.y + b.h < -10 || b.y > dh + 10) return;
    const x = b.x - 4;
    const y = b.y - 4;
    const w = Math.max(12, b.w + 8);
    const h = Math.max(12, b.h + 8);
    cornerBox(ctx, x, y, w, h, options.color, {
      length: options.target ? 18 : 12,
      lineWidth: options.target ? 2.4 : 1.4,
      fill: options.target ? "rgba(255, 171, 77, 0.055)" : null
    });
    const label = options.target
      ? `${options.labels.tgt} ${String(track.id).padStart(2, "0")}  ${Math.round((track.confidence ?? 0) * 100)}%`
      : `T${String(track.id).padStart(2, "0")}  ${Math.round((track.confidence ?? 0) * 100)}%`;
    ctx.font = mono(options.target ? 17 : 14, 500);
    const tw = ctx.measureText(label).width + 14;
    const th = options.target ? 26 : 21;
    ctx.fillStyle = options.target ? "rgba(60, 36, 12, 0.86)" : "rgba(8, 25, 23, 0.78)";
    ctx.fillRect(x, y - th, tw, th);
    ctx.fillStyle = options.labelColor;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + 7, y - th / 2 + 1);
    if (options.target) {
      const p = projectAzEl(track.az, track.el, camera, fov, dw, dh);
      ctx.strokeStyle = options.color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 9);
      ctx.lineTo(p.x + 9, p.y);
      ctx.lineTo(p.x, p.y + 9);
      ctx.lineTo(p.x - 9, p.y);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = "rgba(255, 178, 92, 0.9)";
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  /** Fading polyline of the selected track's recent positions. */
  drawTrackTrail(ctx, track, camera, fov, dw, dh) {
    if (!track.trail || track.trail.length < 2) return;
    ctx.save();
    ctx.lineWidth = 2;
    const n = track.trail.length;
    for (let i = 1; i < n; i++) {
      const a = projectAzEl(track.trail[i - 1].az, track.trail[i - 1].el, camera, fov, dw, dh);
      const b = projectAzEl(track.trail[i].az, track.trail[i].el, camera, fov, dw, dh);
      const alpha = (i / n) * 0.48;
      ctx.strokeStyle = `rgba(255, 178, 92, ${alpha})`;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Heads-up strip: sensor label, light/source, pose, latency and state. */
  drawHud(ctx, data) {
    const { dw, dh, camera, fov, light, ir, fps, metrics, controlState, sensorLabel, targetTrack, lowLight, liveCamera } = data;
    ctx.textBaseline = "middle";

    const topLeft = `${this.labels.cam} · ${sensorLabel} · ${Math.round(fps)} ${this.labels.fps}`;
    chip(ctx, topLeft, 26, 26, { color: "rgba(225, 235, 210, 0.88)", size: 16 });

    if (liveCamera) {
      // Real webcam: no simulated light/exposure to report — show the source instead.
      alignRightChip(ctx, this.labels.liveCam || "LIVE CAM", dw - 26, 26, {
        color: "#ffd29a",
        size: 16,
        border: "rgba(255, 178, 92, 0.4)"
      });
    } else {
      const lux = Math.round((light ** 2.4) * 20000);
      const gain = Math.round(100 + (1 - light) * 3100);
      const topRight = `${this.labels.lux} ${lux} lx  ·  ISO ${gain}${ir ? "  ·  IR" : ""}`;
      alignRightChip(ctx, topRight, dw - 26, 26, {
        color: lowLight ? "#ffd29a" : "rgba(225, 235, 210, 0.88)",
        size: 16,
        border: lowLight ? "rgba(255, 178, 92, 0.4)" : null
      });
    }

    const panTilt = `${this.labels.pan} ${camera.pan >= 0 ? "+" : ""}${camera.pan.toFixed(1)}°   ${this.labels.tilt} ${camera.tilt >= 0 ? "+" : ""}${camera.tilt.toFixed(1)}°   FOV ${fov.toFixed(0)}°`;
    chip(ctx, panTilt, 26, dh - 58, { color: "rgba(213, 227, 203, 0.82)", size: 16 });

    if (metrics) {
      const loop = metrics.latency?.loop ?? 0;
      const err = metrics.control?.rmse ?? 0;
      const right = `${this.labels.latency} ${loop.toFixed(1)} ms  ·  ${this.labels.rmse} ${err.toFixed(1)} px`;
      alignRightChip(ctx, right, dw - 26, dh - 58, { color: "rgba(213, 227, 203, 0.82)", size: 16 });
    }

    const stateKey = controlState || "searching";
    const stateLabel = this.labels.states?.[stateKey] || stateKey.toUpperCase();
    const stateColor =
      stateKey === "tracking" ? "#c8f06b" :
      stateKey === "coasting" ? "#ffd28a" :
      stateKey === "acquiring" ? "#8bdac8" :
      stateKey === "searching" ? "#c7b6e6" : "#dfe3d5";
    const chipW = Math.max(150, ctx.measureText(stateLabel).width + 84);
    ctx.font = mono(16, 500);
    const labelW = ctx.measureText(stateLabel).width;
    const x = dw / 2 - (chipW + 38) / 2;
    ctx.fillStyle = "rgba(5, 10, 7, 0.72)";
    ctx.fillRect(x, dh - 61, chipW + 38, 34);
    ctx.fillStyle = stateColor;
    ctx.beginPath();
    ctx.arc(x + 18, dh - 44, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(224, 234, 212, 0.8)";
    ctx.textAlign = "left";
    ctx.fillText(this.labels.state, x + 31, dh - 43);
    ctx.fillStyle = stateColor;
    ctx.font = mono(16, 600);
    ctx.fillText(stateLabel, x + 31 + ctx.measureText(this.labels.state + " ").width + 8, dh - 43);
    void labelW;
    void chipW;

    if (targetTrack) {
      ctx.font = mono(15, 500);
      ctx.fillStyle = "rgba(255, 207, 149, 0.82)";
      ctx.textAlign = "left";
      ctx.fillText(`${this.labels.target} ${String(targetTrack.id).padStart(2, "0")} · ${targetTrack.timeSinceSeen < 0.14 ? this.labels.locked : this.labels.coasting}`, 26, 92);
    }
    if (lowLight && !ir) {
      ctx.font = mono(14, 500);
      ctx.fillStyle = "rgba(255, 196, 133, 0.8)";
      ctx.textAlign = "right";
      ctx.fillText(this.labels.lowLight, dw - 26, 92);
    }
  }

  /** Full-screen calibration overlay with a scanning line and progress bar. */
  drawCalibration(ctx, dw, dh, progress) {
    const p = clamp(progress, 0, 1);
    ctx.fillStyle = "rgba(4, 8, 6, 0.72)";
    ctx.fillRect(0, 0, dw, dh);
    ctx.strokeStyle = "rgba(200, 240, 107, 0.45)";
    ctx.lineWidth = 1.4;
    const y = dh / 2 - 60 + Math.sin(performance.now() / 260) * (dh * 0.24);
    ctx.beginPath();
    ctx.moveTo(dw * 0.2, y);
    ctx.lineTo(dw * 0.8, y);
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.fillStyle = "#d9eea8";
    ctx.font = font(42, 600);
    ctx.fillText(this.labels.calibrating, dw / 2, dh / 2 - 20);
    ctx.font = mono(20, 500);
    ctx.fillStyle = "rgba(219, 232, 203, 0.7)";
    ctx.fillText(this.labels.calibratingDetail, dw / 2, dh / 2 + 26);

    const barW = Math.min(460, dw * 0.34);
    const barX = dw / 2 - barW / 2;
    const barY = dh / 2 + 72;
    ctx.strokeStyle = "rgba(215, 235, 195, 0.35)";
    ctx.strokeRect(barX, barY, barW, 6);
    ctx.fillStyle = "rgba(200, 240, 107, 0.9)";
    ctx.fillRect(barX, barY, barW * p, 6);
    ctx.font = mono(16, 500);
    ctx.fillStyle = "rgba(219, 232, 203, 0.72)";
    ctx.fillText(`${Math.round(p * 100)}%`, dw / 2, barY + 30);
  }

  /** Rotating dashed ring shown while the controller sweeps for a target. */
  drawSearch(ctx, dw, dh, time) {
    ctx.save();
    ctx.translate(dw / 2, dh / 2);
    ctx.rotate(time * 0.8);
    ctx.strokeStyle = "rgba(199, 182, 230, 0.25)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 12]);
    ctx.beginPath();
    ctx.arc(0, 0, Math.min(dw, dh) * 0.22, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    ctx.font = mono(18, 500);
    ctx.fillStyle = "rgba(210, 198, 235, 0.78)";
    ctx.textAlign = "center";
    ctx.fillText(this.labels.searching, dw / 2, dh / 2 + Math.min(dw, dh) * 0.22 + 32);
    ctx.font = mono(14, 500);
    ctx.fillStyle = "rgba(210, 198, 235, 0.48)";
    ctx.fillText(this.labels.searchingDetail, dw / 2, dh / 2 + Math.min(dw, dh) * 0.22 + 54);
  }

  /** Centred title/detail message (e.g. the paused overlay). */
  drawCenteredStatus(ctx, dw, dh, title, detail, color) {
    ctx.fillStyle = "rgba(4, 8, 6, 0.28)";
    ctx.fillRect(0, 0, dw, dh);
    ctx.textAlign = "center";
    ctx.font = font(38, 600);
    ctx.fillStyle = color;
    ctx.fillText(title, dw / 2, dh / 2 - 10);
    ctx.font = mono(17, 500);
    ctx.fillStyle = "rgba(215, 225, 203, 0.6)";
    ctx.fillText(detail, dw / 2, dh / 2 + 28);
  }

  /** Lower-left caption card (used by recordings/demos). */
  drawCaption(ctx, dw, dh, caption) {
    const x = 70;
    const w = Math.min(700, dw - 140);
    const y = dh - 190;
    ctx.fillStyle = "rgba(5, 11, 7, 0.78)";
    ctx.fillRect(x, y, w, 92);
    ctx.fillStyle = "#c8f06b";
    ctx.fillRect(x, y, 3, 92);
    ctx.textAlign = "left";
    ctx.font = mono(14, 600);
    ctx.fillStyle = "rgba(200, 240, 107, 0.8)";
    ctx.fillText(caption.kicker || "", x + 22, y + 25);
    ctx.font = font(28, 600);
    ctx.fillStyle = "#e9edda";
    ctx.fillText(caption.title || "", x + 22, y + 52);
    ctx.font = mono(14, 500);
    ctx.fillStyle = "rgba(220, 230, 206, 0.68)";
    ctx.fillText(caption.detail || "", x + 22, y + 76);
  }
}

export { DISPLAY_W, DISPLAY_H };
