// Where does a cable run behind the wall or under the ground: position, direction and depth from the alternating
// field, measured along the path of the phone (src/deadreckon.ts).
//
// Field of a long straight cable, distance r from its axis:
// - one conductor, or a cable whose currents do not cancel: 0.2 · I / r, circles around the cable;
// - several conductors whose currents cancel (go and return, three balanced phases): falls with 1 / r² and has two
//   independent parts, one for each direction of the spacing between the conductors.
//   Conductors of a cable are usually twisted around each other. The spacing then turns along the cable, the field
//   falls faster (modified Bessel functions) and part of it points along the cable.
// All of them are linear in the currents and share the same geometry: the line in the plane of the surface (angle
// theta, offset rho), the depth and, for twisted cables, the length of a turn. For any geometry the best currents
// follow from linear least squares, so only three or four numbers are searched for. The phase of the current is free,
// therefore one phase, three phases and any mixture are covered without being told which it is.
//
// The path of the phone is only accurate to a centimetre or two per stroke. Strokes are therefore allowed to shift
// across the cable against each other, the less the shorter they are; the last one, which ends where the phone is now,
// stays as it is.
//
// The magnetometer takes about 102 samples a second, so 50 Hz is seen only as a slow beat: a short piece shows either
// the cosine or the sine part. The samples of a stroke are therefore never turned into amplitudes one by one; each
// short piece of the path gives an equation about them, and all of them are solved together with the geometry.

import { poseAt, PathTracker, type ImuSample, type PathPiece } from './deadreckon.ts';

export interface MagSample { t: number; x: number; y: number; z: number }

export type CableKind = 'single' | 'multi' | 'both';

export interface CableFix {
  /** the line lies where the phone has been and nothing else explains the field; sure: two results in turn agree */
  clear: boolean; sure: boolean;
  kind: CableKind;
  /** the line in the plane of the surface: points q with q · e = rho, where e = (−sin theta, cos theta) */
  theta: number; rho: number;
  /** below the plane of the sensor at the start of the path (m) */
  depth: number;
  /** expected errors (m, rad, m) */
  sRho: number; sTheta: number; sDepth: number;
  /** current that does not cancel (A RMS); null when the cable has only cancelling currents */
  current: number | null;
  /** share of the measured field that the line explains, 0–1 */
  fit: number;
  /** strongest field on the path (µT RMS) */
  peak: number;
  /** what is left of the field against what may be left (about 1 is right) */
  misfit: number;
  /** how much worse the next best different place is; below about 10 it could be the right one as well */
  rival: number;
  /** deviation from the nominal frequency (Hz) */
  df: number;
  /** turning of the conductors around each other (radians per metre along the cable); 0 = not seen */
  twist: number;
  /** length of one turn (m); null = not seen */
  lay: number | null;
}

/** longest piece of the path that counts as one place (s) */
const BLOCK = 0.1;
/** half of the window from which the slow field at a sample is taken (s) */
const SLOW = 0.066;
/** part of a stop on each side of a stroke that is used (s) */
const REST_PART = 1;
/** usual noise of one sample (µT) */
const NOISE = 0.17;
/** field of distant sources that may be present everywhere (µT, amplitude) */
const FAR_FIELD = 0.15;
/**
 * Depths that are considered (m, from the sensor) and the usual one; plain: part of the field that a single conductor may
 * leave unexplained; small: least cancelling part of the current (squared, against the rest) worth describing. Deep in the
 * ground hardly anything is left of the cancelling part.
 */
const LIMITS = { wall: { min: 0.012, max: 0.6, usual: 0.05, plain: 0.02, small: 0.6 }, ground: { min: 0.08, max: 3, usual: 0.6, plain: 0.05, small: 0.8 } };
let limits = LIMITS.wall;

/** short pieces of a stroke, as equations about the cosine and the sine part of the field */
interface Blocks {
  n: number;
  /** centre time, position (3), information of cos·cos, cos·sin, sin·sin, products with the data (cos xyz, sin xyz) */
  t: Float64Array; p: Float64Array; J: Float64Array; D: Float64Array;
  /** energy of the data, number of samples */
  yy: Float64Array; m: Float64Array;
  /** 0 = moving, 1 = stop before the stroke, 2 = stop after it */
  part: Uint8Array;
}

/** one stroke with both stops: pieces at the nominal frequency (raw), and at the true one with each stop as one piece */
export interface Stroke extends Blocks {
  raw: Blocks;
  /** field nearby (µT, amplitude) */
  amp: Float64Array;
  /** J and D divided by the expected errors, energy of the data in the same units, cost of the size of the errors */
  JW: Float64Array; DW: Float64Array; E: number; size: number;
  /** sums of JW (3) and DW (6) over all blocks, and over every third one */
  all: Float64Array; rough: Float64Array;
  /** noise of a sample (µT) */
  noise: number;
  /** error of the position against the present one (m) */
  sigma: number;
  /** shift across the cable that suits the other strokes (m) */
  shift: number;
  next: number;
}

/**
 * Takes the slow field (Earth, iron, turning of the phone) out of the samples: at each of them a parabola through its
 * neighbours. The same is done to the cosine and the sine of the line frequency, so their size stays right.
 * Returns x, y, z, cos, sin for each sample.
 */
function fastPart(s: MagSample[], f: number): Float64Array {
  const n = s.length, om = 2 * Math.PI * f, out = new Float64Array(5 * n).fill(NaN), v = new Float64Array(5 * n);
  for (let i = 0; i < n; i++) { const m = s[i]; v[5 * i] = m.x; v[5 * i + 1] = m.y; v[5 * i + 2] = m.z; v[5 * i + 3] = Math.cos(om * m.t); v[5 * i + 4] = Math.sin(om * m.t); }
  let a = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const t = s[i].t;
    while (s[a].t < t - SLOW) a++;
    while (b < n && s[b].t <= t + SLOW) b++;
    if (b - a < 8) continue;
    let s1 = 0, s2 = 0, s3 = 0, s4 = 0;
    for (let k = a; k < b; k++) { const u = (s[k].t - t) / SLOW, q = u * u; s1 += u; s2 += q; s3 += q * u; s4 += q * q; }
    const s0 = b - a, c0 = s2 * s4 - s3 * s3, c1 = s2 * s3 - s1 * s4, c2 = s1 * s3 - s2 * s2, det = s0 * c0 + s1 * c1 + s2 * c2;
    for (let j = 0; j < 5; j++) {
      let r = 0;
      for (let k = a; k < b; k++) { const u = (s[k].t - t) / SLOW; r += (c0 + u * (c1 + u * c2)) * v[5 * k + j]; }
      out[5 * i + j] = v[5 * i + j] - r / det;
    }
  }
  return out;
}

