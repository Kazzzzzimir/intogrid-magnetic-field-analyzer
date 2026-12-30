// Simulated train on a 3 kV DC line for testing src/railway.ts: finite straight conductors (Biot–Savart),
// return current leaking from the rails into the ground, iron of the train as dipoles, sensor noise and drift.
import { RailRecorder, type Vec } from '../src/railway.ts';

type V = [number, number, number];

export interface Scene {
  /** distance to the track axis and height of the phone above the rails (m) */
  d: number; h: number;
  /** speed (m/s, towards +Y); the locomotive is beside the phone at `pass` (s) */
  v: number; pass: number;
  /** current of the train (A) */
  I: (t: number) => number;
  /** share of the current fed from the substation at yA (the rest comes from yB) */
  fA: number; yA: number; yB: number;
  /** decay length of the rail current (m) */
  leak: number;
  wagons: number;
  /** duration (s) */
  T: number;
  /** phone turned about the vertical, then leaned about its long and its short edge (degrees) */
  askew?: number; roll?: number; pitch?: number;
  /** the phone is moved at this time (s) by these angles (about the vertical, about the short edge; degrees) */
  bump?: number; bumpBy?: [number, number];
  /** alternating current of this frequency (Hz); the currents are then RMS values */
  ac?: number;
  /** steady 50 Hz field of other lines (µT RMS, in the axes of the track) */
  other?: V;
  /** share of samples that the phone leaves out */
  drop?: number;
  /** Zero is tapped at this time (s) */
  tapZero?: number;
  /** no motion sensors */
  blind?: boolean;
  /** the train stops beside the phone for this long (s) */
  stop?: number;
}
export const SCENE: Scene = {
  d: 10, h: 0, v: 22, pass: 60, fA: 1, yA: -6000, yB: 9000, leak: 8000, wagons: 6, T: 90,
  I: (t) => 900 * Math.max(0, Math.min(1, (t - 15) / 10)),
};

function segment(a: V, b: V, I: number, o: V) {
  const L = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const c = [a[1] * L[2] - a[2] * L[1], a[2] * L[0] - a[0] * L[2], a[0] * L[1] - a[1] * L[0]]; // L × (−a)
  const c2 = c[0] ** 2 + c[1] ** 2 + c[2] ** 2;
  if (c2 < 1e-9) return;
  const dot = (p: V) => -(L[0] * p[0] + L[1] * p[1] + L[2] * p[2]) / Math.hypot(...p);
  const k = ((0.1 * I) / c2) * (dot(a) - dot(b));
  for (let i = 0; i < 3; i++) o[i] += k * c[i];
}
function dipole(p: V, m: V, o: V) {
  const R = Math.hypot(...p), n = p.map((q) => -q / R), d = m[0] * n[0] + m[1] * n[1] + m[2] * n[2];
  for (let i = 0; i < 3; i++) o[i] += (0.1 * (3 * n[i] * d - m[i])) / R ** 3;
}
const GRID = [0, 3, 6, 10, 15, 22, 32, 48, 70, 100, 150, 250, 500, 1000, 2000, 4000].flatMap((v) => (v ? [v, -v] : [0]));

/** constant field of the Earth in the axes of the track, and the offset of the sensor in the axes of the phone (µT) */
const EARTH: V = [14, -17, -42], OFFSET: V = [60, -35, 110];

/** track axes to phone axes */
function attitude(yaw: number, roll: number, pitch: number): V[] {
  const k = Math.PI / 180, mul = (a: V[], b: V[]) => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]) as V);
  const [cy, sy, cr, sr, cp, sp] = [yaw, roll, pitch].flatMap((q) => [Math.cos(q * k), Math.sin(q * k)]);
  return mul([[1, 0, 0], [0, cp, sp], [0, -sp, cp]], mul([[cr, 0, -sr], [0, 1, 0], [sr, 0, cr]], [[cy, sy, 0], [-sy, cy, 0], [0, 0, 1]]));
}
const turn = (m: V[], v: V): V => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as V;

