// Hitra ocena polja v prostoru za sprotni 3D prikaz.
//
// Celotni izračun (analysis.ts) potrebuje vsaj 3 s vzorcev in povpreči celo okno, zato po premiku
// telefona še nekaj sekund kaže mešanico stare in nove lege. Pot konice vektorja pa je pri znani
// frekvenci določena že iz ~0,4 s: pri ~102,4 Hz vzorčenju zaporedni vzorci 50 Hz polja v tem času
// enakomerno pokrijejo celo periodo. Tu je zato manjši model (počasna sprememba + lihi harmoniki) na kratkem
// izseku. Dokler se polje ne spremeni, se izsek daljša in šum pada.
//
// Pri vzorčenju tik ob 2·f ali f (npr. 100,0 ali 50,3 Hz) se faza premika prepočasi, zato kratek izsek
// krivulje ne določi. To pokaže pogojenost modela; takrat hitre ocene ni in velja celotni izračun.

import type { Sample, SpaceField } from './analysis';

type V3 = [number, number, number];

/** najkrajši izsek, s; pri 0,35 s (faza še ni pokrita) je napaka krivulje že dvakrat večja */
export const QUICK_MIN = 0.42;
/** najdaljši izsek, s: pri frekvenci iz celotnega izračuna / pri nazivni frekvenci */
const MAX_KNOWN = 2;
const MAX_NOMINAL = 0.7;
/** negotovost frekvence, Hz (omeji harmonike: pri n-tem je zamik faze n-krat večji) */
const DF_KNOWN = 0.01;
const DF_NOMINAL = 0.04;
/** počasna sprememba (statično polje med premikanjem telefona): 1, u, u², u³ */
const POLY = 4;
const ODD = [1, 3, 5, 7, 9, 11, 13];
/** najmanjši delež stolpca, ki ga prejšnji stolpci modela ne pojasnijo */
const MIN_FREE = 0.3;
/** hitrejša sprememba statičnega polja v najkrajšem izseku (µT, delež izmeničnega polja) = telefon se obrača */
const TURN_UT = 4;
const TURN_REL = 0.1;
/** frekvence, ki se od nazivne odmikajo tako malo, da kratek izsek deluje tudi brez celotnega izračuna */
const STEADY = [50, 60, 16.7];

export interface QuickFit {
  f: number;
  from: number;
  to: number;
  n: number;
  /** varianca šuma na os (µT²) */
  noise: number;
  /** varianca koeficienta osnovnega harmonika v enotah 2·noise/n (1 = najboljše mogoče) */
  spread: number;
  /** a·cos(nθ) + b·sin(nθ), θ = 2πf(t − sredina izseka) */
  harm: { n: number; a: V3; b: V3 }[];
  /** energija osnovnega harmonika v vzorcih (µT²) */
  power: number;
  /** sprememba statičnega polja v izseku, µT */
  drift: number;
  points: V3[];
}

