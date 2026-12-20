/*
 * scene.js — the simulated living world (simulation source only).
 *
 * Insects fly with a steering model: pick a target point, accelerate
 * toward it, add a species-specific sideways wander, bounce off the world
 * bounds. Foreground leaf clusters sway with the wind and occlude them.
 * Live-camera mode never updates this scene.
 */
import {
  INSECT_SPECIES,
  SPECIES_ORDER,
  CAMERA,
  WORLD
} from "./constants.js";
import {
  clamp,
  gaussian,
  mulberry32,
  pointInRotatedEllipse,
  randRange,
  wrapAngle
} from "./utils.js";
import { verticalFov } from "./geometry.js";

const AZ_LIMIT = 82;
const EL_LIMIT = 27;

// Axis-aligned ground-truth extents relative to the species body size. These cover the
// rendered wings (and a little motion blur) so IoU evaluated against detections is fair.
const GT_EXTENTS = {
  bee: { w: 1.42, h: 1.45 },
  moth: { w: 1.62, h: 1.5 },
  fly: { w: 1.45, h: 1.5 },
  butterfly: { w: 1.7, h: 1.55 },
  syrphid: { w: 1.45, h: 1.45 }
};

/** Weighted species draw driven by the scene's seeded generator. */
function pickSpecies(weights, rng, fallback = "bee") {
  const entries = Object.entries(weights || {});
  if (!entries.length) return fallback;
  const total = entries.reduce((sum, [, w]) => sum + Math.max(0, w), 0);
  if (total <= 0) return fallback;
  let r = rng() * total;
  for (const [id, weight] of entries) {
    r -= Math.max(0, weight);
    if (r <= 0) return id;
  }
  return entries[entries.length - 1][0];
}

export class Scene {
  constructor(options = {}) {
    this.scenario = options.scenario || null;
    this.seed = options.seed ?? this.scenario?.seed ?? 1234;
    this.wind = options.wind ?? this.scenario?.wind ?? 0.3;
    this.occlusion = options.occlusion ?? this.scenario?.occlusion ?? 0.2;
    this.insectCount = options.insectCount ?? this.scenario?.insects ?? 3;
    this.insects = [];
    this.occluders = [];
    this.time = 0;
    this.trailClock = 0;
    this.reset();
  }

  /** (Re)spawn the population and occluders deterministically from the seed. */
  reset() {
    this.rng = mulberry32(this.seed);
    this.time = 0;
    this.insects = [];
    this.occluders = [];
    this.trailClock = 0;
    const weights = this.scenario?.species || { bee: 0.4, moth: 0.2, fly: 0.2, butterfly: 0.1, syrphid: 0.1 };
    const dominant = Object.entries(weights).sort((a, b) => b[1] - a[1])[0]?.[0] || "bee";

    for (let i = 0; i < this.insectCount; i++) {
      const speciesId = i === 0 ? dominant : pickSpecies(weights, this.rng);
      const species = INSECT_SPECIES[speciesId] || INSECT_SPECIES.bee;
      const sizeScale = randRange(this.rng, 0.86, 1.18);
      const angle = randRange(this.rng, 0, Math.PI * 2);
      const speed = species.speed * randRange(this.rng, 0.55, 0.9);
      this.insects.push({
        id: i + 1,
        species: speciesId,
        speciesDef: species,
        az: randRange(this.rng, -23, 23),
        el: randRange(this.rng, -9, 9),
        vaz: Math.cos(angle) * speed,
        vel: Math.sin(angle) * speed,
        prevAz: 0,
        prevEl: 0,
        sizeDeg: species.sizeDeg * sizeScale,
        wingPhase: randRange(this.rng, 0, Math.PI * 2),
        bobPhase: randRange(this.rng, 0, Math.PI * 2),
        wanderPhase: randRange(this.rng, 0, Math.PI * 2),
        wanderRate: randRange(this.rng, 0.7, 1.6),
        retargetIn: randRange(this.rng, 1.5, 4.5),
        targetAz: randRange(this.rng, -28, 28),
        targetEl: randRange(this.rng, -12, 12),
        trail: [],
        trailAccum: 0,
        speedBase: species.speed * randRange(this.rng, 0.85, 1.12),
        agility: species.agility * randRange(this.rng, 0.9, 1.12),
        alive: true
      });
    }

    const occluderCount = Math.round(this.occlusion * 9);
    for (let i = 0; i < occluderCount; i++) {
      const rx = randRange(this.rng, 1.6, 4.8);
      const ry = randRange(this.rng, 2.4, 6.2);
      this.occluders.push({
        id: i + 1,
        az: randRange(this.rng, -62, 62),
        el: randRange(this.rng, -22, 20),
        rx,
        ry,
        rotation: randRange(this.rng, -0.9, 0.9),
        phase: randRange(this.rng, 0, Math.PI * 2),
        swayAmp: randRange(this.rng, 0.2, 0.7),
        hue: randRange(this.rng, 0, 1),
        leaves: Math.round(randRange(this.rng, 1, 3))
      });
    }
    return this;
  }