/** samples (sorted) of one stroke with the pieces of the path that cover them */
export function strokeOf(samples: MagSample[], pieces: PathPiece[], f: number): Stroke | null {
  const pose = { p: new Float64Array(3), R: new Float64Array(9) };
  const t: number[] = [], p: number[] = [], J: number[] = [], D: number[] = [], yy: number[] = [], cnt: number[] = [], part: number[] = [];
  if (samples.length < 30) return null;
  const fast = fastPart(samples, f);
  let way = 0;
  for (const q of pieces) if (!q.rest) for (let k = 1; k < q.t.length; k++) way += Math.hypot(q.p[3 * k] - q.p[3 * k - 3], q.p[3 * k + 1] - q.p[3 * k - 2], q.p[3 * k + 2] - q.p[3 * k - 1]);
  const step = Math.max(0.008, way / 60);
  // one block: sums over its samples; closed when the phone has moved on
  let n = 0, tm = 0, cc = 0, cs = 0, ss = 0, e = 0, first = 0, which = 0;
  const pm = [0, 0, 0], p0 = [0, 0, 0], d = new Float64Array(6);
  const close = () => {
    if (n) { t.push(tm / n); p.push(pm[0] / n, pm[1] / n, pm[2] / n); J.push(cc, cs, ss); D.push(...d); yy.push(e); cnt.push(n); part.push(which); }
    n = 0; tm = cc = cs = ss = e = 0; pm.fill(0); d.fill(0);
  };
  for (const q of pieces) {
    which = !q.rest ? 0 : q === pieces[0] ? 1 : 2;
    for (let i = 0; i < samples.length; i++) {
      const m = samples[i], w = 5 * i;
      if (m.t < q.t0 || m.t >= q.t1 || Number.isNaN(fast[w]) || !poseAt(q, m.t, pose)) continue;
      const P = pose.p, R = pose.R;
      if (n && (m.t - first > BLOCK || Math.hypot(P[0] - p0[0], P[1] - p0[1], P[2] - p0[2]) > step)) close();
      if (!n) { first = m.t; for (let k = 0; k < 3; k++) p0[k] = P[k]; }
      const c = fast[w + 3], s = fast[w + 4];
      n++; tm += m.t; cc += c * c; cs += c * s; ss += s * s;
      for (let k = 0; k < 3; k++) {
        const y = R[3 * k] * fast[w] + R[3 * k + 1] * fast[w + 1] + R[3 * k + 2] * fast[w + 2];
        pm[k] += P[k]; d[k] += c * y; d[3 + k] += s * y; e += y * y;
      }
    }
    close();
  }
  if (t.length < 8) return null;
  const raw: Blocks = {
    n: t.length, t: Float64Array.from(t), p: Float64Array.from(p), J: Float64Array.from(J), D: Float64Array.from(D),
    yy: Float64Array.from(yy), m: Float64Array.from(cnt), part: Uint8Array.from(part),
  };
  return tuned({ ...raw, raw, amp: new Float64Array(0), JW: new Float64Array(0), DW: new Float64Array(0), E: 0, size: 0, all: new Float64Array(9), rough: new Float64Array(9), noise: NOISE, sigma: 0, shift: 0, next: 0 }, 0);
}

/** cosine and sine of a stroke turned to its true frequency (nominal + df); each stop becomes a single piece */
export function tuned(st: Stroke, df: number): Stroke {
  const r = st.raw, k = 2 * Math.PI * df, t0 = r.t[r.n >> 1];
  let n = -1, last = 0;
  const to = new Int32Array(r.n);
  for (let b = 0; b < r.n; b++) { if (!r.part[b] || r.part[b] !== last) n++; last = r.part[b]; to[b] = n; }
  n++;
  const o = { t: new Float64Array(n), p: new Float64Array(3 * n), J: new Float64Array(3 * n), D: new Float64Array(6 * n), yy: new Float64Array(n), m: new Float64Array(n), part: new Uint8Array(n) };
  for (let b = 0; b < r.n; b++) {
    const c = Math.cos(k * (r.t[b] - t0)), s = Math.sin(k * (r.t[b] - t0)), q = to[b], m = r.m[b];
    const cc = r.J[3 * b], cs = r.J[3 * b + 1], ss = r.J[3 * b + 2];
    o.J[3 * q] += cc * c * c - 2 * cs * c * s + ss * s * s;
    o.J[3 * q + 1] += (cc - ss) * c * s + cs * (c * c - s * s);
    o.J[3 * q + 2] += cc * s * s + 2 * cs * c * s + ss * c * c;
    for (let j = 0; j < 3; j++) {
      const x = r.D[6 * b + j], y = r.D[6 * b + 3 + j];
      o.D[6 * q + j] += x * c - y * s; o.D[6 * q + 3 + j] += x * s + y * c;
      o.p[3 * q + j] += m * r.p[3 * b + j];
    }
    o.t[q] += m * r.t[b]; o.yy[q] += r.yy[b]; o.m[q] += m; o.part[q] = r.part[b];
  }
  for (let q = 0; q < n; q++) { o.t[q] /= o.m[q]; for (let j = 0; j < 3; j++) o.p[3 * q + j] /= o.m[q]; }
  return Object.assign(st, o, { n, amp: new Float64Array(n), JW: new Float64Array(3 * n), DW: new Float64Array(6 * n) });
}

/** field nearby each block (phasor over about half a second), surface axes: cos xyz, sin xyz */
export function nearby(st: Stroke, half = 0.25): Float64Array {
  const P = new Float64Array(6 * st.n);
  let k0 = 0;
  for (let b = 0; b < st.n; b++) {
    let cc = 0, cs = 0, ss = 0;
    const d = new Float64Array(6);
    while (st.t[k0] < st.t[b] - half) k0++;
    for (let k = k0; k < st.n && st.t[k] <= st.t[b] + half; k++) {
      // a stop beside the block tells nothing about a place on the way
      if (st.part[k] !== st.part[b] && st.part[k]) continue;
      cc += st.J[3 * k]; cs += st.J[3 * k + 1]; ss += st.J[3 * k + 2];
      for (let j = 0; j < 6; j++) d[j] += st.D[6 * k + j];
    }
    // a little damping: in a short piece one of the two parts may be hardly seen
    const r = 0.03 * (cc + ss) + 1e-9, A = cc + r, B = ss + r, det = A * B - cs * cs;
    for (let j = 0; j < 3; j++) {
      P[6 * b + j] = (B * d[j] - cs * d[3 + j]) / det; P[6 * b + 3 + j] = (A * d[3 + j] - cs * d[j]) / det;
    }
  }
  return P;
}

/**
 * Deviation from the nominal frequency (Hz) and its expected error, from the stops, where the field does not change.
 * Also sets the noise of the strokes.
 */
