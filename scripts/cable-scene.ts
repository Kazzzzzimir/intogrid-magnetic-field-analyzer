// Simulated search for a cable, for testing src/deadreckon.ts and src/cable.ts: a hand slides the phone over a wall
// (or above the ground) in strokes with stops, the sensors see it with their noise, offsets and errors of scale, and
// the field comes from the real shape of the conductors (Biot–Savart), also twisted ones.
import { CableFinder } from '../src/cable.ts';

export type V = [number, number, number];
/** one conductor: offset from the axis of the cable across (along the surface, out of it; m), current (A RMS), phase (°) */
export interface Core { off: [number, number]; I: number; phase: number }
export interface Stop { x: number; y: number; z?: number; /** duration of the way here and of the stop (s) */ go: number; rest: number }

export interface CableScene {
  /** axis of the cable: it passes at distance rho from the origin at the angle (degrees), depth below the sensor (m) */
  angle: number; rho: number; depth: number;
  cores: Core[];
  /** length in which the cores turn once around the axis (m); 0 = parallel */
  lay: number;
  way: Stop[];
  /** 'ground': the phone lies level; 'wall': upright */
  place: 'wall' | 'ground';
  /** trembling of a hand that is not leaning on anything (m/s² RMS) and slow swaying of the phone (degrees) */
  tremble?: number; sway?: number;
  /** field of distant sources (µT RMS) and its phase (°) */
  far?: V; farPhase?: number;
  /** share of the third harmonic in the current */
  third?: number;
  /** share of samples that the phone leaves out */
  drop?: number;
  f?: number;
  seed?: number;
  /** a second cable */
  other?: { angle: number; rho: number; depth: number; cores: Core[] };
}

const L = 4;

/** points of a conductor in cable axes [along, across, out] */
function conductor(c: Core, lay: number, depth: number): V[] {
  const out: V[] = [];
  const r = Math.hypot(...c.off), a0 = Math.atan2(c.off[1], c.off[0]);
  if (!lay || r < 1e-6) return [[-L, ...c.off], [L, ...c.off]];
  const half = Math.min(L, Math.max(1.2, 6 * depth)), n = Math.round((2 * half) / (lay / 24));
  for (let i = 0; i <= n; i++) { const y = half * ((2 * i) / n - 1), a = a0 + (2 * Math.PI * y) / lay; out.push([y, r * Math.cos(a), r * Math.sin(a)]); }
  return out;
}

/** field (µT per ampere) of a polyline at the point q */
function field(line: V[], q: V, o: V) {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const ax = a[0] - q[0], ay = a[1] - q[1], az = a[2] - q[2], bx = b[0] - q[0], by = b[1] - q[1], bz = b[2] - q[2];
    const lx = bx - ax, ly = by - ay, lz = bz - az;
    const cx = ay * lz - az * ly, cy = az * lx - ax * lz, cz = ax * ly - ay * lx; // (a − q) × dl = dl × (q − a)
    const c2 = cx * cx + cy * cy + cz * cz;
    if (c2 < 1e-16) continue;
    const k = (0.1 / c2) * ((lx * bx + ly * by + lz * bz) / Math.hypot(bx, by, bz) - (lx * ax + ly * ay + lz * az) / Math.hypot(ax, ay, az));
    o[0] -= k * cx; o[1] -= k * cy; o[2] -= k * cz;
  }
}

type M = V[];
const mulv = (m: M, v: V): V => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as V;
const tr = (m: M): M => [0, 1, 2].map((i) => [m[0][i], m[1][i], m[2][i]]) as M;
const mm = (a: M, b: M): M => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j])) as M;
/** phone axes to surface axes: small turns about x, y, z */
function rot(a: number, b: number, c: number): M {
  const [ca, sa, cb, sb, cc, sc] = [a, b, c].flatMap((q) => [Math.cos(q), Math.sin(q)]);
  return mm([[cc, -sc, 0], [sc, cc, 0], [0, 0, 1]], mm([[cb, 0, sb], [0, 1, 0], [-sb, 0, cb]], [[1, 0, 0], [0, ca, -sa], [0, sa, ca]]));
}

export interface CableResult {
  finder: CableFinder;
  /** after each solved stroke: error across (offset as seen from the phone), direction (degrees), depth (m) */
  log: { t: number; across: number; angle: number; depth: number; kind: string; sRho: number; sTheta: number; sDepth: number; current: number | null; fit: number; misfit: number; rival: number; clear: boolean; sure: boolean; peak: number; path: number; ms: number }[];
}

