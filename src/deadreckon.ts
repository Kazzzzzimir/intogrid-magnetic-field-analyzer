// Path of the phone over a wall or the ground from the accelerometer and the gyroscope.
//
// Adding up accelerations twice drifts away within seconds, so the path is made of strokes between two stops.
// At a stop three things are known: the velocity is zero, the accelerometer shows only gravity and the gyroscope
// only its own offset. A stroke is therefore calculated again once the phone stops: the offset of the gyroscope is
// removed, the tilt is matched to gravity at both ends and the velocity to zero at both ends. While the phone is
// still moving, the path is a forecast from the last stop.
//
// The path is given in the frame of the surface: z points out of the wall (the way the screen faces at the first
// stop), y up on a wall or along the phone on the ground, x to the right.

import { expRot, mul, type M3 } from './rotation.ts';

/** t (s, same clock as the magnetometer); specific force (m/s², points up at rest); rotation rate (rad/s), phone axes */
export interface ImuSample { t: number; fx: number; fy: number; fz: number; wx: number; wy: number; wz: number }

/** a piece of the path: a stop (one position) or a stroke between two stops */
export interface PathPiece {
  rest: boolean;
  t0: number; t1: number;
  /** times and, for each, the position (3) and the phone-to-surface rotation (9) */
  t: Float64Array; p: Float64Array; R: Float64Array;
  /** expected error of the position gained in this piece (m) */
  sigma: number;
}

const WINDOW = 0.25;
/** the hand slows down and sets off gradually: a stop counts this long after it is noticed and until this long before
 * the next motion is noticed (s) */
const SETTLE = 0.2, EARLY = 0.3;
/** after a lost path only a longer stop counts, as the velocity is no longer known (s) */
const RECOVER = 0.6;
/** a phone pressed to a wall: below this it certainly stands, even without knowing its velocity */
const QUIET_ACC = 0.035, QUIET_GYRO = 0.03;
/** a phone held in the air trembles more; then it stands only if the calculated velocity is small as well */
const HELD_ACC = 0.22, HELD_GYRO = 0.22;
/** error of the tilt that the gyroscope may leave (rad, rad/s) */
const TILT = 0.01, TILT_RATE = 0.005;
/** longest stroke that still gives a useful path (s) */
export const MAX_STROKE = 8;

/** the end of a stop: gravity as felt in the phone axes at the time t */
interface Rest { t: number; f: [number, number, number]; g: number }

const interval = (a: Float64Array, t: number) => {
  let lo = 0, hi = a.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m; else hi = m; }
  return lo;
};

/** position and rotation at the time t; null outside the piece */
export function poseAt(q: PathPiece, t: number, out: { p: Float64Array; R: Float64Array }): boolean {
  if (t < q.t0 - 0.02 || t > q.t1 + 0.02) return false;
  if (q.t.length < 2) { out.p.set(q.p.subarray(0, 3)); out.R.set(q.R.subarray(0, 9)); return true; }
  const k = interval(q.t, t);
  const u = Math.min(1, Math.max(0, (t - q.t[k]) / (q.t[k + 1] - q.t[k])));
  for (let i = 0; i < 3; i++) out.p[i] = q.p[3 * k + i] + u * (q.p[3 * k + 3 + i] - q.p[3 * k + i]);
  for (let i = 0; i < 9; i++) out.R[i] = q.R[9 * k + i] + u * (q.R[9 * k + 9 + i] - q.R[9 * k + i]);
  return true;
}

export class PathTracker {
  /** finished pieces, stops and strokes in turn */
  pieces: PathPiece[] = [];
  /** true while the phone stands */
  resting = false;
  /** time since the last stop (s) */
  moving = 0;
  /** the stroke was too long or too rough: the path starts anew at the next stop */
  lost = false;
  /** 'wall', 'ground' (screen up) or 'ceiling', from gravity at the first stop */
  surface: 'wall' | 'ground' | 'ceiling' | null = null;

  private buf: ImuSample[] = [];
  private rest: Rest | null = null;
  private R: M3 = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  private p = new Float64Array(3);
  private up = new Float64Array(3);
  /** forecast from the last stop */
  private live = { R: new Float64Array(9) as M3, v: new Float64Array(3), p: new Float64Array(3), t: 0 };
  /** recent moments of the present stop: gravity and rotation */
  private calm: { r: Rest; R: M3 }[] = [];
  private since: number | null = null;
  /** offset of the gyroscope, learned while the phone surely stands */
  private w0: [number, number, number] = [0, 0, 0];
  /** changes when the path starts anew */
  epoch = 0;