export function frequencyDeviation(list: Stroke[]): { df: number; error: number } {
  const span = 0.4, step = 0.02, gains: number[] = [], noise: number[] = [];
  const at = (df: number, keep = false) => {
    let g = 0;
    for (const { raw: r } of list) for (const part of [1, 2]) {
      let cc = 0, cs = 0, ss = 0, e = 0, m = 0;
      const d = [0, 0, 0, 0, 0, 0];
      for (let b = 0; b < r.n; b++) {
        if (r.part[b] !== part) continue;
        const k = 2 * Math.PI * df * (r.t[b] - r.t[0]), c = Math.cos(k), s = Math.sin(k), J = r.J, D = r.D;
        cc += J[3 * b] * c * c - 2 * J[3 * b + 1] * c * s + J[3 * b + 2] * s * s;
        cs += (J[3 * b] - J[3 * b + 2]) * c * s + J[3 * b + 1] * (c * c - s * s);
        ss += J[3 * b] * s * s + 2 * J[3 * b + 1] * c * s + J[3 * b + 2] * c * c;
        for (let j = 0; j < 3; j++) { d[j] += D[6 * b + j] * c - D[6 * b + 3 + j] * s; d[3 + j] += D[6 * b + j] * s + D[6 * b + 3 + j] * c; }
        e += r.yy[b]; m += r.m[b];
      }
      if (m < 25) continue;
      const det = cc * ss - cs * cs;
      let fit = 0;
      if (det > 1e-3 * (cc + ss) ** 2) for (let j = 0; j < 3; j++) fit += (ss * d[j] * d[j] - 2 * cs * d[j] * d[3 + j] + cc * d[3 + j] * d[3 + j]) / det;
      g += fit;
      if (keep) noise.push(Math.max(0, e - fit) / (3 * 0.77 * m - 6));
    }
    return g;
  };
  for (let x = -span; x <= span + 1e-9; x += step) gains.push(at(x));
  const i = gains.indexOf(Math.max(...gains));
  let df = -span + i * step, error = span;
  at(df, true);
  if (noise.length) { noise.sort((x, y) => x - y); for (const st of list) st.noise = Math.min(1, Math.max(0.05, Math.sqrt(noise[noise.length >> 1]))); }
  if (i > 0 && i < gains.length - 1) {
    const curve = gains[i - 1] + gains[i + 1] - 2 * gains[i], slope = (gains[i + 1] - gains[i - 1]) / 2;
    if (curve < 0) { df -= (step * slope) / curve; error = Math.min(span, (step * (list[0]?.noise ?? NOISE)) / Math.sqrt(-curve / 2)); }
  }
  return { df, error };
}

const MAXN = 12;
const A = new Float64Array(MAXN * MAXN), rhs = new Float64Array(MAXN), sol = new Float64Array(MAXN);

/** solves A x = rhs in place (Cholesky); returns xᵀ·rhs */
function solve(n: number): number {
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * MAXN + j];
      for (let k = 0; k < j; k++) s -= A[i * MAXN + k] * A[j * MAXN + k];
      if (i === j) A[i * MAXN + i] = Math.sqrt(Math.max(s, 1e-12));
      else A[i * MAXN + j] = s / A[j * MAXN + j];
    }
  }
  let gain = 0;
  for (let i = 0; i < n; i++) {
    let s = rhs[i];
    for (let k = 0; k < i; k++) s -= A[i * MAXN + k] * sol[k];
    sol[i] = s / A[i * MAXN + i];
    gain += sol[i] * sol[i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = sol[i];
    for (let k = i + 1; k < n; k++) s -= A[k * MAXN + i] * sol[k];
    sol[i] = s / A[i * MAXN + i];
  }
  return gain;
}

/** x² K0(x) and x K1(x), modified Bessel functions (Abramowitz & Stegun 9.8) */
function bessel(x: number, o: Float64Array) {
  if (x < 1e-4) { o[0] = 0; o[1] = 1; return; }
  if (x <= 2) {
    const t = (x / 3.75) ** 2, y = (x * x) / 4, l = Math.log(x / 2);
    const i0 = 1 + t * (3.5156229 + t * (3.0899424 + t * (1.2067492 + t * (0.2659732 + t * (0.0360768 + t * 0.0045813)))));
    const i1 = x * (0.5 + t * (0.87890594 + t * (0.51498869 + t * (0.15084934 + t * (0.02658733 + t * (0.00301532 + t * 0.00032411))))));
    o[0] = x * x * (-l * i0 - 0.57721566 + y * (0.4227842 + y * (0.23069756 + y * (0.0348859 + y * (0.00262698 + y * (0.0001075 + y * 0.0000074))))));
    o[1] = x * l * i1 + 1 + y * (0.15443144 + y * (-0.67278579 + y * (-0.18156897 + y * (-0.01919402 + y * (-0.00110404 - y * 0.00004686)))));
    return;
  }
  const y = 2 / x, e = Math.exp(-x) / Math.sqrt(x);
  o[0] = x * x * e * (1.25331414 + y * (-0.07832358 + y * (0.02189568 + y * (-0.01062446 + y * (0.00587872 + y * (-0.0025154 + y * 0.00053208))))));
  o[1] = x * e * (1.25331414 + y * (0.23498619 + y * (-0.0365562 + y * (0.01504268 + y * (-0.00780353 + y * (0.00325614 - y * 0.00068245))))));
}
const kb = new Float64Array(2);
/** table of x² K0 + x K1 and x K1 for steps of 1/40 up to 24; the exact functions are too slow for the phone */
const TABLE = 40, TOP = 24;
const kTable = (() => {
  const o = new Float64Array(2 * (TABLE * TOP + 2));
  for (let i = 0; i < o.length / 2; i++) { bessel(i / TABLE, kb); o[2 * i] = kb[0] + kb[1]; o[2 * i + 1] = kb[1]; }
  return o;
})();
/** size of the current (squared) found by the last call of `explained`, and the part of it that does not cancel */
let strength = 0, netPart = 0;
// sums over the blocks: columns of the model with each other, with the field of distant sources and with the data;
// each for cos·cos, cos·sin and sin·sin
const GC = new Float64Array(9), GX = new Float64Array(9), GS = new Float64Array(9);
const HC = new Float64Array(9), HX = new Float64Array(9), HS = new Float64Array(9);
const RC = new Float64Array(3), RS = new Float64Array(3), F = new Float64Array(9);
/** blocks taken in a rough search: every third */
const ROUGH = 3;

/**
 * Energy of the stroke that a cable of this kind at this place explains (in units of the noise). twist: radians per
 * metre along the cable, the sign tells the direction of the turns. After the call `sol` holds the amplitudes: cosine
 * parts, then sine parts; in each the columns of the model and then the field of distant sources across, out and along.
 */