export function runCable(s: CableScene): CableResult {
  let seed = s.seed ?? 5;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const gauss = () => { let u = -6; for (let i = 0; i < 12; i++) u += rnd(); return u; };
  const mk = (q: { angle: number; rho: number; depth: number; cores: Core[] }, lay: number) => {
    const th = (q.angle * Math.PI) / 180, c = Math.cos(th), si = Math.sin(th);
    return { c, s: si, rho: q.rho, depth: q.depth, lines: q.cores.map((k) => conductor(k, lay, q.depth)), cores: q.cores };
  };
  const cables = [mk(s, s.lay), ...(s.other ? [mk(s.other, 0)] : [])];
  // way of the hand: smooth pushes with an uneven speed
  const legs: { t0: number; t1: number; a: V; b: V; wob: number }[] = [];
  let t = s.way[0].rest, last: V = [s.way[0].x, s.way[0].y, s.way[0].z ?? 0];
  for (const w of s.way.slice(1)) { const b: V = [w.x, w.y, w.z ?? 0]; legs.push({ t0: t, t1: t + w.go, a: last, b, wob: 0.1 * (rnd() - 0.5) }); t += w.go + w.rest; last = b; }
  const T = t + 0.6;
  const ph = Array.from({ length: 12 }, () => 2 * Math.PI * rnd());
  const at = (q: number): V => {
    let p: V = [...legs[0].a];
    for (const l of legs) {
      if (q < l.t0) break;
      const u = Math.min(1, (q - l.t0) / (l.t1 - l.t0)), e = u * u * u * (10 - 15 * u + 6 * u * u), bow = l.wob * 16 * u * u * (1 - u) * (1 - u) * Math.sin(2 * Math.PI * u);
      const side = 0.03 * 16 * u * u * (1 - u) * (1 - u);
      p = [0, 1, 2].map((i) => l.a[i] + (l.b[i] - l.a[i]) * (e + bow)) as V;
      p[1] += side * (l.b[0] - l.a[0]); p[0] -= side * (l.b[1] - l.a[1]);
    }
    return p;
  };
  const moving = (q: number) => legs.some((l) => q > l.t0 && q < l.t1);
  const way = (q: number) => legs.reduce((d, l) => d + (q >= l.t1 ? Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]) : 0), 0);
  const sway = ((s.sway ?? 0) * Math.PI) / 180;
  const pose = (q: number): M => {
    // the phone turns a little with the arm; on a wall it stays flat
    const p = at(q), arm = 0.12 * (p[0] - legs[0].a[0]);
    const tilt = s.place === 'wall' ? 0.01 : 0.03;
    return rot(tilt * Math.sin(7 * p[0] + ph[0]) + sway * Math.sin(1.1 * q + ph[1]), tilt * Math.sin(5 * p[0] + 3 * p[1] + ph[2]) + sway * Math.sin(0.8 * q + ph[3]), -arm + sway * Math.sin(0.6 * q + ph[4]));
  };
  const gUp: V = s.place === 'wall' ? [0, 1, 0] : [0, 0, 1];
  const G = 9.807, EARTH: V = [18, -30, -25], OFF: V = [60, -35, 110];
  const accBias: V = [0.05, -0.08, 0.06], /* what is left after the correction by the system */ gyroBias: V = [0.0008, -0.0006, 0.001], scale: V = [1.004, 0.997, 1.003], gyroScale = 1.006;
  const f0 = s.f ?? 50;
  const finder = new CableFinder(f0);
  const log: CableResult['log'] = [];
  const h = 0.004;
  let shake: V = [0, 0, 0];
  const imu = (q: number) => {
    const R = pose(q), a0 = at(q - h), a1 = at(q), a2 = at(q + h);
    const move = moving(q), rough = move ? (s.place === 'wall' ? 0.25 : 0.12) : 0, trem = s.tremble ?? 0;
    const acc = [0, 1, 2].map((i) => (a2[i] - 2 * a1[i] + a0[i]) / (h * h) + gUp[i] * G) as V;
    // trembling at about 9 Hz, so its displacement is real but small
    // rubbing over the wall shakes the phone, but does not carry it away: noise without its slow part
    const was = shake;
    shake = [gauss(), gauss(), gauss()];
    const b = mulv(tr(R), acc).map((v, i) => v * scale[i] + accBias[i] + 0.02 * gauss() + rough * 0.7 * (shake[i] - was[i]) + trem * Math.SQRT2 * Math.sin(2 * Math.PI * (8 + i) * q + ph[5 + i]) * 0.6) as V;
    const D = mm(tr(pose(q - h)), pose(q + h));
    const w: V = [D[2][1] - D[1][2], D[0][2] - D[2][0], D[1][0] - D[0][1]].map((v, i) => (v / (4 * h)) * gyroScale + gyroBias[i] + 0.003 * gauss()) as V;
    return finder.motion({ t: q + 300, fx: b[0], fy: b[1], fz: b[2], wx: w[0], wy: w[1], wz: w[2] });
  };
  const drift: V = [0, 0, 0];
  let phase = 1, nextImu = 0.02, solveAt = 0, solved = false;
  for (let q = 0.03; q < T; q += 1 / 102.4) {
    while (nextImu < q) {
      if (imu(nextImu)) { solveAt = nextImu + 0.45; solved = false; }
      nextImu += 0.01;
    }
    phase += (2 * Math.PI * (f0 + 0.02 + 0.01 * Math.sin(q / 5))) / 102.4;
    const p = at(q), R = pose(q);
    const B: V = [EARTH[0], EARTH[1], EARTH[2]];
    // steel in the wall changes the constant field from place to place
    B[0] += 3 * Math.sin(9 * p[0] + 4 * p[1]); B[2] += 4 * Math.sin(7 * p[1] - 11 * p[0]);
    for (const k of cables) {
      const along = p[0] * k.c + p[1] * k.s, across = p[1] * k.c - p[0] * k.s - k.rho, up = p[2] + k.depth;
      k.lines.forEach((line, i) => {
        const o: V = [0, 0, 0];
        field(line, [along, across, up], o);
        const c = k.cores[i], a = phase + (c.phase * Math.PI) / 180;
        const I = c.I * Math.SQRT2 * (Math.cos(a) + (s.third ?? 0) * Math.cos(3 * phase + (c.phase * Math.PI) / 180 + 0.7));
        B[0] += I * (o[0] * k.c - o[1] * k.s); B[1] += I * (o[0] * k.s + o[1] * k.c); B[2] += I * o[2];
      });
    }
    if (s.far) for (let i = 0; i < 3; i++) B[i] += Math.SQRT2 * s.far[i] * Math.cos(phase + ((s.farPhase ?? 40) * Math.PI) / 180);
    for (let i = 0; i < 3; i++) drift[i] += 0.003 * gauss();
    if (!(s.drop && rnd() < s.drop)) {
      const m = mulv(tr(R), B);
      finder.push({ t: q + 300, x: m[0] + OFF[0] + drift[0] + 0.17 * gauss(), y: m[1] + OFF[1] + drift[1] + 0.17 * gauss(), z: m[2] + OFF[2] + drift[2] + 0.17 * gauss() });
    }
    if (solveAt && q > solveAt && !solved) {
      solved = true;
      if (finder.collect()) {
        const t0 = performance.now();
        const x = finder.solve(), ms = performance.now() - t0;
        const real = at(q), est = finder.tracker.pose.p;
        const path = Math.hypot(est[0] - (real[0] - legs[0].a[0]), est[1] - (real[1] - legs[0].a[1]), est[2] - (real[2] - legs[0].a[2]));
        if (!x) log.push({ t: q, across: NaN, angle: NaN, depth: NaN, kind: 'none', sRho: 0, sTheta: 0, sDepth: 0, current: null, fit: 0, misfit: 0, rival: 0, clear: false, sure: false, peak: 0, path, ms });
        else {
          // both offsets are measured from the phone, which is what the user sees
          const th = (s.angle * Math.PI) / 180;
          let d = x.theta - th;
          const flip = Math.round(d / Math.PI);
          d -= flip * Math.PI;
          const mine = (est[1] * Math.cos(x.theta) - est[0] * Math.sin(x.theta) - x.rho) * (flip % 2 ? -1 : 1);
          const truth = real[1] * Math.cos(th) - real[0] * Math.sin(th) - s.rho;
          log.push({ t: q, across: mine - truth, angle: (d * 180) / Math.PI, depth: x.depth - est[2] * 0 - (s.depth + legs[0].a[2]), kind: x.kind, sRho: x.sRho, sTheta: (x.sTheta * 180) / Math.PI, sDepth: x.sDepth, current: x.current, fit: x.fit, misfit: x.misfit, rival: x.rival, clear: x.clear, sure: x.sure, peak: x.peak, path, ms });
        }
      }
    }
  }
  return { finder, log };
}

