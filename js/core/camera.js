/*
 * camera.js — simulated pan-tilt actuator.
 *
 * Velocity commands enter a latency queue; speed, acceleration and travel
 * limits then shape the actual pose. That pose (pan/tilt) is the single
 * source of truth shared by rendering, detection geometry and control.
 */
import { CAMERA } from "./constants.js";
import { clamp } from "./utils.js";

export class PanTiltCamera {
  constructor(options = {}) {
    this.fov = options.fov ?? CAMERA.defaultFov;
    this.panMin = options.panMin ?? CAMERA.panMin;
    this.panMax = options.panMax ?? CAMERA.panMax;
    this.tiltMin = options.tiltMin ?? CAMERA.tiltMin;
    this.tiltMax = options.tiltMax ?? CAMERA.tiltMax;
    this.maxSpeed = options.maxSpeed ?? CAMERA.maxSpeed;
    this.acceleration = options.acceleration ?? CAMERA.acceleration;
    this.latencyMs = options.latencyMs ?? CAMERA.latencyMs;
    this.timeConstant = options.timeConstant ?? CAMERA.timeConstant;
    this.jitterDeg = options.jitterDeg ?? CAMERA.jitterDeg;
    this.pan = options.pan ?? CAMERA.defaultPan;
    this.tilt = options.tilt ?? CAMERA.defaultTilt;
    this.panVel = 0;
    this.tiltVel = 0;
    this.panAccel = 0;
    this.tiltAccel = 0;
    this.targetPanVel = 0;
    this.targetTiltVel = 0;
    this.queue = [];
    this.lastCommandTime = 0;
    this.saturatedPan = false;
    this.saturatedTilt = false;
    this.limitHitPan = false;
    this.limitHitTilt = false;
    this.time = 0;
    this.travelPan = 0;
    this.travelTilt = 0;
  }

  /** Return to a pose and clear queued commands, velocity and travel counters. */
  reset(pan = CAMERA.defaultPan, tilt = CAMERA.defaultTilt) {
    this.pan = pan;
    this.tilt = tilt;
    this.panVel = 0;
    this.tiltVel = 0;
    this.panAccel = 0;
    this.tiltAccel = 0;
    this.targetPanVel = 0;
    this.targetTiltVel = 0;
    this.queue = [];
    this.lastCommandTime = 0;
    this.time = 0;
    this.travelPan = 0;
    this.travelTilt = 0;
    this.saturatedPan = false;
    this.saturatedTilt = false;
    this.limitHitPan = false;
    this.limitHitTilt = false;
  }

  setFov(fov) {
    this.fov = clamp(fov, 20, 90);
  }

  /** Update actuator limits live (values are clamped to safe ranges). */
  configure({ maxSpeed, acceleration, latencyMs, timeConstant } = {}) {
    if (maxSpeed !== undefined) this.maxSpeed = clamp(maxSpeed, 10, 220);
    if (acceleration !== undefined) this.acceleration = clamp(acceleration, 20, 900);
    if (latencyMs !== undefined) this.latencyMs = clamp(latencyMs, 0, 250);
    if (timeConstant !== undefined) this.timeConstant = clamp(timeConstant, 0.005, 0.2);
  }

  /** Queue a velocity command; it takes effect after the actuator latency. */
  setVelocity(panVel, tiltVel, time = this.time) {
    const command = {
      pan: clamp(panVel, -this.maxSpeed, this.maxSpeed),
      tilt: clamp(tiltVel, -this.maxSpeed, this.maxSpeed),
      at: time + this.latencyMs / 1000
    };
    this.queue.push(command);
    if (this.queue.length > 160) this.queue.shift();
    this.lastCommandTime = time;
  }

  /** Command zero velocity (still through the latency queue). */
  hold(time = this.time) {
    this.setVelocity(0, 0, time);
  }

  /** Instantly offset the pose, clamped to travel limits (tests/step test). */
  nudge(dPan, dTilt) {
    this.pan = clamp(this.pan + dPan, this.panMin, this.panMax);
    this.tilt = clamp(this.tilt + dTilt, this.tiltMin, this.tiltMax);
  }