function explained(st: Stroke, kind: CableKind, rho: number, theta: number, depth: number, twist: number, every = 1): number {
  const c = Math.cos(theta), s = Math.sin(theta);
  const net = kind !== 'multi', pair = kind !== 'single', wound = pair && twist !== 0;
  const K = (net ? 1 : 0) + (pair ? 2 : 0), N = K + (wound ? 3 : 2);
  const kd = Math.abs(twist) * depth, sign = Math.sign(twist);
  let unit = 1;
  if (wound) { bessel(kd, kb); unit = 1 / (kb[0] + kb[1]); }
  GC.fill(0); GX.fill(0); GS.fill(0); HC.fill(0); HX.fill(0); HS.fill(0); RC.fill(0); RS.fill(0);
  const J = st.JW, D = st.DW, p = st.p, n = st.n, inv = 1 / depth, first = net ? 1 : 0;
  for (let b = 0; b < n; b += every) {
    const j = 3 * b, i = 6 * b, x = p[j], y = p[j + 1];
    const a = (y * c - x * s - rho) * inv, h = p[j + 2] * inv + 1;
    let r2 = a * a + h * h;
    r2 = r2 > 0.05 ? 1 / r2 : 20;
    const cc = J[j], cs = J[j + 1], ss = J[j + 2];
    const ec = D[i + 1] * c - D[i] * s, es = D[i + 4] * c - D[i + 3] * s, zc = D[i + 2], zs = D[i + 5];
    let ne = 0, nz = 0;
    if (net) {
      ne = -h * r2; nz = a * r2;
      const g = r2;
      GC[0] += cc * g; GX[0] += cs * g; GS[0] += ss * g;
      HC[0] += cc * ne; HX[0] += cs * ne; HS[0] += ss * ne;
      HC[1] += cc * nz; HX[1] += cs * nz; HS[1] += ss * nz;
      RC[0] += ne * ec + nz * zc; RS[0] += ne * es + nz * zs;
    }
    if (!pair) continue;
    let e1: number, z1: number, e2: number, z2: number;
    const m = 3 * first, m2 = m + 3;
    if (wound) {
      const r = Math.sqrt(r2), cp = a * r, sp = h * r; // direction from the cable to the phone
      const u = Math.min(TOP, kd / r) * TABLE, q = u | 0, v = u - q, k = 2 * q;
      const br = (kTable[k] + v * (kTable[k + 2] - kTable[k])) * r2 * unit, k1 = (kTable[k + 1] + v * (kTable[k + 3] - kTable[k + 1])) * unit;
      const bf = k1 * r2, bu = -sign * kd * k1 * r;
      const turn = twist * (x * c + y * s), ct = Math.cos(turn), sn = Math.sin(turn);
      const cy = cp * ct + sp * sn, sy = sp * ct - cp * sn; // angle around the cable, less the turning of the cores
      e1 = br * cy * cp - bf * sy * sp; z1 = br * cy * sp + bf * sy * cp;
      e2 = br * sy * cp + bf * cy * sp; z2 = br * sy * sp - bf * cy * cp;
      const u1 = bu * sy, u2 = -bu * cy, uc = D[i] * c + D[i + 1] * s, us = D[i + 3] * c + D[i + 4] * s;
      const g11 = e1 * e1 + z1 * z1 + u1 * u1, g12 = e1 * e2 + z1 * z2 + u1 * u2, g22 = e2 * e2 + z2 * z2 + u2 * u2;
      const d1 = m + first, d2 = m2 + first;
      GC[d1] += cc * g11; GX[d1] += cs * g11; GS[d1] += ss * g11;
      GC[d2] += cc * g12; GX[d2] += cs * g12; GS[d2] += ss * g12;
      GC[d2 + 1] += cc * g22; GX[d2 + 1] += cs * g22; GS[d2 + 1] += ss * g22;
      HC[m + 2] += cc * u1; HX[m + 2] += cs * u1; HS[m + 2] += ss * u1;
      HC[m2 + 2] += cc * u2; HX[m2 + 2] += cs * u2; HS[m2 + 2] += ss * u2;
      RC[first] += u1 * uc; RS[first] += u1 * us; RC[first + 1] += u2 * uc; RS[first + 1] += u2 * us;
    } else {
      // straight conductors: both columns are at right angles and of the same size
      const g = r2 * r2, d1 = m + first;
      e1 = (a * a - h * h) * g; z1 = 2 * a * h * g; e2 = z1; z2 = -e1;
      GC[d1] += cc * g; GX[d1] += cs * g; GS[d1] += ss * g;
    }
    if (net) {
      const g1 = ne * e1 + nz * z1, g2 = ne * e2 + nz * z2;
      GC[3] += cc * g1; GX[3] += cs * g1; GS[3] += ss * g1;
      GC[6] += cc * g2; GX[6] += cs * g2; GS[6] += ss * g2;
    }
    HC[m] += cc * e1; HX[m] += cs * e1; HS[m] += ss * e1;
    HC[m + 1] += cc * z1; HX[m + 1] += cs * z1; HS[m + 1] += ss * z1;
    HC[m2] += cc * e2; HX[m2] += cs * e2; HS[m2] += ss * e2;
    HC[m2 + 1] += cc * z2; HX[m2 + 1] += cs * z2; HS[m2 + 1] += ss * z2;
    RC[first] += e1 * ec + z1 * zc; RS[first] += e1 * es + z1 * zs;
    RC[first + 1] += e2 * ec + z2 * zc; RS[first + 1] += e2 * es + z2 * zs;
  }
  if (pair && !wound) { const q = 3 * first + first, o = q + 4; GC[o] = GC[q]; GX[o] = GX[q]; GS[o] = GS[q]; }
  // the field of distant sources is the same everywhere, so its sums do not depend on the place of the cable
  const T = every === 1 ? st.all : st.rough, far = 1 / (FAR_FIELD ** 2 * every);
  A.fill(0);
  for (let m = 0; m < K; m++) {
    for (let q = 0; q <= m; q++) {
      const k = 3 * m + q;
      A[m * MAXN + q] = GC[k]; A[(N + m) * MAXN + N + q] = GS[k];
      A[(N + m) * MAXN + q] = GX[k]; A[(N + q) * MAXN + m] = GX[k];
    }
    A[m * MAXN + m] += 1e-6; A[(N + m) * MAXN + N + m] += 1e-6;
    rhs[m] = RC[m]; rhs[N + m] = RS[m];
    for (let v = 0; v < N - K; v++) {
      const k = 3 * m + v;
      A[(K + v) * MAXN + m] = HC[k]; A[(N + K + v) * MAXN + N + m] = HS[k];
      A[(N + K + v) * MAXN + m] = HX[k]; A[(N + m) * MAXN + K + v] = HX[k];
    }
  }
  for (let v = 0; v < N - K; v++) {
    A[(K + v) * (MAXN + 1)] = T[0] + far; A[(N + K + v) * (MAXN + 1)] = T[2] + far; A[(N + K + v) * MAXN + K + v] = T[1];
  }
  const uc = T[3] * c + T[4] * s, us = T[6] * c + T[7] * s;
  rhs[K] = T[4] * c - T[3] * s; rhs[N + K] = T[7] * c - T[6] * s; rhs[K + 1] = T[5]; rhs[N + K + 1] = T[8];
  if (wound) { rhs[K + 2] = uc; rhs[N + K + 2] = us; }
  let gain = solve(2 * N);
  strength = 0;
  for (let m = 0; m < K; m++) strength += sol[m] ** 2 + sol[N + m] ** 2;
  netPart = net ? sol[0] ** 2 + sol[N] ** 2 : 0;
  // along an untwisted cable there is only the field of distant sources
  if (!wound) gain += ((T[2] + far) * uc * uc - 2 * T[1] * uc * us + (T[0] + far) * us * us) / ((T[0] + far) * (T[2] + far) - T[1] * T[1]);
  return every * gain;
}

/** columns of the model at one block (across, out, along for each), the same as in `explained` */
function columns(st: Stroke, b: number, kind: CableKind, rho: number, theta: number, depth: number, twist: number) {
  const c = Math.cos(theta), s = Math.sin(theta), x = st.p[3 * b], y = st.p[3 * b + 1];
  const a = (y * c - x * s - rho) / depth, h = st.p[3 * b + 2] / depth + 1, r2 = 1 / Math.max(0.05, a * a + h * h);
  F.fill(0);
  let k = 0;
  if (kind !== 'multi') { F[0] = -h * r2; F[1] = a * r2; k = 3; }
  if (kind === 'single') return;
  const r = Math.sqrt(r2), cp = a * r, sp = h * r, kd = Math.abs(twist) * depth;
  bessel(kd, kb);
  const unit = 1 / (kb[0] + kb[1]);
  bessel(kd / r, kb);
  const turn = twist * (x * c + y * s), cy = cp * Math.cos(turn) + sp * Math.sin(turn), sy = sp * Math.cos(turn) - cp * Math.sin(turn);
  const br = (kb[0] + kb[1]) * r2 * unit, bf = kb[1] * r2 * unit, bu = -Math.sign(twist) * kd * kb[1] * r * unit;
  F[k] = br * cy * cp - bf * sy * sp; F[k + 1] = br * cy * sp + bf * sy * cp; F[k + 2] = bu * sy;
  F[k + 3] = br * sy * cp + bf * cy * sp; F[k + 4] = br * sy * sp - bf * cy * cp; F[k + 5] = -bu * cy;
}