  setWind(value) {
    this.wind = clamp(value, 0, 1);
  }

  /** Rebuild the occluder clusters for a new occlusion level. */
  setOcclusion(value) {
    const next = clamp(value, 0, 1);
    if (Math.abs(next - this.occlusion) < 0.01) return;
    this.occlusion = next;
    this.occluders = [];
    const count = Math.round(next * 9);
    for (let i = 0; i < count; i++) {
      const rx = randRange(this.rng, 1.6, 4.8);
      const ry = randRange(this.rng, 2.4, 6.2);
      this.occluders.push({
        id: i + 1,
        az: randRange(this.rng, -62, 62),
        el: randRange(this.rng, -22, 20),
        rx, ry,
        rotation: randRange(this.rng, -0.9, 0.9),
        phase: randRange(this.rng, 0, Math.PI * 2),
        swayAmp: randRange(this.rng, 0.2, 0.7),
        hue: randRange(this.rng, 0, 1),
        leaves: Math.round(randRange(this.rng, 1, 3))
      });
    }
  }

  /** Grow or trim the population in place (no full reset). */
  setInsectCount(count) {
    const next = clamp(Math.round(count), 1, 8);
    if (next === this.insects.length) return;
    if (next < this.insects.length) {
      this.insects.length = next;
      return;
    }
    const weights = this.scenario?.species || { bee: 0.4, moth: 0.2, fly: 0.2, butterfly: 0.1, syrphid: 0.1 };
    for (let i = this.insects.length; i < next; i++) {
      const speciesId = pickSpecies(weights, this.rng);
      const species = INSECT_SPECIES[speciesId] || INSECT_SPECIES.bee;
      const angle = randRange(this.rng, 0, Math.PI * 2);
      this.insects.push({
        id: i + 1,
        species: speciesId,
        speciesDef: species,
        az: randRange(this.rng, -25, 25),
        el: randRange(this.rng, -10, 10),
        vaz: Math.cos(angle) * species.speed * 0.6,
        vel: Math.sin(angle) * species.speed * 0.6,
        prevAz: 0,
        prevEl: 0,
        sizeDeg: species.sizeDeg * randRange(this.rng, 0.88, 1.15),
        wingPhase: randRange(this.rng, 0, Math.PI * 2),
        bobPhase: randRange(this.rng, 0, Math.PI * 2),
        wanderPhase: randRange(this.rng, 0, Math.PI * 2),
        wanderRate: randRange(this.rng, 0.7, 1.6),
        retargetIn: randRange(this.rng, 1.5, 4),
        targetAz: randRange(this.rng, -25, 25),
        targetEl: randRange(this.rng, -10, 10),
        trail: [],
        trailAccum: 0,
        speedBase: species.speed * randRange(this.rng, 0.8, 1.15),
        agility: species.agility * randRange(this.rng, 0.9, 1.1),
        alive: true
      });
    }
  }

  /**
   * Advance flight: retarget periodically, steer toward the aim point with
   * a lateral wander, clamp speed, bounce at the bounds, animate wings and
   * record trails. Called only for the simulation source, never when live.
   */
  update(dt, time) {
    this.time = time;
    const step = clamp(dt, 0, 0.05);
    for (const insect of this.insects) {
      if (!insect.alive) continue;
      insect.prevAz = insect.az;
      insect.prevEl = insect.el;
      insect.retargetIn -= step;
      if (insect.retargetIn <= 0) {
        insect.retargetIn = randRange(this.rng, 2.2, 6.5);
        insect.targetAz = randRange(this.rng, -AZ_LIMIT * 0.92, AZ_LIMIT * 0.92);
        insect.targetEl = randRange(this.rng, -EL_LIMIT * 0.85, EL_LIMIT * 0.85);
      }

      const dAz = insect.targetAz - insect.az;
      const dEl = insect.targetEl - insect.el;
      const dist = Math.hypot(dAz, dEl);
      const speed = insect.speedBase * clamp(dist / 18, 0.25, 1);
      const desiredAz = (dAz / (dist || 1)) * speed;
      const desiredEl = (dEl / (dist || 1)) * speed;

      const ax = (desiredAz - insect.vaz) * insect.agility;
      const ay = (desiredEl - insect.vel) * insect.agility;

      insect.wanderPhase += insect.wanderRate * step;
      const wiggle = 20 * Math.sin(insect.wanderPhase) * insect.speciesDef.turnBias;
      const vLen = Math.hypot(insect.vaz, insect.vel) || 1;
      const px = -insect.vel / vLen;
      const py = insect.vaz / vLen;

      insect.vaz += (ax + px * wiggle) * step;
      insect.vel += (ay + py * wiggle) * step;

      const maxSpeed = insect.speedBase * 1.55;
      const v = Math.hypot(insect.vaz, insect.vel);
      if (v > maxSpeed) {
        insect.vaz = (insect.vaz / v) * maxSpeed;
        insect.vel = (insect.vel / v) * maxSpeed;
      }
      if (v < insect.speedBase * 0.18) {
        insect.vaz += (px * insect.speedBase * 0.4) * step;
        insect.vel += (py * insect.speedBase * 0.4) * step;
      }

      insect.az += insect.vaz * step;
      insect.el += insect.vel * step;

      if (insect.az > AZ_LIMIT) { insect.az = AZ_LIMIT; insect.vaz = -Math.abs(insect.vaz) * 0.7; }
      if (insect.az < -AZ_LIMIT) { insect.az = -AZ_LIMIT; insect.vaz = Math.abs(insect.vaz) * 0.7; }
      if (insect.el > EL_LIMIT) { insect.el = EL_LIMIT; insect.vel = -Math.abs(insect.vel) * 0.7; }
      if (insect.el < -EL_LIMIT) { insect.el = -EL_LIMIT; insect.vel = Math.abs(insect.vel) * 0.7; }

      insect.wingPhase += insect.speciesDef.wingHz * Math.PI * 2 * step;
      insect.trailAccum += step;
      if (insect.trailAccum >= 0.075) {
        insect.trailAccum = 0;
        insect.trail.push({ az: insect.az, el: insect.el, t: time });
        if (insect.trail.length > 90) insect.trail.shift();
      }
    }
  }

