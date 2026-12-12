import type { Sample } from './analysis';

/**
 * Spekter vidnih (preslikanih) frekvenc 0 … fs/2.
 *
 * Magnetometer vzorči ~100-krat na sekundo, zato je vsak harmonik n·f viden
 * na preslikani frekvenci. Spekter pokaže vse, kar je v signalu: harmonike na
 * njihovih preslikanih mestih in vrhove, ki niso harmoniki (medharmoniki,
 * drugi viri, nihanje obremenitve).
 *
 * Metoda: Welch – signal se razdeli na odseke (~5 s), vsak odsek dobi Hannovo
 * okno in DFT pri dejanskih časih vzorcev, moči odsekov se povprečijo.
 */
export interface Spectrum {
  freq: number[]; // Hz (vidna frekvenca)
  amp: number[]; // µT RMS
  fsHalf: number;
  /** kje so vidni harmoniki osnovne frekvence f */
  marks: { n: number; f: number }[];
}

export function computeSpectrum(
  raw: Sample[], dir: [number, number, number], f0: number, maxHarm: number, points = 500,
): Spectrum | null {
  const data = [...raw].sort((a, b) => a.t - b.t);
  const N = data.length;
  if (N < 100) return null;
  const t0 = data[0].t;
  const t = data.map((d) => d.t - t0);
  const T = t[N - 1];
  if (!(T > 1)) return null;
  const fsMean = (N - 1) / T;
  const fsHalf = fsMean / 2;

  // projekcija na smer analize
  const v = data.map((d) => dir[0] * d.x + dir[1] * d.y + dir[2] * d.z);

  // odseki ~5 s (najmanj 1), z 50 % prekrivanjem
  const segLen = Math.min(T, 5);
  const segs: [number, number][] = [];
  for (let a = 0; a + segLen <= T + 1e-9; a += segLen / 2) segs.push([a, a + segLen]);
  if (!segs.length) segs.push([0, T]);
  // pri dolgih oknih največ 12 odsekov (enakomerno izbranih), da je izračun hiter
  const useSegs = segs.length > 12 ? Array.from({ length: 12 }, (_, j) => segs[Math.round((j * (segs.length - 1)) / 11)]) : segs;

  const fMin = Math.max(0.3, 2 / segLen);
  const step = (fsHalf - fMin) / (points - 1);
  const freq: number[] = [];
  for (let k = 0; k < points; k++) freq.push(fMin + k * step);
  const pow = new Float64Array(points);

  let i0 = 0;
  let nSeg = 0;
  for (const [a, b] of useSegs) {
    while (i0 < N && t[i0] < a) i0++;
    let i1 = i0;
    while (i1 < N && t[i1] <= b) i1++;
    const n = i1 - i0;
    if (n < 20) continue;
    nSeg++;
    // odstrani povprečje in linearni trend odseka
    let tm = 0, vm = 0;
    for (let i = i0; i < i1; i++) { tm += t[i]; vm += v[i]; }
    tm /= n; vm /= n;
    let num = 0, den = 0;
    for (let i = i0; i < i1; i++) { const d = t[i] - tm; num += d * (v[i] - vm); den += d * d; }
    const kk = den > 0 ? num / den : 0;
    const x = new Float64Array(n), w = new Float64Array(n), tt = new Float64Array(n);
    let wSum = 0;
    for (let i = 0; i < n; i++) {
      const ti = t[i0 + i];
      const u = (ti - a) / (b - a);
      w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * u); // Hann
      wSum += w[i];
      x[i] = (v[i0 + i] - vm - kk * (ti - tm)) * w[i];
      tt[i] = ti;
    }
    // DFT pri dejanskih časih; fazor se po frekvencah vrti z množenjem (brez sin/cos v notranji zanki)
    const re = new Float64Array(points), im = new Float64Array(points);
    const dOm = 2 * Math.PI * step;
    for (let i = 0; i < n; i++) {
      const ph0 = 2 * Math.PI * freq[0] * tt[i];
      let c = Math.cos(ph0), sn = Math.sin(ph0);
      const dc = Math.cos(dOm * tt[i]), ds = Math.sin(dOm * tt[i]);
      const xi = x[i];
      for (let k = 0; k < points; k++) {
        re[k] += xi * c; im[k] -= xi * sn;
        const nc = c * dc - sn * ds;
        sn = sn * dc + c * ds; c = nc;
      }
    }
    for (let k = 0; k < points; k++) {
      // amplituda sinusa: 2·|X|/Σw, RMS = amplituda/√2
      const A = (2 * Math.hypot(re[k], im[k])) / wSum;
      pow[k] += (A * A) / 2;
    }
  }
  if (!nSeg) return null;
  const amp = Array.from(pow, (p) => Math.sqrt(p / nSeg));

  // vidna mesta harmonikov (preslikava v 0 … fs/2)
  const marks: { n: number; f: number }[] = [];
  for (let n = 1; n <= maxHarm; n++) {
    let r = (n * f0) % fsMean;
    if (r > fsHalf) r = fsMean - r;
    if (r >= fMin) marks.push({ n, f: r });
  }
  return { freq, amp, fsHalf, marks };
}

/** Linearna interpolacija amplitude (src) na frekvence dst; izven obsega NaN. */
export function resampleSpectrum(srcF: number[], srcA: number[], dstF: number[]): number[] {
  const out: number[] = [];
  let j = 0;
  for (const f of dstF) {
    if (f < srcF[0] || f > srcF[srcF.length - 1]) { out.push(NaN); continue; }
    while (j < srcF.length - 2 && srcF[j + 1] < f) j++;
    const u = (f - srcF[j]) / (srcF[j + 1] - srcF[j] || 1);
    out.push(srcA[j] + u * (srcA[j + 1] - srcA[j]));
  }
  return out;
}
