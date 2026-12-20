/**
 * Constant-velocity Kalman filter with state [az, el, vaz, vel].
 * Angles in degrees, velocities in degrees/second.
 */
export class KalmanFilter {
  constructor({ positionNoise = 2.2, velocityNoise = 7.5, processNoise = 0.75 } = {}) {
    this.x = new Float64Array(4);
    this.P = new Float64Array(16);
    this.P[0] = positionNoise;
    this.P[5] = positionNoise;
    this.P[10] = velocityNoise;
    this.P[15] = velocityNoise;
    this.q = processNoise;
    this.F = new Float64Array(16);
    this.initialized = false;
    this.measurementNoise = 0.06;
    this.lastDt = 0;
    this._S = new Float64Array(4);
    this._Sinv = new Float64Array(4);
  }

  /** (Re)initialise state and covariance at a known az/el. */
  init(az, el, vaz = 0, vel = 0) {
    this.x[0] = az;
    this.x[1] = el;
    this.x[2] = vaz;
    this.x[3] = vel;
    this.P.fill(0);
    this.P[0] = 1.6;
    this.P[5] = 1.6;
    this.P[10] = 12;
    this.P[15] = 12;
    this.initialized = true;
    return this;
  }

  setMeasurementNoise(stdDeg) {
    this.measurementNoise = Math.max(0.015, stdDeg);
  }

  /** Constant-velocity prediction step (state and covariance). */
  predict(dt) {
    const d = Math.max(0, dt);
    this.lastDt = d;
    const F = this.F;
    F.fill(0);
    F[0] = 1; F[2] = d;
    F[5] = 1; F[7] = d;
    F[10] = 1;
    F[15] = 1;

    const x = this.x;
    const px = x[0] + x[2] * d;
    const py = x[1] + x[3] * d;
    x[0] = px;
    x[1] = py;

    // P = F P F^T
    const P = this.P;
    const FP = new Float64Array(16);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += F[i * 4 + k] * P[k * 4 + j];
        FP[i * 4 + j] = s;
      }
    }
    const Pn = new Float64Array(16);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += FP[i * 4 + k] * F[j * 4 + k];
        Pn[i * 4 + j] = s;
      }
    }

    // Discrete white-acceleration process noise. `q` is the acceleration
    // spectral density in deg²/s³, so agile insects can change velocity
    // between frames instead of the filter locking onto a stale heading.
    const q = this.q;
    const dt2 = d * d;
    const dt3 = dt2 * d;
    const dt4 = dt2 * dt2;
    Pn[0] += q * dt4 * 0.25;
    Pn[2] += q * dt3 * 0.5;
    Pn[5] += q * dt4 * 0.25;
    Pn[7] += q * dt3 * 0.5;
    Pn[8] += q * dt3 * 0.5;
    Pn[10] += q * dt2;
    Pn[13] += q * dt3 * 0.5;
    Pn[15] += q * dt2;
    Pn[1] += q * dt4 * 0.02;
    Pn[4] += q * dt4 * 0.02;

    // keep symmetric and positive
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        const m = (Pn[i * 4 + j] + Pn[j * 4 + i]) / 2;
        Pn[i * 4 + j] = m;
        Pn[j * 4 + i] = m;
      }
      Pn[i * 5] = Math.max(1e-8, Pn[i * 5]);
    }
    this.P = Pn;
    return this;
  }

  innovation(zAz, zEl) {
    return this._innovation(zAz, zEl).y;
  }

  _innovation(zAz, zEl) {
    const y = new Float64Array(2);
    y[0] = zAz - this.x[0];
    y[1] = zEl - this.x[1];
    const P = this.P;
    const r = this.measurementNoise * this.measurementNoise;
    const s00 = P[0] + r;
    const s01 = P[1];
    const s11 = P[5] + r;
    const det = s00 * s11 - s01 * s01;
    const inv = det === 0 ? 0 : 1 / det;
    const Sinv = new Float64Array(4);
    Sinv[0] = s11 * inv;
    Sinv[1] = -s01 * inv;
    Sinv[2] = -s01 * inv;
    Sinv[3] = s00 * inv;
    this._S[0] = s00; this._S[1] = s01; this._S[2] = s01; this._S[3] = s11;
    this._Sinv[0] = Sinv[0]; this._Sinv[1] = Sinv[1];
    this._Sinv[2] = Sinv[2]; this._Sinv[3] = Sinv[3];
    return { y, Sinv, det };
  }

  /** Mahalanobis distance of a candidate measurement (association gate). */
  gatingDistance(zAz, zEl) {
    const { y, Sinv } = this._innovation(zAz, zEl);
    const d2 = y[0] * (Sinv[0] * y[0] + Sinv[1] * y[1]) + y[1] * (Sinv[2] * y[0] + Sinv[3] * y[1]);
    return Math.sqrt(Math.max(0, d2));
  }

  /** Fuse one az/el measurement into the state and covariance. */
  update(zAz, zEl, rStd = null) {
    if (!this.initialized) {
      this.init(zAz, zEl);
      return this;
    }
    if (rStd !== null) this.setMeasurementNoise(rStd);
    const { y, Sinv } = this._innovation(zAz, zEl);
    const P = this.P;

    // K = P H^T S^-1 ; H selects first two states
    const K = new Float64Array(8);
    for (let i = 0; i < 4; i++) {
      const p0 = P[i * 4];
      const p1 = P[i * 4 + 1];
      K[i * 2] = p0 * Sinv[0] + p1 * Sinv[2];
      K[i * 2 + 1] = p0 * Sinv[1] + p1 * Sinv[3];
    }
    for (let i = 0; i < 4; i++) {
      this.x[i] += K[i * 2] * y[0] + K[i * 2 + 1] * y[1];
    }

    // P = (I - K H) P
    const Pn = new Float64Array(16);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        Pn[i * 4 + j] = P[i * 4 + j] - K[i * 2] * P[j] - K[i * 2 + 1] * P[4 + j];
      }
    }
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        const m = (Pn[i * 4 + j] + Pn[j * 4 + i]) / 2;
        Pn[i * 4 + j] = m;
        Pn[j * 4 + i] = m;
      }
      Pn[i * 5] = Math.max(1e-9, Pn[i * 5]);
    }
    this.P = Pn;
    return this;
  }

  get az() { return this.x[0]; }
  get el() { return this.x[1]; }
  get vaz() { return this.x[2]; }
  get vel() { return this.x[3]; }

  position() {
    return { az: this.x[0], el: this.x[1] };
  }

  velocity() {
    return { vaz: this.x[2], vel: this.x[3] };
  }

  /** Position extrapolated `dt` seconds ahead, without mutating the filter. */
  predicted(dt) {
    return {
      az: this.x[0] + this.x[2] * dt,
      el: this.x[1] + this.x[3] * dt
    };
  }

  clone() {
    const k = new KalmanFilter({ processNoise: this.q });
    k.x.set(this.x);
    k.P.set(this.P);
    k.initialized = this.initialized;
    k.measurementNoise = this.measurementNoise;
    return k;
  }
}
