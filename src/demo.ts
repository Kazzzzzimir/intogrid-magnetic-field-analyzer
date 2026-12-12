import type { Sample } from './analysis';

// Simulirani podatki magnetometra: popačen tok (npr. stikalni napajalnik),
// vzorčen s ~100 Hz z rahlim tresenjem časov, omrežna frekvenca počasi niha.

export interface DemoOptions {
  duration?: number; // s
  sampleRate?: number; // Hz
  jitter?: number; // s (std)
  mains?: number; // Hz
  mainsDrift?: number; // Hz (amplituda počasnega nihanja)
  noise?: number; // µT (std)
  fundamental?: number; // µT amplituda
  harmonics?: { n: number; pct: number; phaseDeg: number }[];
  seed?: number;
}

export const DEMO_HARMONICS = [
  { n: 3, pct: 62, phaseDeg: 170 },
  { n: 5, pct: 34, phaseDeg: -15 },
  { n: 7, pct: 14, phaseDeg: 160 },
  { n: 9, pct: 6, phaseDeg: -30 },
  { n: 11, pct: 4, phaseDeg: 140 },
  { n: 13, pct: 2.5, phaseDeg: -50 },
  { n: 2, pct: 1.5, phaseDeg: 30 },
];

export function demoSamples(o: DemoOptions = {}): Sample[] {
  const duration = o.duration ?? 20;
  const fs = o.sampleRate ?? 99.73;
  const jitter = o.jitter ?? 0.0002;
  const mains = o.mains ?? 50.012;
  const drift = o.mainsDrift ?? 0.006;
  const noise = o.noise ?? 1.2;
  const A1 = o.fundamental ?? 250;
  const harm = o.harmonics ?? DEMO_HARMONICS;
  let seed = o.seed ?? 12345;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

  const dir = [0.55, -0.35, 0.76];
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  const earth = [22, -8, -41];
  const out: Sample[] = [];
  const t0 = 5000 + rnd() * 100; // čas od zagona telefona
  const n = Math.floor(duration * fs);
  for (let i = 0; i < n; i++) {
    const t = i / fs + gauss() * jitter;
    // faza z nihanjem frekvence: f(t) = mains + drift·sin(2π t / 40)
    const ph = 2 * Math.PI * (mains * t - (drift * 40 / (2 * Math.PI)) * Math.cos((2 * Math.PI * t) / 40));
    let v = A1 * Math.sin(ph);
    for (const h of harm) v += ((A1 * h.pct) / 100) * Math.sin(h.n * ph + (h.phaseDeg * Math.PI) / 180);
    out.push({
      t: t0 + t,
      x: earth[0] + (v * dir[0]) / len + gauss() * noise,
      y: earth[1] + (v * dir[1]) / len + gauss() * noise,
      z: earth[2] + (v * dir[2]) / len + gauss() * noise,
    });
  }
  return out;
}

export function expectedThd(harm = DEMO_HARMONICS): number {
  return Math.sqrt(harm.reduce((s, h) => s + h.pct * h.pct, 0));
}
