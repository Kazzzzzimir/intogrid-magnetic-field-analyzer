// Posneto ozadje (polje okolice in šum telefona brez merjenega vodnika) za črte na grafih.

import type { Analysis, Sample } from './analysis';
import type { V3 } from './view3d';

/** Razpršenost ozadja po oseh (kovariančna matrika brez srednje vrednosti in lezenja): xx, yy, zz, xy, xz, yz. */
export type Cov = [number, number, number, number, number, number];

export function backgroundCov(raw: Sample[]): Cov {
  const n = raw.length;
  if (n < 3) return [0, 0, 0, 0, 0, 0];
  const t0 = raw[0].t;
  let tm = 0;
  for (const d of raw) tm += d.t - t0;
  tm /= n;
  const res = (['x', 'y', 'z'] as const).map((k) => {
    let vm = 0, num = 0, den = 0;
    for (const d of raw) vm += d[k];
    vm /= n;
    for (const d of raw) { const u = d.t - t0 - tm; num += u * (d[k] - vm); den += u * u; }
    const b = den > 0 ? num / den : 0;
    return raw.map((d) => d[k] - vm - b * (d.t - t0 - tm));
  });
  const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < n; i++) s += a[i] * b[i]; return s / n; };
  const [x, y, z] = res;
  return [dot(x, x), dot(y, y), dot(z, z), dot(x, y), dot(x, z), dot(y, z)];
}

/** RMS ozadja v smeri d (µT), skupaj s šumom senzorja */
export const covRms = (c: Cov, d: V3) =>
  Math.sqrt(Math.max(0, c[0] * d[0] * d[0] + c[1] * d[1] * d[1] + c[2] * d[2] * d[2] + 2 * (c[3] * d[0] * d[1] + c[4] * d[0] * d[2] + c[5] * d[1] * d[2])));

/** Periodični del ozadja: harmoniki, ki izstopajo iz šuma, za vse tri osi. */
export interface BackgroundField {
  frequency: number;
  /** pot konice vektorja v eni periodi (kot SpaceField.loop) */
  loop: V3[];
  peak: number;
  /** a·cos(nφ) + b·sin(nφ) */
  harm: { n: number; a: V3; b: V3 }[];
}

/** null = v ozadju ni polja s to frekvenco, ki bi izstopalo iz šuma */
export function backgroundField(r: Analysis): BackgroundField | null {
  const lp = r.space?.loop;
  if (!lp) return null;
  const N = lp.length;
  const thr = 1.5 * 3.5 * r.quality.noise * Math.sqrt(2 / r.nSamples);
  const harm: BackgroundField['harm'] = [];
  for (let n = 1; n <= r.maxHarmonic; n++) {
    const a: V3 = [0, 0, 0], b: V3 = [0, 0, 0];
    for (let j = 0; j < N; j++) {
      const c = (2 / N) * Math.cos((2 * Math.PI * n * j) / N), s = (2 / N) * Math.sin((2 * Math.PI * n * j) / N);
      for (let k = 0; k < 3; k++) { a[k] += lp[j][k] * c; b[k] += lp[j][k] * s; }
    }
    if (Math.hypot(...a, ...b) > thr) harm.push({ n, a, b });
  }
  if (!harm.length) return null;
  let peak = 0;
  const loop = lp.map((_, j): V3 => {
    const p: V3 = [0, 0, 0];
    for (const h of harm) {
      const c = Math.cos((2 * Math.PI * h.n * j) / N), s = Math.sin((2 * Math.PI * h.n * j) / N);
      for (let k = 0; k < 3; k++) p[k] += h.a[k] * c + h.b[k] * s;
    }
    peak = Math.max(peak, Math.hypot(...p));
    return p;
  });
  return { frequency: r.frequency, loop, peak, harm };
}

/**
 * Ozadje, kot ga vidi izbrana smer merjenja: oblika v eni periodi (osnovni harmonik je sinus z začetkom
 * v 0, kot pri meritvi; dejanski fazni zamik med posnetkoma ni znan) in amplitude harmonikov.
 */
export function backgroundIn(f: BackgroundField, d: V3, N = 256): { waveform: number[]; amp: Map<number, number>; peak: number } {
  const dot = (v: V3) => v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
  const cs = f.harm.map((h) => ({ n: h.n, a: dot(h.a), b: dot(h.b) }));
  const h1 = cs.find((h) => h.n === 1);
  // a·cos φ + b·sin φ = A·sin(φ + φ0)
  const ph0 = h1 ? Math.atan2(h1.a, h1.b) : 0;
  let peak = 0;
  const waveform = Array.from({ length: N }, (_, j) => {
    const x = (2 * Math.PI * j) / N - ph0;
    let v = 0;
    for (const h of cs) v += h.a * Math.cos(h.n * x) + h.b * Math.sin(h.n * x);
    peak = Math.max(peak, Math.abs(v));
    return v;
  });
  return { waveform, amp: new Map(cs.map((h) => [h.n, Math.hypot(h.a, h.b)])), peak };
}