/** field at each block according to the model (µT, amplitude): the measure of the errors to be expected there */
function modelField(list: Stroke[], kind: CableKind, q: Place) {
  const K = kind === 'single' ? 1 : kind === 'multi' ? 2 : 3, wound = kind !== 'single' && q.twist !== 0, N = K + (wound ? 3 : 2);
  for (const st of list) {
    explained(st, kind, q.rho + st.shift, q.theta, q.depth, q.twist);
    for (let b = 0; b < st.n; b++) {
      columns(st, b, kind, q.rho + st.shift, q.theta, q.depth, q.twist);
      let a2 = 0;
      for (let v = 0; v < 3; v++) {
        let x = v < N - K ? sol[K + v] : 0, y = v < N - K ? sol[N + K + v] : 0;
        for (let m = 0; m < K; m++) { x += F[3 * m + v] * sol[m]; y += F[3 * m + v] * sol[N + m]; }
        a2 += x * x + y * y;
      }
      st.amp[b] = Math.sqrt(a2);
    }
  }
}

/** the same with the stroke free to shift across the cable; remembers the best shift */
function shifted(st: Stroke, kind: CableKind, q: Place, every: number): number {
  if (!(st.sigma > 0)) return explained(st, kind, q.rho, q.theta, q.depth, q.twist, every);
  const h = Math.min(0.5 * st.sigma, 0.12 * q.depth) + 1e-4, pen = 1 / st.sigma ** 2, o = st.shift;
  const g = (d: number) => explained(st, kind, q.rho + d, q.theta, q.depth, q.twist, every) - pen * d * d;
  const g0 = g(o), size = strength, gp = g(o + h), gm = g(o - h);
  const end = (x: number) => { strength = size; return x; };
  const curve = gp + gm - 2 * g0, slope = (gp - gm) / 2;
  const step = curve < 0 ? Math.max(-3, Math.min(3, -slope / curve)) : 3 * Math.sign(slope);
  if (Math.abs(step) <= 1.5) { st.next = o + h * step; return end(g0 + slope * step + 0.5 * curve * step * step); }
  const far = g(o + h * step);
  if (far > Math.max(g0, gp, gm)) { st.next = o + h * step; return end(far); }
  st.next = gp > gm ? (gp > g0 ? o + h : o) : gm > g0 ? o - h : o;
  return end(Math.max(g0, gp, gm));
}

interface Place { rho: number; theta: number; depth: number; twist: number; /** deviation of the frequency (Hz) */ df: number }
interface Point extends Place { gain: number }

/** gain of all strokes against the size of the expected errors; keep = true remembers the shifts that belong to this place */
const total = (list: Stroke[], kind: CableKind, q: Place, every = 1, free = true, keep = false) => {
  let g = 0, s0 = 0, s1 = 0, s2 = 0;
  for (const st of list) {
    g -= st.E + st.size;
    const e = free ? shifted(st, kind, q, every) : explained(st, kind, q.rho, q.theta, q.depth, q.twist, every);
    g += e;
    // it is the same cable in every stroke, so its current should be the same as well
    const l = 0.5 * Math.log(strength + 1e-12), w = 1 / (0.04 + 2 / Math.max(1, e));
    s0 += w; s1 += w * l; s2 += w * l * l;
    if (keep && free && st.sigma > 0) st.shift = st.next;
  }
  // very large and very small depths are possible but not likely
  const l = Math.log(q.depth / limits.usual);
  return g - Math.min(8 * list.length, s2 - (s1 * s1) / s0) - 0.5 * l * l;
};

/**
 * Expected errors: noise of the samples, and errors of the position that matter more the closer the cable is. Both
 * phases of the field that a block can see (one well, the other hardly) get their own weight.
 */
function setWeights(list: Stroke[], kind: CableKind, depth: number) {
  const rel = Math.hypot(0.03, Math.min(0.3, ((kind === 'single' ? 1 : 2) * 0.004) / depth));
  for (const st of list) {
    const s2 = st.noise ** 2;
    st.E = 0; st.size = 0; st.all.fill(0); st.rough.fill(0);
    for (let b = 0; b < st.n; b++) {
      const cc = st.J[3 * b], cs = st.J[3 * b + 1], ss = st.J[3 * b + 2];
      const mid = (cc + ss) / 2, d = Math.hypot((cc - ss) / 2, cs), ang = 0.5 * Math.atan2(2 * cs, cc - ss);
      const c = Math.cos(ang), s = Math.sin(ang), t2 = 0.5 * (rel * st.amp[b]) ** 2;
      const j1 = mid + d, j2 = Math.max(1e-6, mid - d), w1 = 1 / (s2 + j1 * t2), w2 = 1 / (s2 + j2 * t2);
      st.JW[3 * b] = w1 * j1 * c * c + w2 * j2 * s * s;
      st.JW[3 * b + 1] = (w1 * j1 - w2 * j2) * c * s;
      st.JW[3 * b + 2] = w1 * j1 * s * s + w2 * j2 * c * c;
      st.size -= 3 * Math.log(w1 * w2 * s2 * s2);
      for (let k = 0; k < 3; k++) {
        const x = st.D[6 * b + k], y = st.D[6 * b + 3 + k], a1 = c * x + s * y, a2 = c * y - s * x;
        st.DW[6 * b + k] = w1 * a1 * c - w2 * a2 * s; st.DW[6 * b + 3 + k] = w1 * a1 * s + w2 * a2 * c;
        st.E += (w1 * a1 * a1) / j1 + (w2 * a2 * a2) / j2;
      }
      for (const o of b % ROUGH ? [st.all] : [st.all, st.rough]) {
        for (let k = 0; k < 3; k++) o[k] += st.JW[3 * b + k];
        for (let k = 0; k < 6; k++) o[3 + k] += st.DW[6 * b + k];
      }
    }
  }
}

