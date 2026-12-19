import { TRACKER_DEFAULTS } from "./constants.js";
import { KalmanFilter } from "./kalman.js";
import { hungarian } from "./hungarian.js";
import { angleDelta, clamp, sigmoid } from "./utils.js";

let nextTrackId = 1;

export function resetTrackIdCounter(value = 1) {
  nextTrackId = value;
}

function colorDistance(a, b) {
  if (!a || !b) return 0;
  const dr = (a.r ?? 0) - (b.r ?? 0);
  const dg = (a.g ?? 0) - (b.g ?? 0);
  const db = (a.b ?? 0) - (b.b ?? 0);
  return Math.sqrt(dr * dr + dg * dg + db * db) / 1.732;
}

export class Track {
  constructor(detection, time, options) {
    this.id = nextTrackId++;
    this.kf = new KalmanFilter({
      positionNoise: 1.2,
      velocityNoise: 9,
      processNoise: options.processNoise
    });
    this.kf.init(detection.az, detection.el, 0, 0);
    this.kf.setMeasurementNoise(Math.max(0.03, detection.sizeDeg * 0.12));
    this.minHits = options.minHits ?? 1;
    this.confirmed = options.minHits <= 1;
    this.hits = 1;
    this.misses = 0;
    this.age = 1;
    this.createdAt = time;
    this.lastUpdate = time;
    this.lastSeen = time;
    this.sizeDeg = detection.sizeDeg ?? detection.wDeg ?? 0.6;
    this.wDeg = detection.wDeg ?? this.sizeDeg * 1.18;
    this.hDeg = detection.hDeg ?? this.sizeDeg * 0.94;
    this.confidence = detection.conf ?? 0.5;
    this.color = detection.color ? { ...detection.color } : null;
    this.trail = [{ az: detection.az, el: detection.el, t: time }];
    this.lastDetections = 1;
    this.gtId = null;
    this.appearanceMatches = 0;
  }

  predictTo(time) {
    const dt = Math.max(0, time - this.lastUpdate);
    if (dt > 1e-6) {
      this.kf.predict(dt);
      this.lastUpdate = time;
    }
    this.age = time - this.createdAt;
    return this;
  }

  applyDetection(detection, time) {
    this.kf.update(detection.az, detection.el, Math.max(0.03, (detection.sizeDeg ?? this.sizeDeg) * 0.1));
    this.hits += 1;
    this.misses = 0;
    this.lastSeen = time;
    this.confidence = this.confidence * 0.65 + (detection.conf ?? this.confidence) * 0.35;
    const size = detection.sizeDeg ?? detection.hDeg ?? this.sizeDeg;
    this.sizeDeg = this.sizeDeg * 0.7 + size * 0.3;
    this.wDeg = this.wDeg * 0.7 + (detection.wDeg ?? this.wDeg) * 0.3;
    this.hDeg = this.hDeg * 0.7 + (detection.hDeg ?? this.hDeg) * 0.3;
    if (detection.color) {
      if (!this.color) this.color = { ...detection.color };
      else {
        this.color.r = this.color.r * 0.8 + detection.color.r * 0.2;
        this.color.g = this.color.g * 0.8 + detection.color.g * 0.2;
        this.color.b = this.color.b * 0.8 + detection.color.b * 0.2;
      }
    }
    this.trail.push({ az: detection.az, el: detection.el, t: time });
    if (this.trail.length > 80) this.trail.shift();
    this.lastDetections += 1;
    if (this.hits >= (this.minHits ?? 1)) this.confirmed = true;
    return this;
  }

  markMissed(dt) {
    this.misses += 1;
    this.lastDetections = 0;
    void dt;
  }

  get az() { return this.kf.az; }
  get el() { return this.kf.el; }
  get vaz() { return this.kf.vaz; }
  get vel() { return this.kf.vel; }

  positionAt(dt = 0) {
    const p = this.kf.predicted(dt);
    return { az: p.az, el: p.el };
  }

  timeSinceSeen(time) {
    return Math.max(0, time - this.lastSeen);
  }

  snapshot(time) {
    return {
      id: this.id,
      az: this.kf.az,
      el: this.kf.el,
      vaz: this.kf.vaz,
      vel: this.kf.vel,
      sizeDeg: this.sizeDeg,
      wDeg: this.wDeg,
      hDeg: this.hDeg,
      confidence: this.confidence,
      color: this.color,
      confirmed: this.confirmed,
      hits: this.hits,
      misses: this.misses,
      age: this.age,
      timeSinceSeen: this.timeSinceSeen(time),
      trail: this.trail,
      lastSeen: this.lastSeen
    };
  }
}

export class SortTracker {
  constructor(options = {}) {
    this.gateDeg = options.gateDeg ?? TRACKER_DEFAULTS.gateDeg;
    this.maxAge = options.maxAge ?? TRACKER_DEFAULTS.maxAge;
    this.minHits = options.minHits ?? TRACKER_DEFAULTS.minHits;
    this.processNoise = options.processNoise ?? TRACKER_DEFAULTS.processNoise;
    this.maxTracks = options.maxTracks ?? TRACKER_DEFAULTS.maxTracks;
    this.colorWeight = options.colorWeight ?? TRACKER_DEFAULTS.colorWeight;
    this.sizeWeight = options.sizeWeight ?? TRACKER_DEFAULTS.sizeWeight;
    this.tracks = [];
    this.idSwitches = 0;
    this.totalConfirmed = 0;
  }