  /** Wind-driven offset/rotation of one occluder cluster at `time`. */
  occluderSway(occluder, time = this.time) {
    const wind = this.wind;
    return {
      az: Math.sin(time * (0.36 + wind * 0.5) + occluder.phase) * occluder.swayAmp * wind * 1.4,
      el: Math.cos(time * (0.31 + wind * 0.4) + occluder.phase * 1.3) * occluder.swayAmp * wind * 0.55,
      rotation: Math.sin(time * 0.4 + occluder.phase) * 0.12 * wind
    };
  }

  /** True when a direction falls under any swaying leaf ellipse. */
  isOccluded(az, el, time = this.time) {
    for (const o of this.occluders) {
      const sway = this.occluderSway(o, time);
      const rot = o.rotation + sway.rotation;
      const cx = o.az + sway.az;
      const cy = o.el + sway.el;
      const n = Math.max(1, o.leaves);
      const w = o.rx * 2;
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      // Must mirror the renderer: each cluster is drawn as n offset leaf ellipses.
      for (let leaf = 0; leaf < n; leaf++) {
        const off = (leaf - (n - 1) / 2) * w * 0.45;
        const lx = off;
        const ly = Math.abs(off) * 0.15;
        const ox = lx * cos - ly * sin;
        const oy = lx * sin + ly * cos;
        if (pointInRotatedEllipse(az, el, cx + ox, cy + oy, o.rx * 1.04, o.ry * 1.04, rot - 0.25)) {
          return true;
        }
      }
    }
    return false;
  }

  /** Occluders with their drawn (swayed) pose baked in, for the renderer. */
  getOccluders(time = this.time) {
    return this.occluders.map((o) => {
      const sway = this.occluderSway(o, time);
      return { ...o, drawAz: o.az + sway.az, drawEl: o.el + sway.el, drawRotation: o.rotation + sway.rotation };
    });
  }

  /**
   * Referee data for the camera view: insects inside the field of view
   * (plus margin), with wing-matched box extents and occlusion flags.
   * Used only to score metrics and for the oracle detector — never as
   * input to the real detectors.
   */
  getGroundTruth(camera, fovH, width, height, options = {}) {
    const fovV = verticalFov(fovH, width, height);
    const margin = options.margin ?? 0.2;
    const list = [];
    for (const insect of this.insects) {
      if (!insect.alive) continue;
      const dx = wrapAngle(insect.az - camera.pan);
      const dy = insect.el - camera.tilt;
      const halfW = fovH / 2;
      const halfH = fovV / 2;
      const inside =
        dx >= -halfW - margin && dx <= halfW + margin &&
        dy >= -halfH - margin && dy <= halfH + margin;
      if (!inside) continue;
      const occluded = this.isOccluded(insect.az, insect.el, this.time);
      const ext = GT_EXTENTS[insect.species] || { w: 1.3, h: 1.3 };
      list.push({
        id: insect.id,
        species: insect.species,
        az: insect.az,
        el: insect.el,
        wDeg: insect.sizeDeg * ext.w,
        hDeg: insect.sizeDeg * ext.h,
        sizeDeg: insect.sizeDeg,
        occluded,
        visible: !occluded,
        vaz: insect.vaz,
        vel: insect.vel,
        trail: insect.trail
      });
    }
    return list;
  }

  getSelectedTrail(insectId) {
    const insect = this.insects.find((i) => i.id === insectId);
    return insect ? insect.trail : [];
  }

  getInsect(id) {
    return this.insects.find((i) => i.id === id) || null;
  }

  /** Unit is degree/second; used by the sensor HUD. */
  getAverageSpeed() {
    if (!this.insects.length) return 0;
    return this.insects.reduce((sum, i) => sum + Math.hypot(i.vaz, i.vel), 0) / this.insects.length;
  }
}