/** climbs to the best geometry nearby; also gives the curvature for the expected errors */
function* refine(list: Stroke[], kind: CableKind, from: Point, rounds: number): Generator<void, { at: Point; cov: number[] | null }> {
  let at = from, lam = 0.05, cov: number[] | null = null;
  const n = from.twist ? 4 : 3;
  const move = (q: Point, d: number[]): Point => {
    const depth = Math.min(limits.max, Math.max(limits.min, q.depth * Math.exp(Math.max(-0.7, Math.min(0.7, d[2])))));
    const lim = 1.5;
    const twist = n === 4 ? Math.sign(q.twist) * Math.min(TWIST_MAX, Math.max(0.05 / depth, Math.abs(q.twist) * Math.exp(Math.max(-0.7, Math.min(0.7, d[3]))))) : 0;
    const o = { rho: q.rho + q.depth * Math.max(-lim, Math.min(lim, d[0])), theta: q.theta + Math.max(-0.5, Math.min(0.5, d[1])), depth, twist, df: q.df, gain: 0 };
    o.gain = total(list, kind, o);
    return o;
  };
  const unit = (...on: [number, number][]) => { const d = [0, 0, 0, 0]; for (const [i, x] of on) d[i] = x; return d; };
  at = { ...at, gain: total(list, kind, at, 1, true, true) };
  for (let r = 0; r < rounds; r++) {
    const h = [0.06, 0.03, 0.06, 0.1], g: number[] = [], H = new Array<number>(n * n).fill(0);
    const plus: number[] = [], minus: number[] = [];
    for (let i = 0; i < n; i++) { plus.push(move(at, unit([i, h[i]])).gain); minus.push(move(at, unit([i, -h[i]])).gain); }
    for (let i = 0; i < n; i++) { g.push((plus[i] - minus[i]) / (2 * h[i])); H[(n + 1) * i] = -(plus[i] + minus[i] - 2 * at.gain) / (h[i] * h[i]); }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      H[n * i + j] = H[n * j + i] = -(move(at, unit([i, h[i]], [j, h[j]])).gain - plus[i] - plus[j] + at.gain) / (h[i] * h[j]);
    }
    let done = false;
    for (let tries = 0; tries < 4; tries++) {
      const M = H.map((x, k) => (k % (n + 1) === 0 ? Math.max(Math.abs(x), 1e-3) * (1 + lam) + 1e-3 : x));
      const q = inverse(M, n);
      const d = q && Array.from({ length: n }, (_, i) => g.reduce((x, y, j) => x + q[n * i + j] * y, 0));
      const next = d && move(at, d);
      if (next && next.gain > at.gain) {
        done = next.gain - at.gain < 0.02 && Math.max(...d!.map(Math.abs)) < 0.05;
        at = next; lam = Math.max(1e-4, lam / 8);
        total(list, kind, at, 1, true, true);
        break;
      }
      lam = Math.max(lam * 10, 0.01);
      if (tries === 3) done = true;
    }
    // a flat direction would leave no error at all: a little curvature is added until there is one
    cov = null;
    for (let add = 0; !cov && add < 1e6; add = add ? add * 10 : 0.1) cov = inverse(H.map((x, k) => (k % (n + 1) === 0 ? x + add : x)), n);
    if (done) break;
    yield;
  }
  return { at, cov };
}

/** inverse of a symmetric matrix; null unless it is positive definite */
function inverse(m: number[], n: number): number[] | null {
  const L = new Array<number>(n * n).fill(0), out = new Array<number>(n * n).fill(0);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = m[n * i + j];
    for (let k = 0; k < j; k++) s -= L[n * i + k] * L[n * j + k];
    if (i === j) { if (!(s > 1e-9)) return null; L[n * i + i] = Math.sqrt(s); } else L[n * i + j] = s / L[n * j + j];
  }
  for (let c = 0; c < n; c++) {
    const y = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) { let s = i === c ? 1 : 0; for (let k = 0; k < i; k++) s -= L[n * i + k] * y[k]; y[i] = s / L[n * i + i]; }
    for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[n * k + i] * out[n * k + c]; out[n * i + c] = s / L[n * i + i]; }
  }
  return out;
}

/** shortest turn of the conductors that is considered: 4 cm */
const TWIST_MAX = (2 * Math.PI) / 0.04;

/** smallest field that counts as a current (µT, amplitude) */
const DETECT = 0.07;

/**
 * The cable that best explains the strokes, or null when there is no current to be seen. A generator, so that the
 * phone can draw in between.
 */
