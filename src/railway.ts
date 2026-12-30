// Direct current beside a railway line (3 kV DC traction). Alternating current: railwayac.ts, fed from here.
//
// The right edge of the phone faces the track, roughly. Gravity gives the tilt and the field itself the
// turn about the vertical (see learn), so the changes of the field are known in the axes of the track:
// X points at the track, Y runs along it and Z points up. A long straight conductor along Y makes no
// field along Y:
//   X  comes almost only from the contact wire, because the rails lie at about the height of the phone,
//   Z  comes from the wire and the rails together,
// so the change of (X, Z) from the zero level gives both currents separately. They differ, because part
// of the return current leaves the rails and flows through the ground.
//
// Y changes only while a train stands or runs beside the phone (its iron, and the current going down
// through the locomotive). That marks a passage; the jump of the wire current across it is the current
// of the train, whichever side it is fed from.
//
// The magnetometer has a large constant offset of its own in the axes of the phone. So only changes of
// the field may be turned into the axes of the track, and a moved phone needs a new zero.

import type { Sample } from './analysis';
import { coefficients, type RailGeometry, type Vec } from './railgeometry.ts';
import { AC_SPAN, phasorOf, RAIL_FREQS, SystemFinder, type Phasor } from './railwayac.ts';

export type { RailGeometry, Vec } from './railgeometry.ts';

/** averaging of the raw samples (s); removes sensor noise and any 50 Hz field */
export const RAIL_BLOCK = 0.25;
/** history kept (s) */
export const RAIL_KEEP = 900;
/** slow drift of the phone's magnetometer within about a minute (µT, measured on an iPhone: 0.1–0.4) */
const DRIFT = 0.4;

/**
 * Position of the phone: unit vectors in phone axes for the horizontal direction of the right edge, the
 * horizontal direction 90° to the left of it, and up.
 */
export interface RailPose { right: Vec; left: Vec; up: Vec }
/** the field that counts as no current, with the position of the phone at that time */
export interface RailZero extends Vec, RailPose {
  /** angle from `right` to the direction of the track, towards `left` (rad) */
  yaw: number;
  /** yaw is known from the field; until then it is 0 */
  sure: boolean;
}
/** motion sensors: `up` is opposite to gravity (any length), `w` the rotation rate (rad/s), both in phone axes */
export interface RailMotion { t: number; up: Vec; w: Vec }
/**
 * gap: samples were missing before this point, so the line must not be joined.
 * zero: the zero level that was valid then; a later Zero must not change the older part of the history.
 */
export interface RailPoint extends Vec {
  t: number; zero: RailZero | null; gap?: boolean;
  /** field at each of RAIL_FREQS, and the position of the phone for it (alternating current needs no zero) */
  ac?: (Phasor | null)[]; pose?: RailPose | null;
  /** the phone was being moved */
  loose?: boolean;
}
/** currents in amperes; positive = to the left when facing the track */
export interface RailCurrents { wire: number; rail: number }
/** field just before and just after the train was beside the phone */
export interface RailPass { wall: number; t0: number; t1: number; before: Vec; after: Vec; zero: RailZero }

const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y + a.z * b.z;
const unit = (a: Vec): Vec => { const n = Math.hypot(a.x, a.y, a.z); return { x: a.x / n, y: a.y / n, z: a.z / n }; };
const DEG = Math.PI / 180;

/** axes of a phone that has `up` upwards */
function poseWith(up: Vec): RailPose {
  const u = unit(up);
  // right edge upwards or downwards: it has no usable horizontal direction, take the top edge instead
  const e: Vec = Math.abs(u.x) < 0.98 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }, k = dot(e, u);
  const r = unit({ x: e.x - k * u.x, y: e.y - k * u.y, z: e.z - k * u.z });
  return { up: u, right: r, left: { x: u.y * r.z - u.z * r.y, y: u.z * r.x - u.x * r.z, z: u.x * r.y - u.y * r.x } };
}

/** change of the field from zero in the axes of the track (x towards it, y along it, z up) */
export function trackAxes(v: Vec, zero: RailZero): Vec {
  const d = { x: v.x - zero.x, y: v.y - zero.y, z: v.z - zero.z };
  const r = dot(d, zero.right), l = dot(d, zero.left), c = Math.cos(zero.yaw), s = Math.sin(zero.yaw);
  return { x: r * c + l * s, y: l * c - r * s, z: dot(d, zero.up) };
}

