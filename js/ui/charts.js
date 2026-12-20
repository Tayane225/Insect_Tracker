/*
 * charts.js — the two telemetry trend charts (panel 06).
 *
 * TrendChart redraws a scrolling window (default 20 s) of the metrics
 * history on a HiDPI canvas: centre error with its tolerance band, or
 * pan/tilt against the target bearing. Labels come from i18n.
 */
const MUTED = "rgba(196, 209, 184, 0.52)";
const GRID = "rgba(205, 222, 190, 0.1)";
const LIME = "#c8f06b";
const CYAN = "#71d6c3";
const AMBER = "#ffb25c";
const MONO = '"Cascadia Mono", "Consolas", "Courier New", monospace';

/** Round an axis maximum up to a clean 1/2/5 × 10ⁿ step. */
function niceMax(value) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const scaled = value / power;
  const step = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10;
  return step * power;
}

function rounded(value, digits = 0) {
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

/** Retina-aware scrolling chart bound to one canvas element. */
export class TrendChart {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.kind = options.kind || "error";
    this.window = options.window ?? 20;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.history = [];
    this.labels = {};
    this.lastNow = 0;
    this._resize = this._resize.bind(this);
    this._observer = new ResizeObserver(this._resize);
    this._observer.observe(canvas);
    this._resize();
  }

  _resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const w = Math.round(rect.width * this.dpr);
    const h = Math.round(rect.height * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      if (this.history.length) this.draw(this.history, this.lastNow, this.labels);
    }
  }

  setLabels(labels) {
    this.labels = labels || {};
  }

  draw(history, now, labels = this.labels) {
    this.history = history || [];
    this.lastNow = now;
    this.labels = labels;
    const ctx = this.ctx;
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (!w || !h) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this._frame(ctx, w, h);
    if (this.kind === "error") this._error(ctx, w, h);
    else this._panTilt(ctx, w, h);
  }

  _frame(ctx, w, h) {
    const pad = this._padding();
    ctx.fillStyle = "rgba(7, 12, 8, 0.38)";
    ctx.fillRect(pad.l, pad.t, w - pad.l - pad.r, h - pad.t - pad.b);
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + ((h - pad.t - pad.b) * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.l, y + 0.5);
      ctx.lineTo(w - pad.r, y + 0.5);
      ctx.stroke();
    }
    for (let i = 0; i <= 3; i++) {
      const x = pad.l + ((w - pad.l - pad.r) * i) / 3;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, pad.t);
      ctx.lineTo(x + 0.5, h - pad.b);
      ctx.stroke();
    }
    ctx.font = `9px ${MONO}`;
    ctx.fillStyle = MUTED;
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    const past = (this.labels.past ?? "−{value} s").replace("{value}", this.window);
    ctx.fillText(past, pad.l - 6, h - pad.b + 9);
    ctx.textAlign = "left";
    const nowLabel = this.labels.now ?? "now";
    ctx.fillText(nowLabel, w - pad.r - ctx.measureText(nowLabel).width, h - pad.b + 9);
    void ctx;
  }

  _padding() {
    return { l: 42, r: 16, t: 14, b: 20 };
  }

  _visible(now) {
    const start = now - this.window;
    return this.history.filter((p) => p.t >= start && p.t <= now + 0.001);
  }

  /** Centre-error series with tolerance band and out-of-tolerance markers. */
  _error(ctx, w, h) {
    const pad = this._padding();
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    const now = this.lastNow;
    const points = this._visible(now);
    const tol = (this.labels.tolerancePx ?? 72);
    let maxVal = tol * 1.55;
    for (const p of points) {
      if (Number.isFinite(p.mag)) maxVal = Math.max(maxVal, p.mag);
    }
    const maxY = niceMax(maxVal * 1.08);
    if (!points.length) {
      this._noData(ctx, w, h);
      return;
    }
    const xFor = (t) => pad.l + ((t - (now - this.window)) / this.window) * plotW;
    const yFor = (v) => pad.t + plotH - Math.min(1, Math.max(0, v / maxY)) * plotH;

    // Tolerance band.
    const tolY = yFor(tol);
    ctx.fillStyle = "rgba(255, 178, 92, 0.055)";
    ctx.fillRect(pad.l, tolY, plotW, pad.t + plotH - tolY);
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = "rgba(255, 178, 92, 0.62)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad.l, tolY + 0.5);
    ctx.lineTo(w - pad.r, tolY + 0.5);
    ctx.stroke();
    ctx.restore();
    ctx.font = `9px ${MONO}`;
    ctx.fillStyle = "rgba(255, 178, 92, 0.8)";
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(this.labels.tolerance ?? "5%", pad.l + 6, tolY - 3);

    // Area + line.
    const valid = points.filter((p) => Number.isFinite(p.mag));
    if (valid.length > 1) {
      const gradient = ctx.createLinearGradient(0, pad.t, 0, pad.t + plotH);
      gradient.addColorStop(0, "rgba(200, 240, 107, 0.28)");
      gradient.addColorStop(1, "rgba(200, 240, 107, 0.01)");
      ctx.beginPath();
      ctx.moveTo(xFor(valid[0].t), pad.t + plotH);
      for (const p of valid) ctx.lineTo(xFor(p.t), yFor(p.mag));
      ctx.lineTo(xFor(valid[valid.length - 1].t), pad.t + plotH);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();

      ctx.strokeStyle = LIME;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      valid.forEach((p, i) => {
        const x = xFor(p.t);
        const y = yFor(p.mag);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Outside-tolerance markers.
    for (const p of valid) {
      if (p.locked === false) {
        ctx.fillStyle = AMBER;
        ctx.beginPath();
        ctx.arc(xFor(p.t), yFor(p.mag), 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const last = valid[valid.length - 1];
    if (last) {
      const x = xFor(last.t);
      const y = yFor(last.mag);
      const locked = last.locked !== false;
      ctx.fillStyle = locked ? LIME : AMBER;
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = locked ? "rgba(200, 240, 107, 0.35)" : "rgba(255, 178, 92, 0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Y labels.
    ctx.font = `9px ${MONO}`;
    ctx.fillStyle = MUTED;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${rounded(maxY)}`, pad.l - 6, pad.t + 4);
    ctx.fillText(`${rounded(maxY / 2)}`, pad.l - 6, pad.t + plotH / 2);
    ctx.fillText("0", pad.l - 6, pad.t + plotH - 2);
    ctx.save();
    ctx.translate(11, pad.t + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(196, 209, 184, 0.44)";
    ctx.fillText(this.labels.unit ?? "px", 0, 0);
    ctx.restore();
  }

  /** Pan/tilt pose against the (dashed) target bearing. */
  _panTilt(ctx, w, h) {
    const pad = this._padding();
    const plotW = w - pad.l - pad.r;
    const plotH = h - pad.t - pad.b;
    const now = this.lastNow;
    const points = this._visible(now).filter(
      (p) => Number.isFinite(p.pan) && Number.isFinite(p.tilt)
    );
    if (!points.length) {
      this._noData(ctx, w, h);
      return;
    }
    let min = Infinity;
    let max = -Infinity;
    for (const p of points) {
      for (const v of [p.pan, p.tilt, p.targetPan, p.targetTilt]) {
        if (!Number.isFinite(v)) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      this._noData(ctx, w, h);
      return;
    }
    if (max - min < 8) {
      const mid = (max + min) / 2;
      min = mid - 4;
      max = mid + 4;
    }
    const span = max - min;
    min -= span * 0.12;
    max += span * 0.12;
    const xFor = (t) => pad.l + ((t - (now - this.window)) / this.window) * plotW;
    const yFor = (v) => pad.t + plotH - ((v - min) / (max - min)) * plotH;

    if (min <= 0 && max >= 0) {
      ctx.strokeStyle = "rgba(205, 222, 190, 0.18)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.l, yFor(0) + 0.5);
      ctx.lineTo(w - pad.r, yFor(0) + 0.5);
      ctx.stroke();
    }

    const drawLine = (key, color, dash = null, width = 1.5, alpha = 1) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      let started = false;
      for (const p of points) {
        const v = p[key];
        if (!Number.isFinite(v)) {
          started = false;
          continue;
        }
        const x = xFor(p.t);
        const y = yFor(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    };

    drawLine("targetPan", AMBER, [4, 4], 1, 0.55);
    drawLine("targetTilt", AMBER, [2, 5], 1, 0.38);
    drawLine("pan", LIME, null, 1.7);
    drawLine("tilt", CYAN, null, 1.5);

    const lastPoint = points[points.length - 1];
    for (const [key, color] of [["pan", LIME], ["tilt", CYAN]]) {
      const v = lastPoint[key];
      if (!Number.isFinite(v)) continue;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(xFor(lastPoint.t), yFor(v), 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.font = `9px ${MONO}`;
    ctx.fillStyle = MUTED;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(`${rounded(max)}°`, pad.l - 6, pad.t + 4);
    ctx.fillText(`${rounded((max + min) / 2)}°`, pad.l - 6, pad.t + plotH / 2);
    ctx.fillText(`${rounded(min)}°`, pad.l - 6, pad.t + plotH - 2);
    ctx.save();
    ctx.translate(11, pad.t + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(196, 209, 184, 0.44)";
    ctx.fillText(this.labels.unit ?? "°", 0, 0);
    ctx.restore();

    // Legend.
    const ly = h - 4;
    let lx = pad.l;
    const items = [
      [LIME, this.labels.pan ?? "Pan", null],
      [CYAN, this.labels.tilt ?? "Tilt", null],
      [AMBER, this.labels.target ?? "Target", [3, 3]]
    ];
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = `9px ${MONO}`;
    for (const [color, label, dash] of items) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (dash) ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 13, ly);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = MUTED;
      ctx.fillText(label, lx + 17, ly);
      lx += 22 + ctx.measureText(label).width;
    }
  }

  _noData(ctx, w, h) {
    ctx.font = `10px ${MONO}`;
    ctx.fillStyle = "rgba(196, 209, 184, 0.42)";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(this.labels.noData ?? "Waiting for telemetry", w / 2, h / 2);
  }

  /** Detach the resize observer (call when the chart is discarded). */
  destroy() {
    this._observer.disconnect();
  }
}