export function* locating(list: Stroke[], before: CableFix | null = null, place: 'wall' | 'ground' = 'wall'): Generator<void, CableFix | null> {
  if (!list.length) return null;
  limits = LIMITS[place];
  const guess = frequencyDeviation(list);
  // the grid hardly ever strays by more than a tenth of a hertz; an earlier result is better than a weak field at a stop
  let df = guess.error < 0.02 ? guess.df : before && Math.abs(before.df) < 0.4 ? before.df : guess.error < 0.08 ? guess.df : 0;
  const doubt = Math.min(guess.error, before ? 0.03 : 0.12);
  for (const st of list) { st.shift = 0; tuned(st, df); }
  let near = list.map((st) => ({ st, P: nearby(st) }));
  near.forEach(({ st, P }) => amplitudes(st, P));
  let peak = 0;
  for (const { st } of near) for (let b = 0; b < st.n; b++) peak = Math.max(peak, st.amp[b]);
  const noise = Math.max(...list.map((s) => s.noise));
  if (peak < Math.max(DETECT, 0.4 * noise)) return null;
  // the field of straight conductors never points along the cable: first guess of the direction
  let xx = 0, xy = 0, yy = 0;
  for (const { st, P } of near) for (let b = 0; b < st.n; b++) {
    const i = 6 * b;
    xx += P[i] ** 2 + P[i + 3] ** 2; xy += P[i] * P[i + 1] + P[i + 3] * P[i + 4]; yy += P[i + 1] ** 2 + P[i + 4] ** 2;
  }
  const strong = 0.5 * Math.atan2(2 * xy, xx - yy), diff = Math.hypot(xx - yy, 2 * xy) / (xx + yy || 1);
  const quarter = Math.PI / 4;
  const angles = [strong + 2 * quarter];
  if (diff < 0.75) angles.push(strong, strong + quarter, strong + 3 * quarter);

  // frequencies to try: a stroke lasts a few seconds, so an error of a few hundredths of a hertz would spoil it
  const tunes = [0];
  for (let x = 0.05; x < 1.5 * doubt; x += 0.05) tunes.push(x, -x);
  const starts: Record<'single' | 'multi', Point[]> = { single: [], multi: [] };
  const rough = function* () {
  const df0 = df;
  for (const off of tunes) for (const theta of angles) {
    if (theta === angles[0] && tunes.length > 1) {
      df = df0 + off;
      near = list.map((st) => { tuned(st, df); return { st, P: nearby(st) }; });
      near.forEach(({ st, P }) => amplitudes(st, P));
    }
    const c = Math.cos(theta), s = Math.sin(theta);
    let lo = Infinity, hi = -Infinity;
    for (const st of list) for (let b = 0; b < st.n; b++) { const e = st.p[3 * b + 1] * c - st.p[3 * b] * s; lo = Math.min(lo, e); hi = Math.max(hi, e); }
    for (let depth = 1.5 * limits.min; depth < limits.max; depth *= 1.75) {
      const step = Math.max(0.7 * depth, (hi - lo) / 16), beyond = Math.min(1.5 * depth, 0.8);
      for (const kind of ['single', 'multi'] as const) {
        setWeights(list, kind, depth);
        for (let rho = lo - beyond; rho <= hi + beyond + 1e-9; rho += step) {
          const q = { rho, theta, depth, twist: 0, df };
          starts[kind].push({ ...q, gain: total(list, kind, q, ROUGH, false) });
        }
      }
      yield;
    }
  }
  };
  interface Try { kind: CableKind; at: Point; cov: number[] | null; score: number; left: number; all: number; shifts: number[] }
  /** independent numbers in the data: two phases on three axes */
  const facts = list.reduce((q, st) => q + 6 * st.n, 0);
  const tried: Try[] = [];
  /** all strokes at this frequency, errors from the field nearby, no shifts */
  const take = (x: number) => {
    if (x !== df) { df = x; near = list.map((st) => { tuned(st, x); return { st, P: nearby(st) }; }); }
    for (const st of list) st.shift = 0;
    near.forEach(({ st, P }) => amplitudes(st, P));
  };
  /** frequency that suits the found place best */
  const tuneTo = (kind: CableKind, q: Point, h: number): number => {
    const amp = list.map((st) => st.amp);
    const g = [-h, 0, h].map((x) => {
      list.forEach((st, i) => { tuned(st, q.df + x); st.amp = amp[i]; });
      setWeights(list, kind, q.depth);
      return total(list, kind, q);
    });
    const curve = g[0] + g[2] - 2 * g[1], x = curve < 0 ? Math.max(-2, Math.min(2, (g[0] - g[2]) / (2 * curve))) : Math.sign(g[2] - g[0]);
    df = q.df + h * x;
    near = list.map((st, i) => { tuned(st, df); st.amp = amp[i]; return { st, P: nearby(st) }; });
    return df;
  };
  const attempt = function* (kind: CableKind, from: Point) {
    let q = from, cov: number[] | null = null;
    take(q.df);
    for (let turn = 0; turn < 3; turn++) {
      if (turn) { q = { ...q, df: tuneTo(kind, q, turn === 1 ? 0.03 : 0.015) }; modelField(list, kind, q); }
      setWeights(list, kind, q.depth);
      const r = yield* refine(list, kind, q, turn ? 7 : 5);
      q = r.at; cov = r.cov;
      yield;
    }
    tried.push({ kind, at: q, cov, score: 0, left: 0, all: 0, shifts: [] });
  };
  const pick = (from: Point[], n: number) => {
    const top: Point[] = [];
    for (const q of from.sort((a, b) => b.gain - a.gain)) {
      if (top.length >= n) break;
      if (top.every((o) => Math.abs(o.rho - q.rho) > 0.8 * o.depth || Math.abs(Math.log(o.depth / q.depth)) > 0.8 || Math.abs(Math.sin(o.theta - q.theta)) > 0.3 || Math.sign(o.twist) !== Math.sign(q.twist) || Math.abs(Math.log(Math.abs(o.twist / q.twist) || 1)) > 0.9)) top.push(q);
    }
    return top;
  };
  /** the simpler candidate wins when several explain the field equally well */
  const best = (): Try & { all: number } => {
    const free = { single: 2, multi: 4, both: 6 };
    let all = 0;
    for (const x of tried) {
      if (!x.left) {
        take(x.at.df);
        for (let k = 0; k < 2; k++) {
          setWeights(list, x.kind, x.at.depth);
          total(list, x.kind, x.at, 1, true, true);
          modelField(list, x.kind, x.at);
        }
        setWeights(list, x.kind, x.at.depth);
        total(list, x.kind, x.at, 1, true, true);
        const g = total(list, x.kind, x.at, 1, true, true);
        x.shifts = list.map((st) => st.shift);
        x.all = list.reduce((q, st) => q + st.E, 0);
        x.left = Math.max(1, -g - list.reduce((q, st) => q + st.size, 0));
        x.score = -g + 4 * free[x.kind] * list.length + (x.at.twist ? 12 : 0);
        if (x.kind === 'both') {
          // a small cancelling part next to a large current is the same as the cable a little to the side
          let a = 0, n = 0;
          list.forEach((st) => { explained(st, 'both', x.at.rho + st.shift, x.at.theta, x.at.depth, x.at.twist); a += strength; n += netPart; });
          if (a - n < limits.small * n) x.score += 1e5;
          else if (n < 0.003 * a) x.score += 500;
        }
      }
      all = Math.max(all, x.all);
    }
    // one conductor that explains nearly everything is preferred: the richer models then only describe the errors of the
    // path, at the cost of the depth
    const plain = tried.filter((x) => x.kind === 'single' && wide({ ...x, all }) < limits.plain);
    return { ...(plain.length ? plain : tried).reduce((a, b) => (b.score < a.score ? b : a)), all };
  };
  const wide = (x: Try & { all: number }) => Math.max(0, x.left - facts) / Math.max(1, x.all - facts);
  /** everything that is not noise or an expected error of the position is explained */
  const good = (x: Try) => x.left < 1.3 * facts;
  // a sure result usually still holds with the new stroke added
  let kept = false;
  if (before?.sure) {
    const kinds: CableKind[] = before.kind === 'both' ? ['both', 'multi'] : before.kind === 'multi' ? ['multi', 'both'] : ['single', 'both'];
    for (const kind of kinds) {
      yield* attempt(kind, { rho: before.rho, theta: before.theta, depth: before.depth, twist: kind === 'single' ? 0 : before.twist, df, gain: 0 });
      const x = best();
      if (kind === before.kind && (good(x) || x.left < 1.3 * before.misfit * facts)) { kept = true; break; }
    }
  }
  if (!kept) yield* rough();
  if (!kept) for (const kind of ['single', 'multi'] as const) for (const q of pick(starts[kind], 2)) yield* attempt(kind, q);
  let top = best();
  if (!kept && !good(top)) { yield* attempt('both', top.at); top = best(); }
  // twisted conductors: the direction of the field says less, so several directions are tried
  if (!kept) {
    // the last two strokes are enough for a rough search
    const some = list.slice(-2);
    take(top.at.df);
    // place of the strongest field
    let px = 0, py = 0, pw = 0;
    for (const { st } of near) for (let b = 0; b < st.n; b++) { const w = st.amp[b] ** 6; px += w * st.p[3 * b]; py += w * st.p[3 * b + 1]; pw += w; }
    px /= pw; py /= pw;
    const dirs = [top.at.theta];
    for (let k = 0; k < 8; k++) dirs.push(strong + 0.5 * k * quarter);
    const pools: Record<'multi' | 'both', Point[]> = { multi: [], both: [] };
    for (const depth of [0.7 * top.at.depth, 1.2 * top.at.depth, 2 * top.at.depth]) for (const kind of ['multi', 'both'] as const) {
      setWeights(list, kind, depth);
      for (const theta of dirs) for (const kd of [0.7, 1.5, 3]) for (const sign of [1, -1]) {
        const twist = (sign * kd) / depth;
        if (Math.abs(twist) > TWIST_MAX) continue;
        for (const off of [-0.5, 0, 0.5]) {
          const q = { rho: py * Math.cos(theta) - px * Math.sin(theta) + off * depth, theta, depth, twist, df };
          pools[kind].push({ ...q, gain: total(some, kind, q, ROUGH, false) });
        }
      }
      yield;
    }
    for (const kind of ['multi', 'both'] as const) for (const q of pick(pools[kind], 3)) yield* attempt(kind, q);
    top = best();
  }
  // the simpler descriptions next to the best one
  if (top.kind === 'both') { yield* attempt('multi', top.at); yield* attempt('single', { ...top.at, twist: 0 }); top = best(); }
  else if (top.kind === 'multi' && top.at.twist) { yield* attempt('both', top.at); top = best(); }
  const b = top;
  // place on the line nearest to the way of the phone
  let away = Infinity, from = Infinity, to = -Infinity;
  for (const st of list) {
    // where each stroke comes closest to the cable
    let near = Infinity, u = 0;
    for (let k = 0; k < st.n; k++) {
      const d = Math.abs(st.p[3 * k + 1] * Math.cos(b.at.theta) - st.p[3 * k] * Math.sin(b.at.theta) - b.at.rho);
      if (d < near) { near = d; u = st.p[3 * k] * Math.cos(b.at.theta) + st.p[3 * k + 1] * Math.sin(b.at.theta); }
    }
    away = Math.min(away, near);
    if (near < 0.02 + 0.5 * b.at.depth) { from = Math.min(from, u); to = Math.max(to, u); }
  }
  // another place that explains the field almost as well: the result is only a guess
  const rival = Math.min(...tried.filter((x) => x.score < Infinity && (Math.abs(Math.sin(x.at.theta - b.at.theta)) > 0.25
    || Math.abs(x.at.rho * Math.cos(x.at.theta - b.at.theta) - b.at.rho) > 0.02 + 0.5 * b.at.depth)).map((x) => x.score - b.score));
  take(b.at.df);
  setWeights(list, b.kind, b.at.depth);
  list.forEach((st, i) => { st.shift = b.shifts[i]; });
  let i2 = 0, w2 = 0;
  if (b.kind !== 'multi') {
    for (const st of list) {
      explained(st, b.kind, b.at.rho + st.shift, b.at.theta, b.at.depth, b.at.twist);
      const N = b.kind === 'both' ? (b.at.twist ? 6 : 5) : 3;
      i2 += st.n * (sol[0] ** 2 + sol[N] ** 2); w2 += st.n;
    }
  }
  const scale = Math.sqrt(Math.max(1, b.left / facts)), n = b.at.twist ? 4 : 3;
  const sd = (i: number) => (b.cov ? Math.sqrt(b.cov[(n + 1) * i]) * scale : Infinity);
  const turns = Math.floor(b.at.theta / Math.PI);
  const turnsBefore = before ? Math.sin(before.theta - b.at.theta) : 1;
  const middle = list[list.length - 1].p, mx = middle[0], my = middle[1];
  const side = (q: { rho: number; theta: number }) => my * Math.cos(q.theta) - mx * Math.sin(q.theta) - q.rho;
  const same = before !== null && Math.abs(turnsBefore) < 0.2 && Math.abs(Math.abs(side(before)) - Math.abs(side(b.at))) < 0.02 + 0.3 * b.at.depth;
  // twisted conductors tell little about the direction; only crossings of the cable at different places do
  const sTheta = b.at.twist ? Math.hypot(sd(1), (0.25 * b.at.depth) / Math.max(0.01, to - from)) : sd(1);
  const strongEnough = peak / Math.SQRT2 > (b.kind === 'single' ? 0.25 : 0.45) * Math.max(1, noise / NOISE);
  // a strong field shows also what the model leaves out (thickness of the cable), which moves the line only little
  const fits = b.left < 1.6 * facts || (b.left < 8 * facts && (wide(b) < 0.03 || (wide(b) < 0.3 && rival > 100)));
  const sRho = b.at.depth * sd(0), clear = strongEnough && away < 0.02 + 0.5 * b.at.depth && fits && sRho < 0.01 + 0.25 * b.at.depth && sTheta < 0.25 && rival > 8;
  return {
    clear, sure: clear && same,
    kind: b.kind, theta: b.at.theta - turns * Math.PI, rho: turns % 2 ? -b.at.rho : b.at.rho, depth: b.at.depth,
    sRho, sTheta, sDepth: b.at.depth * sd(2),
    // the column of the current was scaled to the depth: field = 0.2 · I / depth
    current: b.kind === 'multi' ? null : (Math.sqrt(i2 / (w2 || 1)) * b.at.depth) / 0.2 / Math.SQRT2,
    fit: Math.max(0, Math.min(1, 1 - wide(b))),
    peak: peak / Math.SQRT2,
    df: b.at.df,
    misfit: b.left / facts,
    rival,
    twist: b.at.twist,
    lay: b.at.twist ? (2 * Math.PI) / Math.abs(b.at.twist) : null,
  };
}

