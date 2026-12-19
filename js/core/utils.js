export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, v) => (b === a ? 0 : (v - a) / (b - a));
export const mapRange = (v, a, b, c, d) => lerp(c, d, clamp(invLerp(a, b, v), 0, 1));
export const round = (v, digits = 0) => {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
};

/** Wrap to [-180, 180). */
export function wrapAngle(deg) {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (Object.is(a, -180) && deg > 0) a = 180;
  return a;
}

/** Shortest signed difference a -> b, in (-180, 180]. */
export function angleDelta(a, b) {
  return wrapAngle(b - a);
}

export function angularDistance(a, b) {
  return Math.abs(angleDelta(a, b));
}

export function degToRad(d) {
  return d * DEG;
}

export function radToDeg(r) {
  return r * RAD;
}

export function smoothstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

export function expApproach(current, target, rate, dt) {
  return target + (current - target) * Math.exp(-rate * dt);
}

/** Deterministic mulberry32 PRNG. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randRange(rng, lo, hi) {
  return lo + (hi - lo) * rng();
}

export function gaussian(rng, mean = 0, std = 1) {
  let u = 0;
  let v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return mean + std * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Box blur a grayscale typed array in place into a new buffer. */
export function boxBlur3(src, w, h) {
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : y;
    const yp = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : x;
      const xp = x < w - 1 ? x + 1 : x;
      out[y * w + x] =
        (src[ym * w + xm] + src[ym * w + x] + src[ym * w + xp] +
         src[y * w + xm] + src[y * w + x] + src[y * w + xp] +
         src[yp * w + xm] + src[yp * w + x] + src[yp * w + xp]) / 9;
    }
  }
  return out;
}

export function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp((sorted.length - 1) * p, 0, sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return lerp(sorted[lo], sorted[hi], idx - lo);
}

export function clamp01(v) {
  return clamp(v, 0, 1);
}

export function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

export function safeDivide(a, b, fallback = 0) {
  return b === 0 || !Number.isFinite(b) ? fallback : a / b;
}

export function nowSeconds() {
  return performance.now() / 1000;
}

export function bboxFromAngles(az, el, wDeg, hDeg) {
  return {
    x1: az - wDeg / 2,
    y1: el - hDeg / 2,
    x2: az + wDeg / 2,
    y2: el + hDeg / 2,
    w: wDeg,
    h: hDeg
  };
}

export function bboxIoU(a, b) {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, x2 - x1);
  const ih = Math.max(0, y2 - y1);
  const inter = iw * ih;
  const union = a.w * a.h + b.w * b.h - inter;
  return union <= 0 ? 0 : inter / union;
}

export function bboxCenter(b) {
  return { az: (b.x1 + b.x2) / 2, el: (b.y1 + b.y2) / 2 };
}

export function pointInRotatedEllipse(px, py, cx, cy, rx, ry, rotation) {
  const c = Math.cos(-rotation);
  const s = Math.sin(-rotation);
  const dx = px - cx;
  const dy = py - cy;
  const x = dx * c - dy * s;
  const y = dx * s + dy * c;
  return (x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1;
}

export function average(values) {
  if (!values.length) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function stddev(values) {
  if (values.length < 2) return 0;
  const mean = average(values);
  let sum = 0;
  for (const v of values) sum += (v - mean) ** 2;
  return Math.sqrt(sum / (values.length - 1));
}

export function pathKey(prefix, key) {
  return prefix ? `${prefix}.${key}` : key;
}