/** Model na vzorcih d[i0..i1); null, če izsek krivulje ne določa. */
export function quickFit(d: Sample[], i0: number, i1: number, f: number, maxN: number): QuickFit | null {
  const N = i1 - i0;
  if (N < 20) return null;
  const from = d[i0].t, to = d[i1 - 1].t;
  const mid = (from + to) / 2, half = (to - from) / 2;
  if (!(half > 0)) return null;
  // ortonormirani stolpci (Gram-Schmidt): sproti pove, ali nov harmonik izsek sploh loči od prejšnjih
  const Q: Float64Array[] = [];
  const R: number[][] = [];
  const project = (v: Float64Array): number[] => {
    const r: number[] = [];
    for (const q of Q) {
      let s = 0;
      for (let i = 0; i < N; i++) s += q[i] * v[i];
      for (let i = 0; i < N; i++) v[i] -= s * q[i];
      r.push(s);
    }
    let s = 0;
    for (let i = 0; i < N; i++) s += v[i] * v[i];
    r.push(Math.sqrt(s));
    return r;
  };
  const accept = (v: Float64Array, r: number[]) => {
    const k = 1 / r[r.length - 1];
    for (let i = 0; i < N; i++) v[i] *= k;
    Q.push(v);
    R.push(r);
  };
  for (let p = 0; p < POLY; p++) {
    const v = new Float64Array(N);
    for (let i = 0; i < N; i++) v[i] = ((d[i0 + i].t - mid) / half) ** p;
    accept(v, project(v));
  }
  const ns: number[] = [];
  for (const n of ODD) {
    if (n > maxN || (n > 1 && N < 2.5 * (Q.length + 2))) break;
    const c = new Float64Array(N), s = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const th = 2 * Math.PI * n * f * (d[i0 + i].t - mid);
      c[i] = Math.cos(th);
      s[i] = Math.sin(th);
    }
    const rc = project(c);
    const fc = (rc[rc.length - 1] ** 2 * 2) / N;
    if (fc < MIN_FREE) { if (n === 1) return null; break; }
    accept(c, rc);
    const rs = project(s);
    const fs = (rs[rs.length - 1] ** 2 * 2) / N;
    if (fs < MIN_FREE) {
      if (n === 1) return null;
      Q.pop(); R.pop();
      break;
    }
    accept(s, rs);
    ns.push(n);
  }
  const P = Q.length;
  if (N <= P + 5) return null;
  // varianca koeficientov osnovnega harmonika: vrstici inverza R (upošteva prekrivanje z vsemi stolpci)
  let spread = 1;
  for (const row of [POLY, POLY + 1]) {
    const w = new Array<number>(P).fill(0);
    let v = 0;
    for (let j = row; j < P; j++) {
      let s = j === row ? 1 : 0;
      for (let q = row; q < j; q++) s -= w[q] * R[j][q];
      w[j] = s / R[j][j];
      v += w[j] * w[j];
    }
    spread = Math.max(spread, (v * N) / 2);
  }
  const co: number[][] = [];
  const base = [new Float64Array(N), new Float64Array(N), new Float64Array(N)];
  let rest = 0, power = 0;
  (['x', 'y', 'z'] as const).forEach((ax, k) => {
    const m = d[i0][ax]; // odštejemo velik stalni del, da ostane natančnost
    let total = 0;
    for (let i = 0; i < N; i++) { const v = d[i0 + i][ax] - m; base[k][i] = v; total += v * v; }
    const g = Q.map((q) => { let s = 0; for (let i = 0; i < N; i++) s += q[i] * base[k][i]; return s; });
    let expl = 0;
    for (const s of g) expl += s * s;
    rest += Math.max(0, total - expl);
    power += g[POLY] ** 2 + g[POLY + 1] ** 2;
    const c = new Array<number>(P).fill(0);
    for (let j = P - 1; j >= 0; j--) {
      let s = g[j];
      for (let q = j + 1; q < P; q++) s -= R[q][j] * c[q];
      c[j] = s / R[j][j];
    }
    co.push(c);
    for (let i = 0; i < N; i++) {
      const u = (d[i0 + i].t - mid) / half;
      base[k][i] -= c[0] + u * (c[1] + u * (c[2] + u * c[3]));
    }
  });
  const slow = [-1, -0.5, 0, 0.5, 1].map((u) => co.map((c) => u * (c[1] + u * (c[2] + u * c[3]))) as V3);
  const drift = Math.sqrt(Math.max(...slow.flatMap((p) => slow.map((q) => len2([p[0] - q[0], p[1] - q[1], p[2] - q[2]])))));
  const noise = rest / (3 * (N - P));
  const harm = ns.map((n, j) => ({
    n,
    a: co.map((c) => c[POLY + 2 * j]) as V3,
    b: co.map((c) => c[POLY + 2 * j + 1]) as V3,
  })).filter((h) => h.n === 1 || len2(h.a) + len2(h.b) > (45 * noise) / N);
  const points = Array.from({ length: N }, (_, i): V3 => [base[0][i], base[1][i], base[2][i]]);
  return { f, from, to, n: N, noise, spread, harm, power, drift, points };
}

const dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
const len2 = (p: V3) => dot(p, p);

/** kvadrat razdalje med osnovnima harmonikoma pri najugodnejšem medsebojnem zamiku faze */
function apart(p: { a: V3; b: V3 }, q: { a: V3; b: V3 }): number {
  const re = dot(p.a, q.a) + dot(p.b, q.b), im = dot(p.a, q.b) - dot(p.b, q.a);
  return len2(p.a) + len2(p.b) + len2(q.a) + len2(q.b) - 2 * Math.hypot(re, im);
}

/** osnovni harmonik iz poti celotnega izračuna */
function fundamental(loop: V3[]): { a: V3; b: V3 } {
  const a: V3 = [0, 0, 0], b: V3 = [0, 0, 0];
  const N = loop.length;
  loop.forEach((p, j) => {
    const c = (2 / N) * Math.cos((2 * Math.PI * j) / N), s = (2 / N) * Math.sin((2 * Math.PI * j) / N);
    for (let k = 0; k < 3; k++) { a[k] += p[k] * c; b[k] += p[k] * s; }
  });
  return { a, b };
}

