/*
 * controller.js — target selection and pan-tilt servo control.
 *
 * State machine: calibrating → searching → acquiring → tracking, with
 * coasting when the selected track is briefly unseen. Each frame the target
 * position is predicted across the actuator latency, then two PID loops
 * (plus velocity feed-forward) produce the pan/tilt velocity commands.
 */
import { DEFAULT_PID, CAMERA, LOCK_TOLERANCE_RATIO } from "./constants.js";
import { PIDController } from "./pid.js";
import { angleDelta, clamp } from "./utils.js";

export const CONTROL_STATES = {
  CALIBRATING: "calibrating",
  SEARCHING: "searching",
  ACQUIRING: "acquiring",
  TRACKING: "tracking",
  COASTING: "coasting",
  HOLDING: "holding"
};

export class CameraController {
  constructor(options = {}) {
    this.camera = options.camera;
    this.tracker = options.tracker;
    this.policy = options.policy ?? "confidence";
    this.pidPan = new PIDController({
      ...DEFAULT_PID.pan,
      outMin: -CAMERA.maxSpeed,
      outMax: CAMERA.maxSpeed,
      deadband: DEFAULT_PID.deadband,
      integralLimit: DEFAULT_PID.integralLimit,
      derivativeFilter: DEFAULT_PID.derivativeFilter
    });
    this.pidTilt = new PIDController({
      ...DEFAULT_PID.tilt,
      outMin: -CAMERA.maxSpeed,
      outMax: CAMERA.maxSpeed,
      deadband: DEFAULT_PID.deadband,
      integralLimit: DEFAULT_PID.integralLimit,
      derivativeFilter: DEFAULT_PID.derivativeFilter
    });
    this.feedforward = DEFAULT_PID.feedforward;
    this.deadband = DEFAULT_PID.deadband;
    this.state = CONTROL_STATES.CALIBRATING;
    this.targetId = null;
    this.manualId = null;
    this.lastTargetId = null;
    this.error = { pan: 0, tilt: 0 };
    this.lastErrorPx = { x: 0, y: 0 };
    this.searchStart = 0;
    this.searchCenter = 0;
    this.searchTilt = 0;
    this.calibrationProgress = 0;
    this.targetEverLocked = false;
    this.targetAcquiredAt = null;
    this.lastCommand = { pan: 0, tilt: 0 };
    this.stateSince = 0;
    this.timeInState = 0;
    this.lastState = this.state;
    this.stateChangedAt = 0;
    this.lastPrediction = null;
  }

  setPolicy(policy) {
    this.policy = policy;
  }

  setManualTarget(id) {
    this.manualId = id;
    this.targetId = id;
  }

  clearManualTarget() {
    this.manualId = null;
  }

  setGains(gains = {}) {
    if (gains.pan) this.pidPan.configure(gains.pan);
    if (gains.tilt) this.pidTilt.configure(gains.tilt);
    if (gains.feedforward !== undefined) this.feedforward = gains.feedforward;
    if (gains.deadband !== undefined) {
      this.deadband = gains.deadband;
      this.pidPan.configure({ deadband: this.deadband });
      this.pidTilt.configure({ deadband: this.deadband });
    }
  }

  setActuatorLimits(maxSpeed) {
    this.pidPan.configure({ outMin: -maxSpeed, outMax: maxSpeed });
    this.pidTilt.configure({ outMin: -maxSpeed, outMax: maxSpeed });
  }

  /** Transition helper that records when the state was entered. */
  setState(state, time) {
    if (state !== this.state) {
      this.lastState = this.state;
      this.state = state;
      this.stateChangedAt = time;
    }
  }

  /** Clear integrators, lock and search history; back to calibrating. */
  reset(time = 0) {
    this.pidPan.reset();
    this.pidTilt.reset();
    this.targetId = null;
    this.manualId = null;
    this.lastTargetId = null;
    this.error = { pan: 0, tilt: 0 };
    this.state = CONTROL_STATES.CALIBRATING;
    this.stateChangedAt = time;
    this.targetEverLocked = false;
    this.targetAcquiredAt = null;
    this.searchStart = time;
    this.searchCenter = this.camera?.pan ?? 0;
    this.searchTilt = this.camera?.tilt ?? 0;
    this.calibrationProgress = 0;
    this.lastPrediction = null;
  }

  /** Enter the search sweep centred on the current pose. */
  startSearch(time) {
    this.setState(CONTROL_STATES.SEARCHING, time);
    this.searchStart = time;
    this.searchCenter = clamp(this.camera.pan, -65, 65);
    this.searchTilt = clamp(this.camera.tilt, -18, 18);
    this.pidPan.reset();
    this.pidTilt.reset();
  }

