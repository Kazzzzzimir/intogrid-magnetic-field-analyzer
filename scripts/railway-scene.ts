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
  /** phone turned about the vertical (degrees) */
  askew?: number;
  /** the phone is moved at this time (s) */
  bump?: number;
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

export function runScene(s: Scene) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const gauss = () => { let u = -6; for (let i = 0; i < 12; i++) u += rnd(); return u; };
  const wagons = Array.from({ length: s.wagons }, (): V => [1500 + 1500 * rnd(), 2500 * (rnd() - 0.5), -3500 - 1500 * rnd()]);
  const rec = new RailRecorder();
  const drift: V = [0, 0, 0];
  const log: ({ t: number } & Vec)[] = [];
  let f: V = [0, 0, 0], last = -1;
  const W = 5.5 - s.h, R = -s.h;
  for (let t = 0; t < s.T; t += 1 / 102.4) {
    if (t - last > 0.05) {
      last = t;
      const p = (t - s.pass) * s.v, I = s.I(t);
      f = [0, 0, 0];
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
      if (s.wagons) dipole([s.d, p - 9, 2 - s.h], [4000, 1500, -9000], f);
      wagons.forEach((m, i) => dipole([s.d, p - 32 - 25 * i, 1.8 - s.h], m, f));
      for (let a = 0; a < 3; a++) drift[a] += gauss() * 0.004;
    }
    const a = ((s.askew ?? 0) * Math.PI) / 180;
    let x = f[0] * Math.cos(a) + f[1] * Math.sin(a), y = f[1] * Math.cos(a) - f[0] * Math.sin(a), z = f[2];
    if (s.bump && t > s.bump) { x += 6; y -= 9; z += 3; }
    rec.push({ t: t + 500, x: 22 + x + drift[0] + 0.17 * gauss(), y: -5 + y + drift[1] + 0.17 * gauss(), z: -41 + z + drift[2] + 0.17 * gauss() });
    const n = Math.floor(t) !== Math.floor(t + 1 / 102.4) ? rec.now() : null;
    if (n) log.push({ t, ...n });
  }
  /** field (mean of the last second) at time t */
  const at = (t: number): Vec => log.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  return { rec, at };
}
