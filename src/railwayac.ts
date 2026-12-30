// Alternating current beside a railway line (15 kV 16.7 Hz, 25 kV 50 or 60 Hz).
//
// The geometry is the same as for direct current (see railway.ts), but the field is taken only at the
// frequency of the line. The constant field, the drift of the sensor and the iron of the train then do
// not matter, so no zero is needed and much smaller currents can be seen.
//
// Each point holds the field at the three frequencies as phasors (cosine and sine part) against a clock
// of the nominal frequency. All currents flow in the direction of the track, so the horizontal phasors
// lie on one line across it. Beside the locomotive the current also flows down from the contact wire to
// the rails; only that gives a phasor along the track, and it marks the passage.

import type { Sample } from './analysis';
import { coefficients, type RailGeometry, type Vec } from './railgeometry.ts';
import type { RailPoint, RailPose } from './railway';

/** frequencies that are followed at the same time (Hz) */
export const RAIL_FREQS = [16.7, 50, 60] as const;
/** what flows in the contact wire: direct current, or index into RAIL_FREQS */
export type RailSystem = 'dc' | 0 | 1 | 2;
/** length of the samples used for one phasor (s); 50 Hz lies close to half the sampling rate and needs about this much */
export const AC_SPAN = 1;

/** phasor of the field: [x cos, x sin, y cos, y sin, z cos, z sin] (µT, amplitude) */
export type Phasor = number[];

/**
 * Least squares fit of level, slope and one sine for each axis. The slope is there because the iron of a
 * passing train changes the constant field quickly.
 */
export function phasorOf(s: Sample[], f: number): Phasor | null {
  const n = s.length;
  if (n < 24) return null;
  const mid = (s[0].t + s[n - 1].t) / 2, half = Math.max(1e-6, (s[n - 1].t - s[0].t) / 2);
  const M = [0, 0, 0, 0].map(() => [0, 0, 0, 0, 0, 0, 0]);
  const w = 2 * Math.PI * f;
  for (const p of s) {
    const a = w * p.t, row = [1, (p.t - mid) / half, Math.cos(a), Math.sin(a)];
    for (let i = 0; i < 4; i++) {
      for (let j = i; j < 4; j++) M[i][j] += row[i] * row[j];
      M[i][4] += row[i] * p.x; M[i][5] += row[i] * p.y; M[i][6] += row[i] * p.z;
    }
  }
  for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) M[i][j] = M[j][i];
  for (let i = 0; i < 4; i++) {
    // the smallest pivot tells whether the samples can tell the sine apart from the rest
    if (M[i][i] < 0.02 * n) return null;
    for (let k = 0; k < 4; k++) {
      if (k === i) continue;
      const q = M[k][i] / M[i][i];
      for (let j = i; j < 7; j++) M[k][j] -= q * M[i][j];
    }
  }
  const v = (i: number, c: number) => M[i][c] / M[i][i];
  return [v(2, 4), v(3, 4), v(2, 5), v(3, 5), v(2, 6), v(3, 6)];
}

type Complex = [number, number];
const abs = (c: Complex) => Math.hypot(c[0], c[1]);
/** part of the phasor in one direction */
const along = (p: Phasor, d: Vec): Complex => [p[0] * d.x + p[2] * d.y + p[4] * d.z, p[1] * d.x + p[3] * d.y + p[5] * d.z];
const DEG = Math.PI / 180;

export interface AcPoint { t: number; wire: number; rail: number; gap?: boolean; faint?: boolean }
/** currents in amperes RMS; train = change of the current across the passage, with the phase taken into account */
export interface AcPass { t0: number; t1: number; before: number; after: number; train: number }
export interface AcView {
  points: AcPoint[]; passes: AcPass[];
  /** turn of the phone about the vertical (degrees), when known */
  yaw: number | null; turned: boolean;
  /** times when a train was beside the phone or the phone was moved */
  bands: [number, number][];
  /** a train is beside the phone now, for this long (s) */
  passingFor: number | null;
}

/** smallest current that stands out of the noise at this distance (A RMS, rounded up) */
export function acResolution(g: RailGeometry): number {
  const { wire: w, rail: r } = coefficients(g);
  const a = Math.abs((AC_NOISE * r[1]) / (w[0] * r[1] - r[0] * w[1]));
  const p = Math.pow(10, Math.floor(Math.log10(a)));
  return (a <= p ? 1 : a <= 2 * p ? 2 : a <= 5 * p ? 5 : 10) * p;
}

/** noise of one phasor (µT RMS), with some reserve */
const AC_NOISE = 0.06;
/** the phasor along the track marks a passage when it exceeds this (µT, amplitude) … */
const SIDE_MIN = 0.12;
/** … and this share of the phasor across the track */
const SIDE_SHARE = 0.12;
/** a phasor along the track that lasts longer than this comes from the surroundings (s) */
const MAX_BESIDE = 300;
/** crossings closer than this belong to one train (s): more locomotives or driven cars */
const JOIN = 8;
/** the levels before and after are taken from this far from the passage (s) */
const NEAR = 1.25, FAR = 5;
const MAX_YAW = 60 * DEG;
/** field that is enough to learn the direction of the track (µT², summed over the points) */
const LEARN = 20;