  /**
   * One control step: pick/keep the target, predict it across the latency,
   * run both PID loops with feed-forward, and report the new state. During
   * calibration the mount simply holds still.
   */
  update({ time, dt, policy = null, sensorFps = 30, fov = 58, calibration = false, calibrationProgress = 0 }) {
    if (policy) this.policy = policy;
    if (calibration) {
      this.calibrationProgress = calibrationProgress;
      this.setState(CONTROL_STATES.CALIBRATING, time);
      this.camera.hold(time);
      this.pidPan.reset();
      this.pidTilt.reset();
      return this.snapshot(time);
    }

    if (this.state === CONTROL_STATES.CALIBRATING) {
      this.searchStart = time;
      this.searchCenter = clamp(this.camera.pan, -65, 65);
      this.searchTilt = clamp(this.camera.tilt, -18, 18);
      this.pidPan.reset();
      this.pidTilt.reset();
      this.setState(CONTROL_STATES.SEARCHING, time);
    }

    const selected = this.tracker?.selectTarget(this.policy, this.camera, this.targetId, this.manualId) || null;

    if (!selected) {
      if (this.targetId !== null) {
        this.targetId = null;
        this.lastTargetId = null;
        this.pidPan.reset();
        this.pidTilt.reset();
        this.startSearch(time);
      } else if (this.state !== CONTROL_STATES.SEARCHING && this.state !== CONTROL_STATES.CALIBRATING) {
        this.startSearch(time);
      }
      this.manualId = null;
      this.runSearch(time);
      return this.snapshot(time);
    }

    if (selected.id !== this.targetId) {
      this.targetId = selected.id;
      this.lastTargetId = selected.id;
      this.pidPan.reset();
      this.pidTilt.reset();
      this.targetAcquiredAt = time;
      this.targetEverLocked = false;
      this.setState(CONTROL_STATES.ACQUIRING, time);
    }

    const sinceSeen = selected.timeSinceSeen(time);
    // Aim where the target will be when the command actually takes effect.
    const horizon = this.camera.latencyMs / 1000 + 1 / Math.max(10, sensorFps) * 0.75;
    const predicted = selected.positionAt(horizon);
    const target = {
      az: clamp(predicted.az, -135, 135),
      el: clamp(predicted.el, -60, 60)
    };
    this.lastPrediction = target;

    const errPan = angleDelta(this.camera.pan, target.az);
    const errTilt = target.el - this.camera.tilt;
    this.error = { pan: errPan, tilt: errTilt };

    const lockTolDeg = fov * LOCK_TOLERANCE_RATIO;
    // Feed-forward fades out while the target is unseen, so a stale velocity
    // cannot drag the camera away from the predicted position.
    const ffScale = clamp(1 - sinceSeen / 0.85, 0, 1) * clamp(this.feedforward, 0, 1.5);
    const predVel = selected.kf?.velocity?.() || { vaz: selected.vaz ?? 0, vel: selected.vel ?? 0 };
    const ffPan = (selected.kf ? selected.kf.vaz : predVel.vaz ?? 0) * ffScale;
    const ffTilt = (selected.kf ? selected.kf.vel : predVel.vel ?? 0) * ffScale;

    let panOut = this.pidPan.compute(errPan, dt) + ffPan;
    let tiltOut = this.pidTilt.compute(errTilt, dt) + ffTilt;
    panOut = clamp(panOut, -this.camera.maxSpeed, this.camera.maxSpeed);
    tiltOut = clamp(tiltOut, -this.camera.maxSpeed, this.camera.maxSpeed);

    this.camera.setVelocity(panOut, tiltOut, time);
    this.lastCommand = { pan: panOut, tilt: tiltOut };

    if (selected.timeSinceSeen(time) > 0.14) {
      this.setState(CONTROL_STATES.COASTING, time);
    } else if (Math.abs(errPan) <= lockTolDeg && Math.abs(errTilt) <= lockTolDeg) {
      this.targetEverLocked = true;
      this.setState(CONTROL_STATES.TRACKING, time);
    } else {
      this.setState(CONTROL_STATES.ACQUIRING, time);
    }

    return this.snapshot(time);
  }

  /** Sinusoidal sweep used while no confirmed track is available. */
  runSearch(time) {
    const elapsed = time - this.searchStart;
    const phase = elapsed * 0.9;
    const desiredPan = this.searchCenter + Math.sin(phase) * Math.min(36, 26 + elapsed * 1.5);
    const desiredTilt = this.searchTilt + Math.sin(phase * 0.63 + 1.1) * 9;
    const errPan = angleDelta(this.camera.pan, clamp(desiredPan, -95, 95));
    const errTilt = clamp(desiredTilt, -30, 30) - this.camera.tilt;
    const panOut = clamp(errPan * 2.1, -this.camera.maxSpeed * 0.62, this.camera.maxSpeed * 0.62);
    const tiltOut = clamp(errTilt * 1.8, -this.camera.maxSpeed * 0.45, this.camera.maxSpeed * 0.45);
    this.camera.setVelocity(panOut, tiltOut, time);
    this.error = { pan: errPan, tilt: errTilt };
    this.lastCommand = { pan: panOut, tilt: tiltOut };
  }

  /** State/error/command snapshot for the engine, HUD and telemetry. */
  snapshot(time = 0) {
    this.timeInState = Math.max(0, time - this.stateChangedAt);
    return {
      state: this.state,
      targetId: this.targetId,
      manualId: this.manualId,
      error: { ...this.error },
      command: { ...this.lastCommand },
      calibrationProgress: this.calibrationProgress,
      timeInState: this.timeInState,
      targetEverLocked: this.targetEverLocked,
      targetAcquiredAt: this.targetAcquiredAt,
      prediction: this.lastPrediction ? { ...this.lastPrediction } : null
    };
  }
}