  get started() { return this.rest !== null; }
  /** present position (forecast while moving) and rotation */
  get pose() { return { p: this.live.p, R: this.live.R }; }

  /** returns true when a piece has just been finished */
  push(s: ImuSample): boolean {
    const b = this.buf;
    if (b.length && s.t <= b[b.length - 1].t) return false;
    if (b.length && s.t - b[b.length - 1].t > 0.25) { this.restart(); }
    b.push(s);
    if (this.rest) this.forecast(s);
    const still = this.isStill(s.t);
    if (!still) this.since = null;
    else this.since ??= s.t;
    if (!still || (!this.resting && s.t - this.since! < (this.lost ? RECOVER : SETTLE))) {
      if (this.resting) this.leaveRest(s.t);
      if (this.rest) {
        this.moving = s.t - this.rest.t;
        if (this.moving > MAX_STROKE) this.lost = true;
      } else if (b.length > 400) b.splice(0, b.length - 200);
      return false;
    }
    if (this.resting) { this.extendRest(); return false; }
    return this.arrive();
  }

  private restart() {
    this.buf = []; this.rest = null; this.resting = false; this.moving = 0; this.lost = false;
    this.pieces = []; this.p.fill(0); this.surface = null;
  }

  private mean(t0: number, t1: number) {
    const m = [0, 0, 0, 0, 0, 0], q = [0, 0, 0, 0, 0, 0];
    let n = 0;
    for (let i = this.buf.length - 1; i >= 0 && this.buf[i].t >= t0; i--) {
      const s = this.buf[i];
      if (s.t > t1) continue;
      const v = [s.fx, s.fy, s.fz, s.wx, s.wy, s.wz];
      for (let k = 0; k < 6; k++) { m[k] += v[k]; q[k] += v[k] * v[k]; }
      n++;
    }
    for (let k = 0; k < 6; k++) { m[k] /= n || 1; q[k] = Math.max(0, q[k] / (n || 1) - m[k] * m[k]); }
    return { n, m, acc: Math.sqrt(q[0] + q[1] + q[2]), gyro: Math.hypot(m[3], m[4], m[5]) + Math.sqrt(q[3] + q[4] + q[5]) };
  }

  private isStill(t: number) {
    if (t - this.buf[0].t < WINDOW) return false;
    const w = this.mean(t - WINDOW, t);
    if (w.n < 6) return false;
    if (w.acc < QUIET_ACC && w.gyro < QUIET_GYRO) {
      for (let i = 0; i < 3; i++) this.w0[i] += 0.05 * (w.m[3 + i] - this.w0[i]);
      return true;
    }
    if (w.acc > HELD_ACC || w.gyro > HELD_GYRO) return false;
    if (!this.rest || this.resting || this.lost) return true;
    // even motion feels like standing: the velocity decides. The error of the tilt that has crept in since the last
    // stop is known from gravity, and with it the velocity that it has pretended
    const T = t - this.rest.t, v = this.live.v, up = this.up, now = this.restNow();
    const { c, ang } = this.tiltError(this.live.R, now.f, now.g), k = 0.5 * T * now.g;
    // more tilt than the gyroscope can miss is not tilt, the phone is speeding up
    if (ang > TILT + TILT_RATE * T) return false;
    return Math.hypot(v[0] + k * (c[1] * up[2] - c[2] * up[1]), v[1] + k * (c[2] * up[0] - c[0] * up[2]), v[2] + k * (c[0] * up[1] - c[1] * up[0])) < Math.min(0.2, 0.08 + 0.04 * T);
  }

  /** rotation of the phone between two samples */
  private turn(a: ImuSample, b: ImuSample, sign = 1): M3 {
    const k = 0.5 * sign * (b.t - a.t), o = this.w0;
    return expRot((a.wx + b.wx - 2 * o[0]) * k, (a.wy + b.wy - 2 * o[1]) * k, (a.wz + b.wz - 2 * o[2]) * k);
  }