const amplitudes = (st: Stroke, P: Float64Array) => { for (let b = 0; b < st.n; b++) { let q = 0; for (let j = 0; j < 6; j++) q += P[6 * b + j] ** 2; st.amp[b] = Math.sqrt(q); } };

/** strokes taken together into one line */
const TOGETHER = 4;

/** Collects both sensors and gives the line of the cable whenever the phone stops. */
export class CableFinder {
  readonly tracker = new PathTracker();
  fix: CableFix | null = null;
  readonly freq: number;
  private mag: MagSample[] = [];
  private strokes: { st: Stroke; id: number }[] = [];
  private epoch = 0;

  constructor(freq: number) { this.freq = freq; }

  push(s: MagSample) {
    const m = this.mag;
    if (m.length && s.t <= m[m.length - 1].t) return;
    m.push(s);
    if (m.length > 6000) m.splice(0, m.length - 5000);
  }

  /** returns true when a stroke has just ended and `solve` has something new */
  motion(s: ImuSample): boolean { return this.tracker.push(s); }

  /** equations of the last stroke; called at a stop */
  collect(): boolean {
    if (this.epoch !== this.tracker.epoch) { this.epoch = this.tracker.epoch; this.strokes = []; this.fix = null; }
    const ps = this.tracker.pieces, n = ps.length;
    if (n < 3 || !ps[n - 1].rest || ps[n - 2].rest) return false;
    const stroke = ps[n - 2];
    const before = ps[n - 3], after = ps[n - 1];
    const parts: PathPiece[] = [
      { ...before, t0: Math.max(before.t0, before.t1 - REST_PART) }, stroke, { ...after, t1: Math.min(after.t1, after.t0 + REST_PART) },
    ];
    const samples = this.mag.filter((q) => q.t >= parts[0].t0 && q.t <= parts[2].t1);
    const st = strokeOf(samples, parts, this.freq);
    if (!st) return false;
    const last = this.strokes[this.strokes.length - 1];
    if (last && last.id === stroke.t0) last.st = st;
    else {
      for (const o of this.strokes) o.st.sigma = Math.hypot(o.st.sigma, stroke.sigma);
      this.strokes.push({ st, id: stroke.t0 });
    }
    if (this.strokes.length > TOGETHER) this.strokes.shift();
    return true;
  }

  /** the last stroke, and the expected error of the present position against it (m) */
  get last(): Stroke | null { return this.strokes[this.strokes.length - 1]?.st ?? null; }
  get wayError(): number { const q = this.tracker.pieces.filter((p) => !p.rest); return q[q.length - 1]?.sigma ?? 0; }

  /** the calculation in short steps; leaves the result in `fix` */
  *solving(): Generator<void, CableFix | null> {
    const epoch = this.epoch;
    const x = yield* locating(this.strokes.map((s) => s.st), this.fix, this.tracker.surface === 'ground' ? 'ground' : 'wall');
    if (epoch === this.epoch) this.fix = x;
    return x;
  }

  solve(): CableFix | null {
    const g = this.solving();
    for (;;) { const r = g.next(); if (r.done) return r.value; }
  }
}
