// Direct current beside a railway line (3 kV DC traction).
//
// The phone lies flat with its right edge towards the track, so in phone axes X points at the track,
// Y runs along it and Z points up. A long straight conductor along Y makes no field along Y:
//   X  comes almost only from the contact wire, because the rails lie at about the height of the phone,
//   Z  comes from the wire and the rails together,
// so the change of (X, Z) from the zero level gives both currents separately. They differ, because part
// of the return current leaves the rails and flows through the ground.
//
// Y changes only while a train stands or runs beside the phone (its iron, and the current going down
// through the locomotive). That marks a passage; the jump of the wire current across it is the current
// of the train, whichever side it is fed from.

import type { Sample } from './analysis';

/** averaging of the raw samples (s); removes sensor noise and any 50 Hz field */
export const RAIL_BLOCK = 0.25;
/** history kept (s) */
export const RAIL_KEEP = 900;
/** height of the contact wire above the rails (m) */
export const WIRE_HEIGHT = 5.5;
const HALF_GAUGE = 0.75;
/** slow drift of the phone's magnetometer within about a minute (µT, measured on an iPhone: 0.1–0.4) */
const DRIFT = 0.4;

export interface Vec { x: number; y: number; z: number }
/**
 * gap: samples were missing before this point, so the line must not be joined.
 * zero: the zero level that was valid then; a later Zero must not change the older part of the history.
 */
export interface RailPoint extends Vec { t: number; zero: Vec | null; gap?: boolean }
/** distance to the track axis (m); height of the phone above the top of the rails (m) */
export interface RailGeometry { distance: number; height: number }
/** currents in amperes; positive = to the left when facing the track */
export interface RailCurrents { wire: number; rail: number }
/** field just before and just after the train was beside the phone */
export interface RailPass { wall: number; t0: number; t1: number; before: Vec; after: Vec; zero: Vec }