  /** small turn (rotation vector, surface axes) that brings the felt gravity onto the known vertical */
  private tiltError(R: M3, f: [number, number, number], g: number): { c: [number, number, number]; ang: number } {
    const up = this.up, m = [0, 1, 2].map((i) => (R[3 * i] * f[0] + R[3 * i + 1] * f[1] + R[3 * i + 2] * f[2]) / g);
    const c = [m[1] * up[2] - m[2] * up[1], m[2] * up[0] - m[0] * up[2], m[0] * up[1] - m[1] * up[0]];
    const sin = Math.hypot(c[0], c[1], c[2]), ang = Math.asin(Math.min(1, sin)), k = sin > 1e-9 ? ang / sin : 1;
    return { c: [k * c[0], k * c[1], k * c[2]], ang };
  }

  private restNow(): Rest {
    // gravity of the last moments, each sample turned into the phone axes at the end
    const b = this.buf, end = b.length - 1, t = b[end].t, f: [number, number, number] = [0, 0, 0];
    let Q: M3 = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]), n = 0;
    for (let i = end; i >= 0 && b[i].t >= t - WINDOW; i--) {
      if (i < end) Q = mul(Q, this.turn(b[i], b[i + 1], -1));
      for (let j = 0; j < 3; j++) f[j] += Q[3 * j] * b[i].fx + Q[3 * j + 1] * b[i].fy + Q[3 * j + 2] * b[i].fz;
      n++;
    }
    for (let j = 0; j < 3; j++) f[j] /= n;
    return { t, f, g: Math.hypot(f[0], f[1], f[2]) };
  }

  /** the phone has just come to a stop */
  private arrive(): boolean {
    const now = this.restNow();
    if (!this.rest || this.lost) {
      this.begin(now);
      return false;
    }
    const done = this.stroke(this.rest, now);
    if (!done) { this.begin(now); return false; }
    this.pieces.push(done);
    const n = done.t.length;
    this.p.set(done.p.subarray(3 * n - 3));
    this.R = done.R.slice(9 * n - 9);
    this.toRest(now);
    return true;
  }

  /** first stop, or a fresh start after a stroke that cannot be used */
  private begin(now: Rest) {
    const [x, y, z] = now.f, g = now.g || 1;
    const nz = z / g; // up along the normal of the screen
    this.surface = nz > 0.75 ? 'ground' : nz < -0.75 ? 'ceiling' : 'wall';
    // y of the surface in phone axes: up on a wall, the long side of the phone on the ground
    let ax = 0, ay = 1;
    if (this.surface === 'wall') { const h = Math.hypot(x, y) || 1; ax = x / h; ay = y / h; }
    this.R = new Float64Array([ay, -ax, 0, ax, ay, 0, 0, 0, 1]);
    for (let i = 0; i < 3; i++) this.up[i] = (this.R[3 * i] * x + this.R[3 * i + 1] * y + this.R[3 * i + 2] * z) / g;
    this.p.fill(0);
    this.pieces = [];
    this.lost = false;
    this.epoch++;
    this.toRest(now);
  }

  private toRest(now: Rest) {
    this.rest = now;
    this.resting = true;
    this.moving = 0;
    const keep = this.buf.findIndex((s) => s.t >= now.t - WINDOW);
    this.buf.splice(0, Math.max(0, keep));
    const R = this.R.slice(), p = this.p.slice();
    this.calm = [{ r: now, R }];
    this.pieces.push({ rest: true, t0: now.t - WINDOW, t1: now.t, t: new Float64Array([now.t]), p, R, sigma: 0 });
    if (this.pieces.length > 60) this.pieces.splice(0, this.pieces.length - 50);
    this.resetLive(now.t);
  }

  private resetLive(t: number) { this.live.R.set(this.R); this.live.p.set(this.p); this.live.v.fill(0); this.live.t = t; }

  /** the phone still stands: gravity and offsets follow the present, the position stays */
  private extendRest() {
    const b = this.buf, t = b[b.length - 1].t;
    this.pieces[this.pieces.length - 1].t1 = t;
    this.live.R.set(mul(this.live.R, this.turn(b[b.length - 2], b[b.length - 1])));
    this.live.v.fill(0); this.live.p.set(this.p); this.live.t = t;
    // once in a while is enough
    if (t - this.rest!.t > 0.1) {
      this.rest = this.restNow();
      const { c } = this.tiltError(this.live.R, this.rest.f, this.rest.g);
      this.R = mul(expRot(c[0], c[1], c[2]), this.live.R);
      this.live.R.set(this.R);
      this.calm.push({ r: this.rest, R: this.R });
      if (this.calm.length > 8) this.calm.shift();
      const keep = this.buf.findIndex((s) => s.t >= t - WINDOW - EARLY - 0.25);
      if (keep > 0) this.buf.splice(0, keep);
    }
  }

  private leaveRest(t: number) {
    this.resting = false;
    const from = [...this.calm].reverse().find((q) => q.r.t <= t - EARLY) ?? this.calm[0];
    this.rest = from.r; this.R = from.R;
    // the motion began a little before it was noticed: the forecast starts from the last sure moment of the stop
    this.resetLive(this.rest!.t);
    const wait = this.buf.filter((s) => s.t > this.rest!.t), all = this.buf;
    for (const s of wait) { this.buf = all.slice(0, all.indexOf(s) + 1); this.forecast(s); }
    this.buf = all;
    // the last window of the stop may already hold the first push of the hand
    const last = this.pieces[this.pieces.length - 1];
    last.t1 = Math.max(last.t0, this.rest!.t);
  }

  private forecast(s: ImuSample) {
    if (this.resting) return;
    const L = this.live, r = this.rest!, dt = s.t - L.t, b = this.buf;
    if (dt <= 0 || b.length < 2) return;
    const R = mul(L.R, this.turn(b[b.length - 2], s));
    L.R.set(R);
    for (let i = 0; i < 3; i++) {
      const a = R[3 * i] * s.fx + R[3 * i + 1] * s.fy + R[3 * i + 2] * s.fz - this.up[i] * r.g;
      L.p[i] += L.v[i] * dt + 0.5 * a * dt * dt;
      L.v[i] += a * dt;
    }
    L.t = s.t;
  }

  /** path between two stops, matched to both */
  private stroke(a: Rest, b: Rest): PathPiece | null {
    const s = this.buf.filter((q) => q.t >= a.t - 1e-9);
    const n = s.length;
    if (n < 5) return null;
    const t = new Float64Array(n), R = new Float64Array(9 * n), p = new Float64Array(3 * n);
    const T = s[n - 1].t - s[0].t;
    const Rs: M3[] = [this.R.slice()];
    t[0] = s[0].t;
    for (let i = 1; i < n; i++) {
      t[i] = s[i].t;
      Rs.push(mul(Rs[i - 1], this.turn(s[i - 1], s[i])));
    }
    // tilt at the end from gravity: small turn that brings the measured vertical onto the known one
    const up = this.up, { c, ang } = this.tiltError(Rs[n - 1], b.f, b.g);
    if (ang > 0.12) return null; // the rotation was not followed properly
    const v = new Float64Array(3 * n), acc = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) {
      const u = (t[i] - t[0]) / T;
      const Q = mul(expRot(c[0] * u, c[1] * u, c[2] * u), Rs[i]);
      R.set(Q, 9 * i);
      const g = a.g + u * (b.g - a.g);
      for (let j = 0; j < 3; j++) acc[3 * i + j] = Q[3 * j] * s[i].fx + Q[3 * j + 1] * s[i].fy + Q[3 * j + 2] * s[i].fz - up[j] * g;
    }
    for (let i = 1; i < n; i++) {
      const dt = t[i] - t[i - 1];
      for (let j = 0; j < 3; j++) v[3 * i + j] = v[3 * i - 3 + j] + 0.5 * dt * (acc[3 * i + j] + acc[3 * i - 3 + j]);
    }
    const end = [v[3 * n - 3], v[3 * n - 2], v[3 * n - 1]];
    // a wrong velocity at the end means an offset of the acceleration during the stroke
    if (Math.hypot(end[0], end[1], end[2]) > 0.25 + 0.15 * T) return null;
    for (let i = 0; i < n; i++) {
      const u = (t[i] - t[0]) / T;
      for (let j = 0; j < 3; j++) v[3 * i + j] -= end[j] * u;
    }
    p.set(this.p);
    let way = 0;
    for (let i = 1; i < n; i++) {
      const dt = t[i] - t[i - 1];
      let d2 = 0;
      for (let j = 0; j < 3; j++) { const d = 0.5 * dt * (v[3 * i + j] + v[3 * i - 3 + j]); p[3 * i + j] = p[3 * i - 3 + j] + d; d2 += d * d; }
      way += Math.sqrt(d2);
    }
    return { rest: false, t0: t[0], t1: t[n - 1], t, p, R, sigma: 0.002 + 0.01 * way + 0.0007 * T * T };
  }
}
