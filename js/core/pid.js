import { clamp } from "./utils.js";

/**
 * PID controller with filtered derivative, conditional anti-windup and deadband.
 * Output units are degrees/second when input is degrees.
 */
export class PIDController {
  constructor(options = {}) {
    this.kp = options.kp ?? 1;
    this.ki = options.ki ?? 0;
    this.kd = options.kd ?? 0;
    this.outMin = options.outMin ?? -100;
    this.outMax = options.outMax ?? 100;
    this.deadband = options.deadband ?? 0;
    this.integralLimit = options.integralLimit ?? 20;
    this.derivativeFilter = options.derivativeFilter ?? 0.82;
    this.reset();
  }

  /** Update gains/limits live without resetting the controller state. */
  configure(options = {}) {
    if (options.kp !== undefined) this.kp = options.kp;
    if (options.ki !== undefined) this.ki = options.ki;
    if (options.kd !== undefined) this.kd = options.kd;
    if (options.outMin !== undefined) this.outMin = options.outMin;
    if (options.outMax !== undefined) this.outMax = options.outMax;
    if (options.deadband !== undefined) this.deadband = options.deadband;
    if (options.integralLimit !== undefined) this.integralLimit = options.integralLimit;
    if (options.derivativeFilter !== undefined) this.derivativeFilter = options.derivativeFilter;
  }

  /** Clear integrator, derivative filter and saturation flag. */
  reset() {
    this.integral = 0;
    this.prevError = 0;
    this.filteredDerivative = 0;
    this.lastOutput = 0;
    this.hasPrev = false;
    this.saturated = false;
  }

  /**
   * One PID step. The integral term only commits when the clamped output
   * is not pushing further into saturation (conditional anti-windup).
   */
  compute(error, dt) {
    const step = Math.max(1e-5, dt);
    const absError = Math.abs(error);
    const inDeadband = absError <= this.deadband;

    const derivative = this.hasPrev ? (error - this.prevError) / step : 0;
    this.filteredDerivative =
      this.derivativeFilter * this.filteredDerivative + (1 - this.derivativeFilter) * derivative;
    this.prevError = error;
    this.hasPrev = true;

    const effectiveError = inDeadband ? 0 : error;
    let integralNext = this.integral + effectiveError * step;
    integralNext = clamp(integralNext, -this.integralLimit, this.integralLimit);

    const raw = this.kp * effectiveError + this.ki * integralNext + this.kd * this.filteredDerivative;
    const output = clamp(raw, this.outMin, this.outMax);
    this.saturated = Math.abs(raw - output) > 1e-6;

    const pushingFurther =
      (raw > this.outMax && effectiveError > 0) || (raw < this.outMin && effectiveError < 0);
    if (!pushingFurther) this.integral = integralNext;

    this.lastOutput = output;
    return output;
  }
}

/** Quick gain suggestion from actuator speed and latency. */
export function suggestGains({ maxSpeed = 95, latencyMs = 65 } = {}) {
  const latency = Math.max(0.02, latencyMs / 1000);
  const kp = clamp(0.12 / latency, 3.2, 9.5);
  const ki = clamp(kp * 0.09, 0.12, 1.1);
  const kd = clamp(kp * 0.045, 0.08, 0.5) * (maxSpeed / 95);
  return { kp, ki, kd };
}