/** history of the currents at one frequency, with the passages found in it */
export function acView(points: RailPoint[], fi: 0 | 1 | 2, g: RailGeometry): AcView {
  const n = points.length;
  const { wire: w, rail: r } = coefficients(g), det = w[0] * r[1] - r[0] * w[1];
  const across = new Float64Array(n), side = new Float64Array(n);
  const wire: Complex[] = new Array(n), rail = new Float64Array(n);
  const beside = new Uint8Array(n);
  let yaw = 0, sure = false, turned = false;
  const compute = (from: number, to: number, pose: RailPose) => {
    const c = Math.cos(yaw), s = Math.sin(yaw), R = pose.right, L = pose.left;
    const ax: Vec = { x: R.x * c + L.x * s, y: R.y * c + L.y * s, z: R.z * c + L.z * s };
    const ay: Vec = { x: L.x * c - R.x * s, y: L.y * c - R.y * s, z: L.z * c - R.z * s };
    for (let i = from; i < to; i++) {
      const p = points[i].ac?.[fi];
      if (!p) { wire[i] = [0, 0]; continue; }
      const x = along(p, ax), y = along(p, ay), z = along(p, pose.up);
      side[i] = abs(y);
      across[i] = Math.hypot(abs(x), abs(z));
      wire[i] = [(x[0] * r[1] - z[0] * r[0]) / det, (x[1] * r[1] - z[1] * r[0]) / det];
      rail[i] = Math.hypot(w[0] * z[0] - w[1] * x[0], w[0] * z[1] - w[1] * x[1]) / Math.abs(det);
    }
  };
  const mark = (from: number, to: number) => {
    // a steady phasor along the track comes from other lines, so only its rise above the last 20 s without a train counts
    const B = 8, calm: number[] = [];
    let since = -1;
    const mean = (i: number) => { let m = 0, k = 0; for (let j = i; j < Math.min(to, i + B); j++) { m += side[j]; k++; } return m / k; };
    let base = Infinity;
    for (let i = from; i < Math.min(to, from + 5 * B); i += B) base = Math.min(base, mean(i));
    for (let i = from; i < to; i += B) {
      let any = false;
      for (let j = i; j < Math.min(to, i + B); j++) {
        beside[j] = side[j] - base > Math.max(SIDE_MIN, SIDE_SHARE * across[j]) ? 1 : 0;
        if (beside[j]) any = true;
      }
      if (any && since < 0) since = points[i].t;
      if (!any) since = -1;
      if (any && points[i].t - since < MAX_BESIDE) continue;
      calm.push(mean(i));
      if (calm.length > 10) calm.shift();
      const c = calm.slice(0, Math.max(1, calm.length - 1)).sort((p, q) => p - q);
      base = c[c.length >> 1];
    }
  };
  // every position of the phone has its own axes and its own turn
  for (let i = 0; i < n;) {
    const pose = points[i].pose;
    let j = i + 1;
    while (j < n && points[j].pose === pose) j++;
    if (pose) {
      yaw = 0; sure = false; turned = Math.abs(pose.up.x) > 0.87;
      for (let pass = 0; pass < 3; pass++) {
        let rr = 0, ll = 0, rl = 0;
        for (let k = i; k < j; k++) {
          const p = points[k].ac?.[fi];
          if (!p || points[k].loose || (pass && beside[k])) continue;
          const a = along(p, pose.right), b = along(p, pose.left), q = a[0] * a[0] + a[1] * a[1] + b[0] * b[0] + b[1] * b[1];
          if (q < 0.03) continue;
          rr += a[0] * a[0] + a[1] * a[1]; ll += b[0] * b[0] + b[1] * b[1]; rl += a[0] * b[0] + a[1] * b[1];
        }
        if (rr + ll > LEARN) {
          const a = 0.5 * Math.atan2(2 * rl, rr - ll);
          sure = Math.abs(a) <= MAX_YAW;
          turned = !sure;
          yaw = sure ? a : 0;
        }
        compute(i, j, pose);
        mark(i, j);
      }
    }
    i = j;
  }

  const RMS = Math.SQRT1_2;
  const out: AcPoint[] = [];
  let broken = false;
  for (let i = 0; i < n; i++) {
    if (points[i].gap) broken = true;
    if (!points[i].pose || !points[i].ac?.[fi]) continue;
    // a short lack of samples does not break the line
    if (out.length && points[i].t - out[out.length - 1].t > 1.6) broken = true;
    out.push({ t: points[i].t, wire: abs(wire[i]) * RMS, rail: rail[i] * RMS, gap: broken, faint: points[i].loose });
    broken = false;
  }

  // level of the current in a time span: phasor at the middle of the span and its frequency error (Hz)
  const level = (a: number, b: number) => {
    const at: number[] = [];
    for (let i = 0; i < n; i++) if (points[i].t >= a && points[i].t <= b && points[i].pose && points[i].ac?.[fi] && !points[i].loose) at.push(i);
    if (at.length < 4) return null;
    let re = 0, im = 0, steps = 0;
    for (let k = 1; k < at.length; k++) {
      const p = wire[at[k - 1]], q = wire[at[k]];
      re += q[0] * p[0] + q[1] * p[1]; im += q[1] * p[0] - q[0] * p[1];
      steps += points[at[k]].t - points[at[k - 1]].t;
    }
    // cosine and sine parts turn backwards when the real frequency is higher
    const df = Math.atan2(im, re) / (2 * Math.PI * (steps / (at.length - 1))), mid = (points[at[0]].t + points[at[at.length - 1]].t) / 2;
    const c: Complex = [0, 0];
    let power = 0;
    for (const i of at) {
      const q = -2 * Math.PI * df * (points[i].t - mid), v = wire[i];
      c[0] += (v[0] * Math.cos(q) - v[1] * Math.sin(q)) / at.length;
      c[1] += (v[0] * Math.sin(q) + v[1] * Math.cos(q)) / at.length;
      power += (v[0] * v[0] + v[1] * v[1]) / at.length;
    }
    return { c, df, mid, rms: Math.sqrt(power) * RMS };
  };
  const passes: AcPass[] = [], bands: [number, number][] = [];
  let passingFor: number | null = null;
  for (let i = 0; i < n; i++) {
    if (points[i].loose) {
      const from = points[i].t;
      while (i + 1 < n && points[i + 1].loose) i++;
      bands.push([from, points[i].t]);
      continue;
    }
    if (!beside[i]) continue;
    let k = i;
    for (let j = i + 1; j < n && points[j].t - points[k].t < JOIN; j++) if (beside[j] && !points[j].loose) k = j;
    // one point may be a disturbance; a passage lasts longer because every phasor takes a second of samples
    let count = 0;
    for (let j = i; j <= k; j++) count += beside[j];
    const t0 = points[i].t - AC_SPAN / 2, t1 = points[k].t + AC_SPAN / 2;
    if (count >= 3) bands.push([t0, t1]);
    if (count >= 3 && points[n - 1].t < t1 + NEAR) passingFor = points[n - 1].t - t0;
    if (count >= 3 && points[n - 1].t > t1 + FAR) {
      const b = level(t0 - FAR, t0 - NEAR + 0.5), a = level(t1 + NEAR - 0.5, t1 + FAR);
      if (a && b) {
        const weight = (q: { rms: number }) => q.rms * q.rms;
        const df = (a.df * weight(a) + b.df * weight(b)) / (weight(a) + weight(b) || 1);
        const q = 2 * Math.PI * df * (a.mid - b.mid);
        const br = b.c[0] * Math.cos(q) - b.c[1] * Math.sin(q), bi = b.c[0] * Math.sin(q) + b.c[1] * Math.cos(q);
        passes.push({ t0, t1, before: b.rms, after: a.rms, train: Math.hypot(a.c[0] - br, a.c[1] - bi) * RMS });
      }
    }
    i = k;
  }
  return { points: out, passes, yaw: sure ? Math.abs(yaw) / DEG : null, turned, bands, passingFor };
}