/** ista oblika podatkov kot pri celotnem izračunu */
export function quickSpace(q: QuickFit): SpaceField {
  const N = 256;
  let peak = 0;
  const loop = Array.from({ length: N }, (_, j): V3 => {
    const p: V3 = [0, 0, 0];
    for (const h of q.harm) {
      const th = (2 * Math.PI * h.n * j) / N, c = Math.cos(th), s = Math.sin(th);
      for (let k = 0; k < 3; k++) p[k] += h.a[k] * c + h.b[k] * s;
    }
    peak = Math.max(peak, Math.sqrt(len2(p)));
    return p;
  });
  const { a, b } = q.harm[0];
  const aa = len2(a), bb = len2(b), ab = dot(a, b);
  const root = Math.sqrt((aa - bb) ** 2 + 4 * ab * ab);
  const major = (aa + bb + root) / 2, minor = Math.max(0, (aa + bb - root) / 2);
  const ph = 0.5 * Math.atan2(2 * ab, aa - bb);
  const axis = a.map((v, k) => (v * Math.cos(ph) + b[k] * Math.sin(ph)) / Math.sqrt(major || 1)) as V3;
  return { loop, points: q.points, peak, axis, ratio: major > 0 ? Math.sqrt(minor / major) : 0 };
}

const firstAfter = (d: Sample[], t: number) => {
  let lo = 0, hi = d.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (d[m].t < t) lo = m + 1; else hi = m; }
  return lo;
};

/**
 * Sledi polju med sprotnim merjenjem: iz zadnjih vzorcev pove, ali se je polje od celotnega izračuna
 * že spremenilo, in vrne hitro oceno. Izsek se začne ob zadnji zaznani spremembi.
 */
export class QuickTracker {
  private since = -Infinity;
  private quick = true;
  private loop: V3[] | null = null;
  private fund: { a: V3; b: V3 } | null = null;

  /**
   * buf: vzorci po času; nominal: nazivna frekvenca ali seznam kandidatov; known: frekvenca zadnjega
   * celotnega izračuna; full: polje iz celotnega izračuna, ki je zdaj na zaslonu, in čas njegovega
   * prvega vzorca. Vrne hitro oceno ali null, če naj ostane celotni izračun.
   */
  step(buf: Sample[], nominal: number | number[], known: number | null, full: SpaceField | null, fullFrom = 0): QuickFit | null {
    const M = buf.length;
    if (M < 20) { this.quick = true; return null; }
    const end = buf[M - 1].t;
    const start = buf[0].t;
    if (this.since > end || this.since < start) this.since = start;
    if (end - start < QUICK_MIN) { this.quick = true; return null; }
    const iS = firstAfter(buf, end - QUICK_MIN);
    const f = known ?? this.pick(buf, iS, nominal);
    if (f === null) return null;
    const df = known ? DF_KNOWN : DF_NOMINAL;
    const maxN = (T: number) => 0.25 / (df * T);
    const short = quickFit(buf, iS, M, f, maxN(QUICK_MIN));
    if (!short) return null;
    const z = short.harm[0];
    if (short.drift > Math.max(TURN_UT, TURN_REL * Math.sqrt(len2(z.a) + len2(z.b)))) this.since = end - QUICK_MIN;
    let best = short;
    const iL = firstAfter(buf, Math.max(this.since, end - (known ? MAX_KNOWN : MAX_NOMINAL)));
    if (end - buf[iL].t > 1.3 * QUICK_MIN) {
      const long = quickFit(buf, iL, M, f, maxN(end - buf[iL].t));
      if (long && this.same(short, long.harm[0], 0.1)) best = long;
      else this.since = end - QUICK_MIN;
    }
    // okno celotnega izračuna, ki sega pred spremembo, vsebuje še staro lego (in zasuk telefona vmes)
    if (!full || fullFrom < this.since) { this.quick = true; return best; }
    if (full.loop !== this.loop) { this.loop = full.loop; this.fund = fundamental(full.loop); }
    // različna praga, da prikaz ne preskakuje med obema ocenama
    this.quick = !this.same(best, this.fund!, this.quick ? 0.07 : 0.12);
    return this.quick ? best : null;
  }

  /** razlika je v mejah šuma (verjetnost lažnega preskoka ~1e-5) ali pod deležem rel */
  private same(q: QuickFit, ref: { a: V3; b: V3 }, rel: number): boolean {
    const size = len2(ref.a) + len2(ref.b);
    return apart(q.harm[0], ref) <= (35 * 2 * q.noise * q.spread) / q.n + rel * rel * size;
  }

  /** pred prvim celotnim izračunom: nazivna frekvenca z največ energije; prva ima prednost */
  private pick(buf: Sample[], i0: number, nominal: number | number[]): number | null {
    if (typeof nominal === 'number') return STEADY.includes(nominal) ? nominal : null;
    const fits = nominal.map((f) => quickFit(buf, i0, buf.length, f, 1));
    let k = 0;
    for (let i = 0; i < fits.length; i++) {
      const q = fits[i];
      // kandidata, ki ga kratek izsek ne določa, ni mogoče primerjati z drugimi
      if (!q) return null;
      // sam šum ne sme izbrati druge frekvence (šum da v povprečju power = 6·noise)
      if (q.power > 40 * q.noise && q.power > 2 * fits[0]!.power && q.power > fits[k]!.power) k = i;
    }
    return STEADY.includes(nominal[k]) ? nominal[k] : null;
  }
}