  /**
   * Advance one step: activate due commands, rate-limit the velocity change,
   * integrate the pose, clamp travel, then add the tiny simulated jitter.
   */
  update(dt, time) {
    const step = clamp(dt, 0, 0.05);
    this.time = time;

    while (this.queue.length && this.queue[0].at <= time) {
      const command = this.queue.shift();
      this.targetPanVel = command.pan;
      this.targetTiltVel = command.tilt;
    }
    if (time - this.lastCommandTime > 0.4) {
      this.targetPanVel = 0;
      this.targetTiltVel = 0;
    }

    const desiredPan = clamp(this.targetPanVel, -this.maxSpeed, this.maxSpeed);
    const desiredTilt = clamp(this.targetTiltVel, -this.maxSpeed, this.maxSpeed);

    const maxDelta = this.acceleration * step;
    let nextPanVel = this.panVel + clamp(desiredPan - this.panVel, -maxDelta, maxDelta);
    let nextTiltVel = this.tiltVel + clamp(desiredTilt - this.tiltVel, -maxDelta, maxDelta);

    const alpha = 1 - Math.exp(-step / Math.max(0.005, this.timeConstant));
    nextPanVel += (desiredPan - nextPanVel) * alpha * 0.55;
    nextTiltVel += (desiredTilt - nextTiltVel) * alpha * 0.55;

    this.panAccel = (nextPanVel - this.panVel) / Math.max(step, 1e-5);
    this.tiltAccel = (nextTiltVel - this.tiltVel) / Math.max(step, 1e-5);
    this.panVel = nextPanVel;
    this.tiltVel = nextTiltVel;

    this.saturatedPan = Math.abs(this.targetPanVel) >= this.maxSpeed * 0.98;
    this.saturatedTilt = Math.abs(this.targetTiltVel) >= this.maxSpeed * 0.98;

    const oldPan = this.pan;
    const oldTilt = this.tilt;
    this.pan += this.panVel * step;
    this.tilt += this.tiltVel * step;

    this.limitHitPan = false;
    this.limitHitTilt = false;
    if (this.pan > this.panMax) { this.pan = this.panMax; this.panVel = 0; this.limitHitPan = true; }
    if (this.pan < this.panMin) { this.pan = this.panMin; this.panVel = 0; this.limitHitPan = true; }
    if (this.tilt > this.tiltMax) { this.tilt = this.tiltMax; this.tiltVel = 0; this.limitHitTilt = true; }
    if (this.tilt < this.tiltMin) { this.tilt = this.tiltMin; this.tiltVel = 0; this.limitHitTilt = true; }

    const jitter = this.jitterDeg;
    if (jitter > 0) {
      const px = Math.sin(time * 17.1) * jitter + Math.sin(time * 7.3 + 1.2) * jitter * 0.5;
      const py = Math.cos(time * 15.7 + 0.7) * jitter + Math.cos(time * 5.9) * jitter * 0.4;
      this.pan += px;
      this.tilt += py;
    }

    this.travelPan += Math.abs(this.pan - oldPan);
    this.travelTilt += Math.abs(this.tilt - oldTilt);
  }

  pose() {
    return { pan: this.pan, tilt: this.tilt };
  }

  /** Pose snapshot consumed by the UI, overlays and telemetry. */
  state(time = this.time) {
    return {
      pan: this.pan,
      tilt: this.tilt,
      panVel: this.panVel,
      tiltVel: this.tiltVel,
      panAccel: this.panAccel,
      tiltAccel: this.tiltAccel,
      fov: this.fov,
      maxSpeed: this.maxSpeed,
      latencyMs: this.latencyMs,
      saturatedPan: this.saturatedPan,
      saturatedTilt: this.saturatedTilt,
      limitHitPan: this.limitHitPan,
      limitHitTilt: this.limitHitTilt,
      travelPan: this.travelPan,
      travelTilt: this.travelTilt,
      time
    };
  }
}