export function runScene(s: Scene) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const gauss = () => { let u = -6; for (let i = 0; i < 12; i++) u += rnd(); return u; };
  const wagons = Array.from({ length: s.wagons }, (): V => [1500 + 1500 * rnd(), 2500 * (rnd() - 0.5), -3500 - 1500 * rnd()]);
  const rec = new RailRecorder();
  const drift: V = [0, 0, 0];
  const log: ({ t: number } & Vec)[] = [];
  let f: V = [0, 0, 0], iron: V = [0, 0, 0], last = -1, tick = 0, phase = 0;
  const W = 5.5 - s.h, R = -s.h;
  for (let t = 0; t < s.T; t += 1 / 102.4) {
    if (t - last > 0.05) {
      last = t;
      const p = (t < s.pass ? t - s.pass : Math.max(0, t - s.pass - (s.stop ?? 0))) * s.v, I = s.I(t);
      f = [0, 0, 0];
      iron = [0, 0, 0];
      segment([s.d, s.yA, W], [s.d, p, W], I * s.fA, f);
      segment([s.d, s.yB, W], [s.d, p, W], I * (1 - s.fA), f);
      segment([s.d, p, W], [s.d, p, R], I, f);
      const flow = (y: number, y0: number, q: number) => (q / 2) * Math.sign(y - y0) * Math.exp(-Math.abs(y - y0) / s.leak);
      const g = [...GRID, p].sort((a, b) => a - b);
      for (let i = 1; i < g.length; i++) {
        if (g[i] - g[i - 1] < 1e-6) continue;
        const y = (g[i] + g[i - 1]) / 2;
        const ir = flow(y, p, I) - flow(y, s.yA, I * s.fA) - flow(y, s.yB, I * (1 - s.fA));
        for (const q of [-0.75, 0.75]) segment([s.d + q, g[i - 1], R], [s.d + q, g[i], R], ir / 2, f);
      }
      if (s.wagons) dipole([s.d, p - 9, 2 - s.h], [4000, 1500, -9000], iron);
      wagons.forEach((m, i) => dipole([s.d, p - 32 - 25 * i, 1.8 - s.h], m, iron));
      for (let a = 0; a < 3; a++) drift[a] += gauss() * 0.004;
    }
    // position of the phone; moving it takes half a second
    const pose = (q: number) => {
      const k = s.bump ? Math.max(0, Math.min(1, (q - s.bump) / 0.5)) : 0, b = s.bumpBy ?? [12, 4];
      return attitude((s.askew ?? 0) + k * b[0], s.roll ?? 0, (s.pitch ?? 0) + k * b[1]);
    };
    const m = pose(t);
    if (s.tapZero && t >= s.tapZero && t - 1 / 102.4 < s.tapZero) rec.setZero();
    if (!s.blind && ++tick % 2 === 0) {
      // rotation rate in phone axes from the position a moment earlier, with noise and the shaking of the ground
      const h = 2 / 102.4, m0 = pose(t - h), near = Math.abs((t - s.pass) * s.v) < 80 ? 0.03 : 0;
      const w = [0, 1, 2].map((i) => { const [j, k] = [(i + 1) % 3, (i + 2) % 3]; return (m0[j][0] * m[k][0] + m0[j][1] * m[k][1] + m0[j][2] * m[k][2]) / -h + 0.002 * gauss() + near * gauss(); });
      const u = turn(m, [0.002 * gauss(), 0.002 * gauss(), 1]);
      rec.motion({ t: t + 500, up: { x: u[0], y: u[1], z: u[2] }, w: { x: w[0], y: w[1], z: w[2] } });
    }
    // the frequency of the grid wanders a little; a locomotive adds the third and the fifth harmonic
    phase += (2 * Math.PI * ((s.ac ?? 0) * (1 + 0.0004 * Math.sin(t / 15)))) / 102.4;
    const wave = s.ac ? Math.SQRT2 * (Math.cos(phase) + 0.15 * Math.cos(3 * phase + 1) + 0.06 * Math.cos(5 * phase)) : 1;
    const hum = Math.SQRT2 * Math.cos(2 * Math.PI * 50.01 * t), o = s.other ?? [0, 0, 0];
    if (s.drop && rnd() < s.drop) continue;
    const q = turn(m, [0, 1, 2].map((i) => f[i] * wave + iron[i] + o[i] * hum + EARTH[i]) as V);
    rec.push({ t: t + 500, x: OFFSET[0] + q[0] + drift[0] + 0.17 * gauss(), y: OFFSET[1] + q[1] + drift[1] + 0.17 * gauss(), z: OFFSET[2] + q[2] + drift[2] + 0.17 * gauss() });
    const n = Math.floor(t) !== Math.floor(t + 1 / 102.4) ? rec.now() : null;
    if (n) log.push({ t, ...n });
  }
  /** field (mean of the last second) at time t */
  const at = (t: number): Vec => log.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  return { rec, at };
}