  configure(options = {}) {
    for (const key of ["gateDeg", "maxAge", "minHits", "processNoise", "maxTracks", "colorWeight", "sizeWeight"]) {
      if (options[key] !== undefined) this[key] = options[key];
    }
    for (const track of this.tracks) {
      track.minHits = this.minHits;
      if (track.hits >= this.minHits) track.confirmed = true;
    }
  }

  reset() {
    this.tracks = [];
    this.idSwitches = 0;
    this.totalConfirmed = 0;
  }

  get confirmedTracks() {
    return this.tracks.filter((t) => t.confirmed);
  }

  trackById(id) {
    return this.tracks.find((t) => t.id === id) || null;
  }

  update(detections, time) {
    const dets = (detections || []).filter(
      (d) => Number.isFinite(d.az) && Number.isFinite(d.el) && (d.conf ?? 0.25) >= 0.22
    );

    for (const track of this.tracks) {
      track.predictTo(time);
      track.markMissed(time - track.lastUpdate);
    }

    const matched = new Set();
    if (this.tracks.length && dets.length) {
      const cost = [];
      for (const track of this.tracks) {
        const row = [];
        for (const det of dets) {
          const dx = angleDelta(track.az, det.az);
          const dy = det.el - track.el;
          const dist = Math.hypot(dx, dy);
          const gate = this.gateDeg + Math.min(5, track.timeSinceSeen(time) * 4.5);
          if (dist > gate) {
            row.push(1e6);
            continue;
          }
          const sizeRef = Math.max(0.25, (track.sizeDeg + (det.sizeDeg ?? 0.5)) * 0.5);
          const normDist = dist / sizeRef;
          const sizePenalty = Math.abs(Math.log(Math.max(0.15, track.sizeDeg) / Math.max(0.15, det.sizeDeg ?? 0.5)));
          const cPenalty = colorDistance(track.color, det.color);
          row.push(normDist * 0.62 + sizePenalty * this.sizeWeight + cPenalty * this.colorWeight);
        }
        cost.push(row);
      }
      const { assignment } = hungarian(cost);
      for (let i = 0; i < this.tracks.length; i++) {
        const j = assignment[i];
        if (j >= 0 && cost[i][j] < 1e5) {
          this.tracks[i].applyDetection(dets[j], time);
          matched.add(j);
        }
      }
    }

    for (let j = 0; j < dets.length; j++) {
      if (matched.has(j)) continue;
      if (this.tracks.length >= this.maxTracks) {
        const oldestTentative = this.tracks
          .filter((t) => !t.confirmed)
          .sort((a, b) => a.hits - b.hits)[0];
        if (oldestTentative) this.tracks = this.tracks.filter((t) => t !== oldestTentative);
      }
      const track = new Track(dets[j], time, { minHits: this.minHits, processNoise: this.processNoise });
      this.tracks.push(track);
      matched.add(j);
    }

    for (const track of this.tracks) {
      if (track.confirmed) track.confirmedAge = time - track.createdAt;
    }

    const before = this.confirmedTracks.length;
    this.tracks = this.tracks.filter((track) => {
      const since = track.timeSinceSeen(time);
      if (track.confirmed) return since <= this.maxAge;
      return since <= Math.min(0.55, this.maxAge);
    });
    const after = this.confirmedTracks.length;
    if (after > before) this.totalConfirmed += after - before;

    return this.confirmedTracks.map((t) => t.snapshot(time));
  }

  selectTarget(policy = "confidence", camera = { pan: 0, tilt: 0 }, currentId = null, manualId = null) {
    const confirmed = this.confirmedTracks;
    if (manualId !== null) {
      const manual = confirmed.find((t) => t.id === manualId);
      return manual || null;
    }
    if (currentId !== null) {
      const current = confirmed.find((t) => t.id === currentId);
      if (current) return current;
    }
    if (!confirmed.length) return null;
    if (policy === "manual") return null;

    if (policy === "centre") {
      return [...confirmed].sort((a, b) => {
        const da = Math.hypot(angleDelta(camera.pan, a.az), a.el - camera.tilt);
        const db = Math.hypot(angleDelta(camera.pan, b.az), b.el - camera.tilt);
        return da - db;
      })[0];
    }
    if (policy === "largest") {
      return [...confirmed].sort((a, b) => b.sizeDeg - a.sizeDeg)[0];
    }
    if (policy === "oldest") {
      return [...confirmed].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)[0];
    }
    return [...confirmed].sort((a, b) => b.confidence - a.confidence || a.id - b.id)[0];
  }

  nextTargetId(currentId = null) {
    const confirmed = this.confirmedTracks;
    if (!confirmed.length) return null;
    const sorted = [...confirmed].sort((a, b) => a.id - b.id);
    if (currentId === null) return sorted[0].id;
    const index = sorted.findIndex((t) => t.id === currentId);
    return sorted[(index + 1) % sorted.length].id;
  }

  get lastIdSwitchCount() {
    return this.idSwitches;
  }
}