/**
 * Finds out what flows in the contact wire: the horizontal field that lasts at least 8 s, separately for
 * the direct current and for each frequency.
 */
export class SystemFinder {
  /** largest lasting field (µT; RMS for alternating) */
  dc = 0;
  ac = [0, 0, 0];
  private last: number[][] = [];

  /** dc: change of the constant field from zero, null when it is not a current (no zero, train beside the phone) */
  push(dc: number | null, ac: number[]) {
    this.last.push([dc ?? 0, ...ac]);
    if (this.last.length > 32) this.last.shift();
    if (this.last.length < 32) return;
    const least = [0, 1, 2, 3].map((k) => Math.min(...this.last.map((v) => v[k])));
    this.dc = Math.max(this.dc, least[0]);
    this.ac = this.ac.map((v, k) => Math.max(v, least[k + 1]));
  }
  /** after the phone was moved */
  pause() { this.last = []; }

  system(): RailSystem | null {
    const k = this.ac.indexOf(Math.max(...this.ac)) as 0 | 1 | 2;
    const found = this.ac[k] > 0.08;
    // The iron of a train that stands beside the phone also gives a constant field, and near a direct current
    // line there is always some 50 Hz from other lines. At 16.7 Hz there is nothing but the railway.
    if (this.dc > 0.6 && (!found || this.dc > (k === 0 ? 10 : 3) * this.ac[k])) return 'dc';
    return found ? k : null;
  }
}