/** field per ampere (µT/A) at the phone: [x, z] of the wire and of the two rails together */
function coefficients({ distance: d, height }: RailGeometry) {
  const of = (dx: number, dz: number) => { const r2 = dx * dx + dz * dz; return [(-0.2 * dz) / r2, (0.2 * dx) / r2]; };
  const wire = of(d, WIRE_HEIGHT - height);
  const a = of(d - HALF_GAUGE, -height), b = of(d + HALF_GAUGE, -height);
  return { wire, rail: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
}

/** currents from the change of the field */
export function railCurrents(v: Vec, zero: Vec, g: RailGeometry): RailCurrents {
  const { wire: w, rail: r } = coefficients(g);
  const x = v.x - zero.x, z = v.z - zero.z;
  const det = w[0] * r[1] - r[0] * w[1];
  return { wire: (x * r[1] - z * r[0]) / det, rail: (w[0] * z - w[1] * x) / det };
}

/** smallest wire current that stands out of the sensor drift at this distance (A, rounded up) */
export function railResolution(g: RailGeometry): number {
  const { wire: w, rail: r } = coefficients(g);
  const a = Math.abs((DRIFT * r[1]) / (w[0] * r[1] - r[0] * w[1]));
  const p = Math.pow(10, Math.floor(Math.log10(a)));
  return (a <= p ? 1 : a <= 2 * p ? 2 : a <= 5 * p ? 5 : 10) * p;
}

const median = (a: number[]) => { const s = [...a].sort((p, q) => p - q); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const medianOf = (a: Vec[]): Vec => ({ x: median(a.map((p) => p.x)), y: median(a.map((p) => p.y)), z: median(a.map((p) => p.z)) });
const meanOf = (a: Vec[]): Vec => {
  const s = { x: 0, y: 0, z: 0 };
  for (const p of a) { s.x += p.x / a.length; s.y += p.y / a.length; s.z += p.z / a.length; }
  return s;
};

/** a passage starts when Y leaves its level by more than this (µT) … */
const Y_START = 0.8;
/** … and by more than this share of the change across the track (a phone laid a little askew) */
const Y_SHARE = 0.35;
/** Y is calm when it stays within this range (µT) for CALM seconds */
const Y_CALM = 0.6;
const CALM = 3;
/** the level before the train is taken from this long before the start of the passage (s) */
const BEFORE = [6, 1.5];
/** two passages closer than this are the same train (s) */
const JOIN = 10;
const MAX_PASS = 240;

export class RailRecorder {
  points: RailPoint[] = [];
  passes: RailPass[] = [];
  zero: Vec | null = null;
  /** the field stayed changed along the track: the phone was moved, or a train stopped beside it */
  moved = false;
  /** times when that was so (the last one is open while `moved`): no currents there */
  invalid: [number, number][] = [];
  private block: { k: number; n: number; x: number; y: number; z: number } | null = null;
  private lastT = -Infinity;
  private gap = false;
  /** points before this time are not a reference for the next passage */
  private refFrom = -Infinity;
  private hit: number | null = null;
  private active: { t0: number; before: Vec } | null = null;

  /** a train is beside the phone, so the present values are not currents */
  get passing() { return this.active !== null; }

  push(s: Sample) {
    if (!(s.t > this.lastT)) return;
    if (s.t - this.lastT > 1.5 && this.lastT > -Infinity) { this.block = null; this.gap = true; }
    this.lastT = s.t;
    const k = Math.floor(s.t / RAIL_BLOCK);
    if (this.block && this.block.k !== k) this.close(this.block);
    if (!this.block || this.block.k !== k) this.block = { k, n: 0, x: 0, y: 0, z: 0 };
    const b = this.block;
    b.n++; b.x += s.x; b.y += s.y; b.z += s.z;
  }

  /** the present level becomes zero */
  setZero() {
    const last = this.since(3);
    if (last.length < 4) return;
    const first = !this.zero;
    this.zero = meanOf(last);
    if (first) for (const p of this.points) p.zero = this.zero;
    if (this.moved) this.invalid[this.invalid.length - 1][1] = last[last.length - 1].t;
    this.moved = false;
    this.active = null;
    this.hit = null;
    this.refFrom = last[0].t;
  }

  /** mean of the last second */
  now(): Vec | null { const a = this.since(1); return a.length ? meanOf(a) : null; }

  private since(sec: number) {
    const p = this.points, tEnd = p.length ? p[p.length - 1].t : 0;
    let i = p.length;
    while (i > 0 && p[i - 1].t > tEnd - sec + 1e-6) { i--; if (p[i].gap) break; }
    return p.slice(i);
  }
  private between(a: number, b: number) {
    const out: RailPoint[] = [];
    for (let i = this.points.length - 1; i >= 0 && this.points[i].t >= a; i--) {
      if (this.points[i].t <= b && this.points[i].t >= this.refFrom) out.push(this.points[i]);
      if (this.points[i].gap) break;
    }
    return out;
  }

  private close(b: { k: number; n: number; x: number; y: number; z: number }) {
    if (b.n < 3) return;
    const p: RailPoint = { t: (b.k + 0.5) * RAIL_BLOCK, x: b.x / b.n, y: b.y / b.n, z: b.z / b.n, zero: this.zero };
    if (this.gap) { p.gap = true; this.gap = false; this.active = null; this.hit = null; this.refFrom = p.t; }
    this.points.push(p);
    if (this.points[0].t < p.t - RAIL_KEEP - 30) this.points = this.points.filter((q) => q.t >= p.t - RAIL_KEEP);
    if (!this.zero && this.since(3).length >= 3 / RAIL_BLOCK) this.setZero();
    this.detect(p.t);
  }

  private detect(t: number) {
    const cur = meanOf(this.points.slice(-2));
    if (!this.active) {
      const ref = this.between(t - 10, t - 1.5);
      if (ref.length < 8) { this.hit = null; return; }
      const m = medianOf(ref);
      const off = Math.abs(cur.y - m.y) > Math.max(Y_START, Y_SHARE * Math.hypot(cur.x - m.x, cur.z - m.z));
      if (!off) { this.hit = null; return; }
      if (this.hit === null) { this.hit = t; return; }
      const before = this.between(this.hit - BEFORE[0], this.hit - BEFORE[1]);
      this.active = { t0: this.hit, before: medianOf(before.length >= 4 ? before : ref) };
      this.hit = null;
      return;
    }
    const { t0, before } = this.active;
    if (t - t0 < CALM + 1) return;
    const last = this.since(CALM);
    const y2 = last.slice(1).map((p, i) => (p.y + last[i].y) / 2);
    const calm = Math.max(...y2) - Math.min(...y2) < Y_CALM;
    if (!calm && t - t0 < MAX_PASS) return;
    this.active = null;
    this.refFrom = t - CALM;
    const after = medianOf(last);
    if (!calm || Math.abs(after.y - before.y) > Math.max(Y_START, Y_SHARE * Math.hypot(after.x - before.x, after.z - before.z))) {
      if (!this.moved) this.invalid.push([t0, Infinity]);
      this.moved = true;
      return;
    }
    if (!this.zero || this.moved) return;
    const prev = this.passes[this.passes.length - 1];
    // a long train: its later cars may start a new passage; the level before the first one counts
    if (prev && t0 - prev.t1 < JOIN) { prev.after = after; prev.t1 = t - CALM; return; }
    this.passes.push({ wall: Date.now() - (t - t0) * 1000, t0, t1: t - CALM, before, after, zero: this.zero });
    if (this.passes.length > 20) this.passes.shift();
  }
}