// --- usual cables -------------------------------------------------------------
export const CABLES = {
  /** one conductor */
  single: (I: number): Core[] => [{ off: [0, 0], I, phase: 0 }],
  /** go and return side by side (m apart) */
  pair: (I: number, gap = 0.0035): Core[] => [{ off: [gap / 2, 0], I, phase: 0 }, { off: [-gap / 2, 0], I, phase: 180 }],
  /** three-core installation cable: phase, neutral and an idle earth conductor */
  threeCore: (I: number, r = 0.0022): Core[] => [{ off: [r, 0], I, phase: 0 }, { off: [-r / 2, r * 0.866], I, phase: 180 }],
  /** three balanced phases in a triangle */
  threePhase: (I: number, r = 0.012): Core[] => [0, 1, 2].map((k) => ({ off: [r * Math.cos((2 * Math.PI * k) / 3), r * Math.sin((2 * Math.PI * k) / 3)], I, phase: -120 * k })),
};

/** sideways strokes with stops, starting left of the origin */
export const sweep = (o: { from: number; to: number; y?: number; dy?: number; n: number; go: number; rest: number; z?: number }): Stop[] => {
  const out: Stop[] = [{ x: o.from, y: o.y ?? 0, z: o.z ?? 0, go: 0, rest: 1.2 }];
  for (let i = 0; i < o.n; i++) out.push({ x: i % 2 ? o.from : o.to, y: (o.y ?? 0) + (o.dy ?? 0) * (i + 1), z: o.z ?? 0, go: o.go, rest: o.rest });
  return out;
};
