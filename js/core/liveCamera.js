import { LIVE_CAMERA } from "./constants.js";
import { clamp } from "./utils.js";

/**
 * Live webcam feed for real-time detection.
 *
 * The physical webcam is static, so the existing pan-tilt loop drives a
 * *digital* crop instead of a motor: the full frame spans
 * LIVE_CAMERA.worldWidthDeg × worldHeightDeg, and a window sized by the
 * selected field of view is centred on the virtual (pan, tilt) pose. The
 * detector, tracker, controller and metrics therefore run unchanged — the
 * only difference is where the pixels come from. Frames are mirrored by
 * default, like a selfie preview, and detection coordinates are computed in
 * that same mirrored space so boxes always land on the moving object.
 */

export function livePoseLimits(fovH, fovV, worldW = LIVE_CAMERA.worldWidthDeg, worldH = LIVE_CAMERA.worldHeightDeg) {
  return {
    pan: Math.max(0, (worldW - fovH) / 2),
    tilt: Math.max(0, (worldH - fovV) / 2)
  };
}

/**
 * Source rectangle (in video pixels) for the digital pan-tilt crop, plus the
 * clamped pose actually used. Pure function so it can be unit-tested in Node.
 */
export function computeLiveCrop({
  videoWidth = 0,
  videoHeight = 0,
  pan = 0,
  tilt = 0,
  fovH = 58,
  fovV = 32.625,
  worldW = LIVE_CAMERA.worldWidthDeg,
  worldH = LIVE_CAMERA.worldHeightDeg
} = {}) {
  const vw = Math.max(1, Number(videoWidth) || 1);
  const vh = Math.max(1, Number(videoHeight) || 1);
  const limits = livePoseLimits(fovH, fovV, worldW, worldH);
  const effPan = clamp(Number(pan) || 0, -limits.pan, limits.pan);
  const effTilt = clamp(Number(tilt) || 0, -limits.tilt, limits.tilt);

  const cropW = clamp((fovH / worldW) * vw, 1, vw);
  const cropH = clamp((fovV / worldH) * vh, 1, vh);
  const cx = ((effPan / worldW) + 0.5) * vw;
  const cy = (0.5 - (effTilt / worldH)) * vh;
  const sx = clamp(cx - cropW / 2, 0, vw - cropW);
  const sy = clamp(cy - cropH / 2, 0, vh - cropH);
  return { sx, sy, sw: cropW, sh: cropH, pan: effPan, tilt: effTilt };
}

export class LiveCameraFeed {
  constructor(videoElement = null) {
    this.video = videoElement || (typeof document !== "undefined" ? document.createElement("video") : null);
    this.stream = null;
    this.mirror = LIVE_CAMERA.mirror;
    this.active = false;
    if (this.video) {
      this.video.playsInline = true;
      this.video.muted = true;
      this.video.autoplay = true;
    }
  }

  get supported() {
    return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && !!this.video;
  }

  get ready() {
    return !!(this.video && this.video.readyState >= 2 && this.video.videoWidth > 0 && this.video.videoHeight > 0);
  }

  async start(constraints = {}) {
    if (!this.video) throw new Error("Live camera video element unavailable");
    if (!this.supported) {
      const error = new Error("Webcam access is not available in this browser or context");
      error.name = "NotSupportedError";
      throw error;
    }
    if (this.active && this.stream) return this.stream;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: constraints.width ?? 1280 },
        height: { ideal: constraints.height ?? 720 },
        frameRate: { ideal: constraints.frameRate ?? 30 },
        facingMode: constraints.facingMode ?? "user"
      }
    });
    this.stream = stream;
    this.video.srcObject = stream;
    try {
      await this.video.play();
    } catch {
      // Some browsers resolve play() only once data flows; the wait below covers it.
    }
    if (!this.ready) {
      await new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error("Timed out waiting for the first camera frame")), 4000);
        const onData = () => {
          window.clearTimeout(timer);
          this.video.removeEventListener("loadeddata", onData);
          resolve();
        };
        this.video.addEventListener("loadeddata", onData, { once: true });
      }).catch((error) => {
        this.stop();
        throw error;
      });
    }
    this.active = true;
    return stream;
  }

  stop() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.video) {
      try { this.video.pause(); } catch { /* already paused */ }
      this.video.srcObject = null;
    }
    this.active = false;
  }

  /** Draw the current crop (mirrored like a selfie preview) into a 2D context. */
  draw(ctx, destW, destH, crop) {
    if (!ctx || !this.ready) return false;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    if (this.mirror) {
      ctx.translate(destW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, destW, destH);
    ctx.restore();
    return true;
  }

  state() {
    return {
      active: this.active,
      ready: this.ready,
      supported: this.supported,
      width: this.video?.videoWidth ?? 0,
      height: this.video?.videoHeight ?? 0,
      mirror: this.mirror
    };
  }
}