/** currents from the change of the field */
export function railCurrents(v: Vec, zero: RailZero, g: RailGeometry): RailCurrents {
  const { wire: w, rail: r } = coefficients(g);
  const { x, z } = trackAxes(v, zero);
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
/** … and by more than this share of the change across the track, while the turn of the phone is not known and after */
const Y_SHARE = 0.35, Y_SHARE_SURE = 0.15;
/** a passage took the field at least this far (µT) from the line of the currents */
const OFF_LINE = 0.5;
/** the field of the train and the turn of the phone may cancel out at first, so the passage is noticed late (s) */
const EARLY = 1.5;
/** Y is calm when it stays within this range (µT) for CALM seconds */
const Y_CALM = 0.6;
const CALM = 3;
/** the level before the train is taken from this long before the start of the passage (s) */
const BEFORE = [6, 1.5];
/** two passages closer than this are the same train (s) */
const JOIN = 10;
/** a train that stands beside the phone longer than this counts as a part of the surroundings (s) */
const MAX_PASS = 600;
/** largest turn of the phone about the vertical that is corrected; without motion sensors it could be a moved phone */
const MAX_YAW = 60 * DEG, MAX_YAW_BLIND = 30 * DEG;
/** the phone was moved: change of the tilt, turn about the vertical */
const MOVED_TILT = 1.5 * DEG, MOVED_YAW = 3 * DEG;
/** the phone is moved so soon after zero while it is being laid down (s) */
const SETTLE = 20;
/** field changes smaller than this say nothing about the turn (µT, drift of the sensor) */
const LEARN_MIN = 1.5;
/** weight of the assumption that the right edge faces the track (µT² summed over the points) */
const LEARN_PRIOR = 80;

export class RailRecorder {
  points: RailPoint[] = [];
  passes: RailPass[] = [];
  zero: RailZero | null = null;
  /** the phone was moved after zero, so the zero no longer holds */
  moved = false;
  /** the right edge does not face the track (or points up or down), so the currents are not usable */
  turned = false;
  /** times when that was so (the last one is open while `moved`): no currents there */
  invalid: [number, number][] = [];
  private block: { k: number; n: number; x: number; y: number; z: number } | null = null;
  private lastT = -Infinity;
  private gap = false;
  /** points before this time are not a reference for the next passage */
  private refFrom = -Infinity;
  private hit: number | null = null;
  private active: { t0: number; before: Vec } | null = null;
  private zeroAt = -Infinity;
  /** a new zero is taken as soon as the phone is at rest */
  private wantZero = false;
  private blocks = 0;
  /** motion: up averaged over about 0.5 s and 2 s, turn about the vertical, time since the phone is still */
  private up: Vec | null = null;
  private upSlow: Vec | null = null;
  private turn = 0;
  private motionT = 0;
  private stillFrom = 0;
  /** alternating current: samples for the next phasor, position of the phone, search for the kind of current */
  private raw: Sample[] = [];
  private pose: RailPose | null = null;
  private lastPose: RailPose | null = null;
  readonly finder = new SystemFinder();
  /** clock time minus sensor time (s) */
  wallShift = 0;

  /** a train is beside the phone, so the present values are not currents */
  get passing() { return this.active !== null; }
  /** … for so long (s) */
  get passingFor() { return this.active ? this.lastT - this.active.t0 : 0; }
  /** waiting for the phone to be at rest */
  get waiting() { return !this.zero || this.wantZero; }

  push(s: Sample) {
    if (!(s.t > this.lastT)) return;
    if (s.t - this.lastT > 1.5 && this.lastT > -Infinity) { this.block = null; this.gap = true; }
    this.lastT = s.t;
    this.raw.push(s);
    const k = Math.floor(s.t / RAIL_BLOCK);
    if (this.block && this.block.k !== k) this.close(this.block);
    if (!this.block || this.block.k !== k) this.block = { k, n: 0, x: 0, y: 0, z: 0 };
    const b = this.block;
    b.n++; b.x += s.x; b.y += s.y; b.z += s.z;
  }

  /** motion sensors: the tilt for the axes of the track, and whether the phone was moved */
  motion(m: RailMotion) {
    const n = Math.hypot(m.up.x, m.up.y, m.up.z), dt = m.t - this.motionT;
    if (!(n > 0) || !(dt > 0)) return;
    const u = unit(m.up);
    this.motionT = m.t;
    if (!this.up || !this.upSlow || dt > 1) { this.up = u; this.upSlow = u; this.stillFrom = m.t; return; }
    const mix = (a: Vec, tau: number): Vec => { const k = 1 - Math.exp(-dt / tau); return { x: a.x + k * (u.x - a.x), y: a.y + k * (u.y - a.y), z: a.z + k * (u.z - a.z) }; };
    this.up = mix(this.up, 0.5);
    this.upSlow = mix(this.upSlow, 2);
    const angle = (a: Vec, b: Vec) => Math.acos(Math.min(1, dot(unit(a), unit(b))));
    const turning = Math.hypot(m.w.x, m.w.y, m.w.z) > 0.15;
    if (turning && !this.pose) { this.up = u; this.upSlow = u; } // do not average over the old position
    if (turning || angle(this.up, this.upSlow) > MOVED_TILT / 2) this.stillFrom = m.t;
    // turn about the vertical: slow rates are the offset of the gyroscope, vibration cancels out
    const w = dot(m.w, this.up);
    this.turn = this.turn * Math.exp(-dt / 10) + (Math.abs(w) > 0.02 ? w * dt : 0);
    const ref = this.pose ?? this.zero;
    if (!ref || !(Math.abs(this.turn) > MOVED_YAW || angle(this.up, ref.up) > MOVED_TILT)) return;
    if (this.pose) {
      this.pose = null;
      this.finder.pause();
      for (let i = this.points.length - 1; i >= 0 && this.points[i].t > this.lastT - 1; i--) this.points[i].loose = true;
    }
    if (this.zero && !this.moved) this.markMoved(this.lastT - 1);
  }

  private markMoved(from: number) {
    this.active = null;
    this.hit = null;
    if (this.lastT - this.zeroAt < SETTLE) {
      // still being laid down: a new zero is taken when the phone is at rest
      this.wantZero = true;
      if (!this.points.length || this.points[0].t > this.lastT - SETTLE - 5) { this.zero = null; this.points = []; return; }
    }
    this.moved = true;
    this.invalid.push([from, Infinity]);
  }

  /** at rest for the last 3 s (always, when there are no motion sensors) */
  private atRest() { return !this.up || this.motionT - this.stillFrom > 3; }

  /** the present level becomes zero; after the phone was moved, as soon as it is at rest */
  setZero() {
    const last = this.since(3);
    if (last.length < 4 || ((!this.zero || this.moved) && !this.atRest())) { this.wantZero = true; return; }
    this.wantZero = false;
    const old = this.zero, v = meanOf(last);
    this.zero = { ...v, ...poseWith(this.upSlow ?? { x: 0, y: 0, z: 1 }), yaw: 0, sure: false };
    // the phone still lies as before: what is known about its position stays
    if (old && !this.moved) this.zero = { ...old, ...v };
    else this.turned = Math.abs(this.zero.up.x) > 0.87;
    // before that the phone was being laid down
    if (!old) { this.points = last; for (const p of last) { p.zero = this.zero; p.pose = this.pose; p.loose = !this.pose; } }
    if (this.moved) this.invalid[this.invalid.length - 1][1] = last[last.length - 1].t;
    this.moved = false;
    this.turn = 0;
    this.zeroAt = last[last.length - 1].t;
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
    this.wallShift = Date.now() / 1000 - this.lastT;
    if (!this.pose && this.atRest() && this.since(3).length >= 3 / RAIL_BLOCK - 1) { this.pose = this.lastPose = poseWith(this.upSlow ?? { x: 0, y: 0, z: 1 }); this.turn = 0; }
    p.pose = this.pose ?? this.lastPose;
    if (!this.pose) p.loose = true;
    // the phasors come from the last second, so they are late by about 0.4 s
    const cut = (b.k + 1) * RAIL_BLOCK - AC_SPAN;
    this.raw = this.raw.filter((s) => s.t >= cut);
    const used = this.raw.filter((s) => s.t < cut + AC_SPAN);
    // the phone leaves out samples now and then; the fit needs most of the span, not every sample
    if (used.length && used[used.length - 1].t - used[0].t > 0.65 * AC_SPAN) p.ac = RAIL_FREQS.map((f) => phasorOf(used, f));
    if (this.gap) { p.gap = true; this.gap = false; this.active = null; this.hit = null; this.refFrom = p.t; }
    this.points.push(p);
    if (this.points[0].t < p.t - RAIL_KEEP - 30) this.points = this.points.filter((q) => q.t >= p.t - RAIL_KEEP);
    if (this.waiting && this.atRest() && this.since(3).length >= 3 / RAIL_BLOCK) this.setZero();
    this.find(p);
    if (!this.zero || this.moved) return;
    this.detect(p.t);
    if (++this.blocks % 10 === 0 && !this.active) this.learn();
  }

  private find(p: RailPoint) {
    if (!this.pose || !p.ac) return;
    const flat = (v: Vec) => Math.hypot(dot(v, this.pose!.right), dot(v, this.pose!.left));
    const ac = p.ac.map((q) => (q ? Math.hypot(flat({ x: q[0], y: q[2], z: q[4] }), flat({ x: q[1], y: q[3], z: q[5] })) * Math.SQRT1_2 : 0));
    const dc = this.zero && !this.moved && !this.active ? flat({ x: p.x - this.zero.x, y: p.y - this.zero.y, z: p.z - this.zero.z }) : null;
    this.finder.push(dc, ac);
  }

  /**
   * Turn of the phone about the vertical. Whatever the currents in the wire and the rails are, the
   * horizontal part of their field always lies on one line across the track, so the direction in which
   * the field changed while no train was beside the phone shows where the track is.
   */
  private learn() {
    const z = this.zero!;
    let rr = LEARN_PRIOR, ll = 0, rl = 0;
    for (const p of this.points) {
      if (p.zero !== z || this.passes.some((q) => p.t > q.t0 - 2 && p.t < q.t1)) continue;
      const d = { x: p.x - z.x, y: p.y - z.y, z: p.z - z.z }, r = dot(d, z.right), l = dot(d, z.left);
      if (r * r + l * l < LEARN_MIN * LEARN_MIN) continue;
      rr += r * r; ll += l * l; rl += r * l;
    }
    if (rr + ll < 3 * LEARN_PRIOR) return;
    const a = 0.5 * Math.atan2(2 * rl, rr - ll);
    this.turned = Math.abs(a) > MAX_YAW || Math.abs(z.up.x) > 0.87;
    if (Math.abs(a) > (this.up ? MAX_YAW : MAX_YAW_BLIND)) return;
    z.yaw = a;
    z.sure = true;
  }

  private detect(t: number) {
    const z = this.zero!, share = z.sure ? Y_SHARE_SURE : Y_SHARE;
    const axes = (v: Vec) => trackAxes(v, z);
    if (!this.active) {
      const cur = axes(meanOf(this.points.slice(-2)));
      const ref = this.between(t - 10, t - 1.5);
      if (ref.length < 8) { this.hit = null; return; }
      const m = axes(medianOf(ref));
      const off = Math.abs(cur.y - m.y) > Math.max(Y_START, share * Math.hypot(cur.x - m.x, cur.z - m.z));
      if (!off) { this.hit = null; return; }
      if (this.hit === null) { this.hit = t; return; }
      const before = this.between(this.hit - BEFORE[0], this.hit - BEFORE[1]);
      this.active = { t0: this.hit, before: medianOf(before.length >= 4 ? before : ref) };
      this.hit = null;
      return;
    }
    const { t0, before } = this.active;
    if (t - t0 < CALM + 1) return;
    const smooth = (a: Vec[]) => a.slice(1).map((p, i) => axes({ x: (p.x + a[i].x) / 2, y: (p.y + a[i].y) / 2, z: (p.z + a[i].z) / 2 }));
    const last = this.since(CALM), after = medianOf(last);
    const b = axes(before), e = axes(after), dx = e.x - b.x, dy = e.y - b.y;
    // While the turn of the phone is not known, a change of the current looks like a change along the track too.
    // It still lies on one line through the level before; the field of a train does not.
    let dir = 0;
    if (!z.sure && Math.hypot(dx, dy) > LEARN_MIN) {
      const q = Math.atan(dy / dx);
      if (Math.abs(q) < (this.up ? MAX_YAW : MAX_YAW_BLIND)) dir = q;
    }
    const off = (p: Vec) => (p.y - b.y) * Math.cos(dir) - (p.x - b.x) * Math.sin(dir);
    const y = smooth(last).map(off);
    const calm = Math.max(...y) - Math.min(...y) < Y_CALM;
    if (!calm || Math.abs(off(e)) > Math.max(Y_START, share * Math.hypot(dx, dy, e.z - b.z))) {
      if (calm && !this.up) { this.markMoved(t0); return; } // no motion sensors: most likely the phone was moved
      if (t - t0 > MAX_PASS) { this.active = null; this.refFrom = t - CALM; }
      return;
    }
    this.active = null;
    this.refFrom = t - CALM;
    // the field never left the line: only the current has changed, there was no train
    const beside = smooth(this.points.filter((p) => p.zero === z && p.t >= t0 - EARLY && p.t <= t - CALM));
    if (!beside.some((p) => Math.abs(off(p)) > OFF_LINE)) { this.learn(); return; }
    const prev = this.passes[this.passes.length - 1];
    // a long train: its later cars may start a new passage; the level before the first one counts
    if (prev && t0 - prev.t1 < JOIN && prev.zero === z) { prev.after = after; prev.t1 = t - CALM; return; }
    this.passes.push({ wall: Date.now() - (t - t0) * 1000, t0, t1: t - CALM, before, after, zero: z });
    if (this.passes.length > 20) this.passes.shift();
  }

  /** tilt of the phone, and its turn about the vertical when known (degrees) */
  position() {
    const z = this.zero;
    return z && { tilt: Math.acos(Math.min(1, Math.abs(z.up.z))) / DEG, yaw: z.sure ? Math.abs(z.yaw) / DEG : null };
  }
}
