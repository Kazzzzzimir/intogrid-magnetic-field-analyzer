// Analiza toka iz magnetometra z ekvivalentnim (stroboskopskim) vzorčenjem.
//
// Senzor vzorči ~50–100 Hz, omrežni tok pa ima 50 Hz. Ker je tok periodičen,
// vsak vzorec pade na drugo mesto v periodi. Iz točnih časov vzorcev in zelo
// natančno določene omrežne frekvence vsak vzorec postavimo na pravo fazo in
// harmonike izračunamo z metodo najmanjših kvadratov neposredno iz vzorcev.

export type Sample = { t: number; x: number; y: number; z: number };
export type AxisChoice = 'auto' | 'x' | 'y' | 'z';

export interface Harmonic {
  n: number;
  amp: number; // µT (amplituda, ne RMS)
  pct: number; // % osnovnega harmonika
  phaseDeg: number; // faza glede na osnovni harmonik
  significant: boolean; // nad pragom šuma
}

/**
 * Izmenično polje v prostoru (µT, osi telefona: x desno, y proti vrhu, z iz zaslona).
 * Statično polje ni vključeno: v surovih podatkih je tudi neznan odmik magnetov v telefonu.
 */
export interface SpaceField {
  /** pot konice vektorja v eni periodi (ista faza in harmoniki kot `waveform`) */
  loop: [number, number, number][];
  /** izmerjeni vzorci brez srednje vrednosti in lezenja */
  points: [number, number, number][];
  /** največja dolžina vektorja */
  peak: number;
  /** smer daljše osi elipse osnovnega harmonika (enotski vektor) */
  axis: [number, number, number];
  /** krajša / daljša os elipse osnovnega harmonika: 0 = polje niha po premici, 1 = kroži */
  ratio: number;
}

export interface Analysis {
  ok: true;
  nSamples: number;
  duration: number; // s
  sampleRate: number; // Hz (povprečna hitrost senzorja)
  frequency: number; // Hz (povprečna omrežna frekvenca)
  nominal: number; // Hz (izbrana ali samodejno zaznana nazivna frekvenca)
  autoDetected: boolean;
  axis: AxisChoice;
  direction: [number, number, number];
  staticField: number; // µT
  /** izmenično polje vseh treh osi skupaj (RMS, popravljeno za šum), µT */
  resultant: number;
  /** delež referenčne vrednosti ICNIRP 2010 (1 = 100 %), seštevek po harmonikih */
  exposure: { public: number; occupational: number };
  /** razpršenost intervalov med vzorci (std/mediana); > 0,15 = neenakomerno vzorčenje */
  jitter: number;
  /** pri iskanju v pasu (frekvenčnik): zgornja meja iskanja, Hz */
  bandMax?: number;
  /**
   * Pri enakomernem vzorčenju je enako verjetna zrcalna frekvenca fs − f
   * (oblika je le časovno obrnjena, THD in harmoniki so enaki).
   */
  altFrequency?: number;
  maxHarmonic: number;
  harmonics: Harmonic[]; // n = 1..maxHarmonic
  rms: number; // µT
  peak: number; // µT
  peakToPeak: number; // µT
  crest: number;
  formFactor: number;
  thdF: number; // % (glede na osnovni)
  thdR: number; // % (glede na skupni RMS)
  thdOdd: number; // %
  thdEven: number; // %
  kFactor: number;
  waveform: number[]; // ena perioda, osnovni harmonik = sinus z začetkom v 0
  points: { phase: number; value: number }[]; // izmerjeni vzorci, faza 0..1
  /**
   * Za tekoči izris novih vzorcev: faza ob zadnjem vzorcu (v periodah, ista ničla kot `points`),
   * frekvenca, smer merjenja ter ničelna raven (statično polje) in njen naklon.
   */
  phaseRef: { tEnd: number; cycles: number; freq: number; dir: [number, number, number]; base: number; baseSlope: number };
  /** izmenični del (µT, v smeri `direction`) za vsak vzorec; le na zahtevo (wantFit) */
  acFit?: { t: number[]; v: number[] };
  /** gibanje telefona med meritvijo (če je bilo posneto) */
  motion?: MotionInfo;
  /** polje v prostoru za 3D prikaz */
  space?: SpaceField;
  quality: {
    coverage: number; // 0..1 pokritost faze
    r2: number;
    noise: number; // µT RMS ostanka
    snrDb: number;
    driftCycles: number; // nelinearni zamik faze zaradi spreminjanja frekvence
    tracked: boolean;
    mirrorWarning: boolean;
    warnings: Msg[];
    /**
     * Glajenje senzorja (dušen način): korelacija zaporednih razlik šuma, bel šum −0,5, zglajen ≈ 0.
     * r1 = celotna meritev, recent = zadnjih ~300 vzorcev (~3 s), frac = delež meritve v dušenem načinu,
     * hurts = glajenje oslabi osnovni harmonik (njegova zrcalna frekvenca je nad fs/4; pri ~100 Hz
     * vzorčenju da, pri ~50 Hz ne, ker se 50 Hz preslika blizu 0 Hz). Manjka pri starejših rezultatih.
     */
    smoothing?: { r1: number; recent: number; frac: number; hurts: boolean };
  };
}

/** Sporočilo (napaka ali opozorilo) kot ključ za prevod in parametri. */
export type MsgKey =
  | 'err.fewSamples' | 'err.tooShort' | 'err.fitFailed' | 'err.noCurrent'
  | 'w.coverage' | 'w.harmonics' | 'w.clip' | 'w.autoAmbiguous' | 'w.mirror' | 'w.weak' | 'w.badFit' | 'w.trackingWeak' | 'w.noTracking'
  | 'w.rotation' | 'w.rotationComp' | 'w.moved' | 'w.attenuated';
export interface Msg { key: MsgKey; p?: Record<string, number> }

export type AnalysisOutput = Analysis | { ok: false; error: Msg };

/** povzetek gibanja telefona med meritvijo */
export interface MotionInfo {
  /** največji zasuk glede na povprečno lego, ° */
  maxDeg: number;
  /** motnja zaradi vrtenja (Zemljino in drugo statično polje), µT RMS */
  rotField: number;
  /** pospešek premikanja (brez teže), m/s² RMS */
  accRms: number;
  /** ali je bila motnja zaradi vrtenja odšteta */
  compensated: boolean;
}

const TWO_PI = 2 * Math.PI;
const frac = (v: number) => v - Math.floor(v);

/**
 * Glajenje senzorja: iPhone med predvajanjem zvoka (in ~5 s po njem) povpreči zaporedne vzorce
 * magnetometra. Izhod je tišji, a frekvence blizu fs/2 – pri ~100 Hz vzorčenju ravno 50 Hz – so
 * močno oslabljene, zato so izmerjene vrednosti prenizke. Prepoznamo ga po barvi šuma: zaporedne
 * razlike belega šuma so korelirane −0,5, zglajenega ≈ 0. Nad SMOOTH_ON je senzor dušen, pod
 * SMOOTH_OFF spet normalen (histereza); SMOOTH_MID loči bloke pri oceni deleža.
 */
export const SMOOTH_ON = -0.27;
export const SMOOTH_OFF = -0.36;
export const SMOOTH_MID = -0.3;
/** blok za oceno: toliko zaporednih vzorcev (pri ~100 Hz ~1,5 s); najmanj toliko razlik v bloku */
const SMOOTH_BLOCK = 150;
const SMOOTH_MIN = 80;

/** Lastni vektor 3×3 simetrične matrike [xx, yy, zz, xy, xz, yz] z najmanjšo lastno vrednostjo. */
function minEigVec3(C: number[]): [number, number, number] {
  // potenčna metoda na tr·I − C: njen največji lastni vektor je najmanjši vektor C
  const tr = C[0] + C[1] + C[2];
  const B = [tr - C[0], tr - C[1], tr - C[2], -C[3], -C[4], -C[5]];
  const dmin = Math.min(C[0], C[1], C[2]);
  let v: number[] = [C[0], C[1], C[2]].map((d) => (d === dmin ? 1 : 0.3));
  for (let it = 0; it < 200; it++) {
    const nv = [
      B[0] * v[0] + B[3] * v[1] + B[4] * v[2],
      B[3] * v[0] + B[1] * v[1] + B[5] * v[2],
      B[4] * v[0] + B[5] * v[1] + B[2] * v[2],
    ];
    const len = Math.hypot(nv[0], nv[1], nv[2]);
    if (!(len > 0)) break;
    v = nv.map((q) => q / len);
  }
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function median(a: number[]): number {
  const s = [...a].sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Rešitev simetričnega pozitivno definitnega sistema (Cholesky). M je zgornji trikotnik ali poln, dimenzija D. */
export function solveSPD(M: Float64Array, rhs: Float64Array, D: number): Float64Array | null {
  const L = new Float64Array(D * D);
  let trace = 0;
  for (let i = 0; i < D; i++) trace += M[i * D + i];
  const ridge = (1e-12 * trace) / D;
  for (let i = 0; i < D; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = M[j * D + i] + (i === j ? ridge : 0); // zgornji trikotnik: (j,i), j<=i
      for (let k = 0; k < j; k++) sum -= L[i * D + k] * L[j * D + k];
      if (i === j) {
        if (sum <= 0) return null;
        L[i * D + i] = Math.sqrt(sum);
      } else {
        L[i * D + j] = sum / L[j * D + j];
      }
    }
  }
  const y = new Float64Array(D);
  for (let i = 0; i < D; i++) {
    let sum = rhs[i];
    for (let k = 0; k < i; k++) sum -= L[i * D + k] * y[k];
    y[i] = sum / L[i * D + i];
  }
  const x = new Float64Array(D);
  for (let i = D - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < D; k++) sum -= L[k * D + i] * x[k];
    x[i] = sum / L[i * D + i];
  }
  return x;
}

/** Odstrani linearni trend (počasno lezenje senzorja, premiki). */
function detrend(t: Float64Array, v: Float64Array): Float64Array {
  const n = t.length;
  let tm = 0, vm = 0;
  for (let i = 0; i < n; i++) { tm += t[i]; vm += v[i]; }
  tm /= n; vm /= n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { const dt = t[i] - tm; num += dt * (v[i] - vm); den += dt * dt; }
  const k = den > 0 ? num / den : 0;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = v[i] - vm - k * (t[i] - tm);
  return out;
}

function power(t: Float64Array, s: Float64Array, f: number): number {
  let re = 0, im = 0;
  const w = TWO_PI * f;
  for (let i = 0; i < t.length; i++) { const a = w * t[i]; re += s[i] * Math.cos(a); im += s[i] * Math.sin(a); }
  return re * re + im * im;
}

function phaseCoverage(cycles: Float64Array, from: number, to: number, bins: number): number {
  const hit = new Uint8Array(bins);
  let filled = 0;
  for (let i = from; i < to; i++) {
    const b = Math.min(bins - 1, Math.floor(frac(cycles[i]) * bins));
    if (!hit[b]) { hit[b] = 1; filled++; }
  }
  return filled / bins;
}

/** Uteženo prileganje polinoma; vrne koeficiente v spremenljivki u. */
function polyFit(u: number[], v: number[], w: number[], deg: number): number[] {
  const D = deg + 1;
  const M = new Float64Array(D * D);
  const r = new Float64Array(D);
  for (let i = 0; i < u.length; i++) {
    const p: number[] = [1];
    for (let k = 1; k < D; k++) p.push(p[k - 1] * u[i]);
    for (let a = 0; a < D; a++) {
      r[a] += w[i] * p[a] * v[i];
      for (let b = a; b < D; b++) M[a * D + b] += w[i] * p[a] * p[b];
    }
  }
  const c = solveSPD(M, r, D);
  return c ? Array.from(c) : [v.reduce((x, y) => x + y, 0) / v.length];
}
const polyEval = (c: number[], u: number) => c.reduceRight((acc, k) => acc * u + k, 0);

/** Smer največje variance (glavna komponenta) signalov brez srednje vrednosti. */
export function pcaDirection(dx: ArrayLike<number>, dy: ArrayLike<number>, dz: ArrayLike<number>): [number, number, number] {
  const N = dx.length;
  const C = [0, 0, 0, 0, 0, 0]; // xx yy zz xy xz yz
  for (let i = 0; i < N; i++) {
    C[0] += dx[i] * dx[i]; C[1] += dy[i] * dy[i]; C[2] += dz[i] * dz[i];
    C[3] += dx[i] * dy[i]; C[4] += dx[i] * dz[i]; C[5] += dy[i] * dz[i];
  }
  let v: number[] = [C[0], C[1], C[2]].map((d, i, arr) => (d === Math.max(...arr) ? 1 : 0.1));
  for (let it = 0; it < 100; it++) {
    const nv = [
      C[0] * v[0] + C[3] * v[1] + C[4] * v[2],
      C[3] * v[0] + C[1] * v[1] + C[5] * v[2],
      C[4] * v[0] + C[5] * v[1] + C[2] * v[2],
    ];
    const len = Math.hypot(nv[0], nv[1], nv[2]) || 1;
    v = nv.map((q) => q / len);
  }
  const big = v.reduce((bi, q, i) => (Math.abs(q) > Math.abs(v[bi]) ? i : bi), 0);
  if (v[big] < 0) v = v.map((q) => -q);
  return [v[0], v[1], v[2]];
}

/** Smer najmočnejšega izmeničnega polja za prikaz v živo. */
export function dominantDirection(samples: Sample[]): [number, number, number] {
  const N = samples.length;
  let mx = 0, my = 0, mz = 0;
  for (const p of samples) { mx += p.x; my += p.y; mz += p.z; }
  mx /= N || 1; my /= N || 1; mz /= N || 1;
  return pcaDirection(samples.map((p) => p.x - mx), samples.map((p) => p.y - my), samples.map((p) => p.z - mz));
}

/** Kandidati za samodejno zaznavo (po prednosti). */
export const AUTO_FREQS = [50, 60, 16.7, 400];
/** Pas iskanja za izhod frekvenčnika. */
export type FreqRange = { lo: number; hi: number };
export const VFD_RANGE: FreqRange = { lo: 3, hi: 120 };

/** Referenčne vrednosti ICNIRP 2010 za gostoto magnetnega pretoka (RMS, µT). */
export function icnirpRef(f: number, occupational: boolean): number {
  if (occupational) {
    if (f < 8) return 2e5 / (f * f);
    if (f < 25) return 2.5e4 / f;
    if (f < 300) return 1000;
    if (f < 3000) return 3e5 / f;
    return 100;
  }
  if (f < 8) return 4e4 / (f * f);
  if (f < 25) return 5e3 / f;
  if (f < 400) return 200;
  if (f < 3000) return 8e4 / f;
  return 27;
}

/**
 * nominalIn: nazivna frekvenca ali seznam kandidatov za samodejno zaznavo.
 * Pri podvzorčenju je vidna le zrcalna frekvenca (f mod fs), zato samodejno
 * izbiramo med znanimi frekvencami, katerih zrcalne slike se razlikujejo.
 */
/**
 * Pri iskanju v pasu (frekvenčnik) preverimo še zrcalne frekvence m·fs ± f in
 * izberemo tisto z najboljšim ujemanjem. Neenakomerni časi vzorcev jih ločijo;
 * če so ujemanja skoraj enaka, ostane druga frekvenca kot altFrequency.
 */
/** wantFit: vrni tudi izračunani izmenični del za vsak vzorec (za kompenzacijo vrtenja) */
export function analyze(raw: Sample[], axis: AxisChoice = 'auto', nominalIn: number | number[] | FreqRange = 50, wantFit = false): AnalysisOutput {
  const first = analyzeCore(raw, axis, nominalIn, wantFit);
  if (!first.ok || typeof nominalIn !== 'object' || Array.isArray(nominalIn)) return first;
  const fsMean = (first.nSamples - 1) / first.duration;
  const cands: number[] = [];
  for (const m of [1, 2]) for (const sg of [-1, 1]) {
    const c = m * fsMean + sg * first.frequency;
    if (c >= nominalIn.lo && c <= nominalIn.hi && Math.abs(c - first.frequency) > 0.05) cands.push(c);
  }
  let best = first;
  const results: Analysis[] = [first];
  for (const c of cands) {
    const r = analyzeCore(raw, axis, c, wantFit);
    if (r.ok) { results.push(r); if (r.quality.r2 > best.quality.r2) best = r; }
  }
  const rival = results.find((r) => r !== best && best.quality.r2 - r.quality.r2 < 0.003);
  return { ...best, autoDetected: true, bandMax: first.bandMax, altFrequency: rival?.frequency };
}

function analyzeCore(raw: Sample[], axis: AxisChoice, nominalIn: number | number[] | FreqRange, wantFit = false): AnalysisOutput {
  // 1) Urejanje in čiščenje časov
  const data = [...raw].sort((a, b) => a.t - b.t).filter((s, i, arr) => i === 0 || s.t > arr[i - 1].t);
  const N = data.length;
  if (N < 200) return { ok: false, error: { key: 'err.fewSamples' } };
  const t0 = data[0].t;
  const t = new Float64Array(N);
  const X = new Float64Array(N), Y = new Float64Array(N), Z = new Float64Array(N);
  for (let i = 0; i < N; i++) { t[i] = data[i].t - t0; X[i] = data[i].x; Y[i] = data[i].y; Z[i] = data[i].z; }
  const T = t[N - 1];
  if (T < 3) return { ok: false, error: { key: 'err.tooShort' } };
  const dts: number[] = [];
  for (let i = 1; i < N; i++) dts.push(t[i] - t[i - 1]);
  const sampleRate = 1 / median(dts);
  const dtMed = median(dts);
  let dtVar = 0;
  for (const d of dts) dtVar += (d - dtMed) * (d - dtMed);
  const jitter = Math.sqrt(dtVar / dts.length) / dtMed;

  // nasičenje: ploski vrhovi pri velikem nihanju (veliko enakih skrajnih vrednosti)
  let clipped = false;
  for (const A of [X, Y, Z]) {
    let mn = Infinity, mxv = -Infinity;
    for (let i = 0; i < N; i++) { if (A[i] < mn) mn = A[i]; if (A[i] > mxv) mxv = A[i]; }
    if (mxv - mn < 200) continue;
    let cMax = 0, cMin = 0;
    for (let i = 0; i < N; i++) { if (A[i] === mxv) cMax++; if (A[i] === mn) cMin++; }
    if (Math.max(cMax, cMin) >= Math.max(4, 0.01 * N)) clipped = true;
  }

  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < N; i++) { mx += X[i]; my += Y[i]; mz += Z[i]; }
  const staticField = Math.hypot(mx / N, my / N, mz / N);

  // 2) Izbira smeri: glavna komponenta (največja varianca) ali izbrana os
  const dx = detrend(t, X), dy = detrend(t, Y), dz = detrend(t, Z);
  let dir: [number, number, number];
  if (axis === 'x') dir = [1, 0, 0];
  else if (axis === 'y') dir = [0, 1, 0];
  else if (axis === 'z') dir = [0, 0, 1];
  else dir = pcaDirection(dx, dy, dz);
  const s = new Float64Array(N);
  for (let i = 0; i < N; i++) s[i] = dir[0] * dx[i] + dir[1] * dy[i] + dir[2] * dz[i];

  // 3a) Samodejna izbira nazivne frekvence med kandidati
  let nominal: number;
  let autoAmbiguous = false;
  let bandMax: number | undefined;
  if (!Array.isArray(nominalIn) && typeof nominalIn === 'object') {
    // pri enakomernem vzorčenju sta f in fs − f nerazločljivi: iščemo le do fs/2,
    // pri neenakomernem (naključnem) vzorčenju pa v celem pasu
    bandMax = jitter > 0.15 ? nominalIn.hi : Math.min(nominalIn.hi, 0.5 * sampleRate);
    let bp = -1, bf = nominalIn.lo;
    for (let fq = nominalIn.lo; fq <= bandMax; fq += 0.25 / T) {
      const q = power(t, s, fq);
      if (q > bp) { bp = q; bf = fq; }
    }
    nominal = bf;
  } else if (Array.isArray(nominalIn)) {
    // za vsakega kandidata: največja moč v pasu in število preverjenih točk
    const all: number[] = [];
    const bands = nominalIn.map((c) => {
      const sp = Math.max(0.25, c * 0.005);
      let bp = 0, M = 0;
      for (let fq = c - sp; fq <= c + sp; fq += 0.25 / T) {
        const q = power(t, s, fq);
        all.push(q);
        if (q > bp) bp = q;
        M++;
      }
      return { bp, M };
    });
    // ocena: vrh glede na raven šuma; širši pas ima pri šumu več naključnih vrhov (≈ ln M)
    const floor = median(all) || 1e-12;
    const score = bands.map((b) => b.bp / (floor * Math.log(b.M + 1)));
    let bi = 0;
    for (let i = 1; i < score.length; i++) if (score[i] > score[bi]) bi = i;
    // brez jasnega signala ostane prva (privzeta) frekvenca
    if (score[bi] < 8) bi = 0;
    nominal = nominalIn[bi];
    autoAmbiguous = score[bi] >= 8 && score.some((q, i) => i !== bi && q > 0.7 * score[bi]);
  } else nominal = nominalIn;

  // 3) Iskanje omrežne frekvence (periodogram + zlati rez)
  // pri poljubni frekvenci (npr. 16,7 ali 400 Hz) iščemo v širšem pasu ±0,5 %
  const span = Math.max(0.25, nominal * 0.005);
  const step = span > 0.25 ? 0.1 / T : Math.min(0.002, 0.1 / T);
  let bestF = nominal, bestP = -1;
  for (let f = nominal - span; f <= nominal + span; f += step) {
    const p = power(t, s, f);
    if (p > bestP) { bestP = p; bestF = f; }
  }
  let lo = bestF - step, hi = bestF + step;
  const gr = (Math.sqrt(5) - 1) / 2;
  let c1 = hi - gr * (hi - lo), c2 = lo + gr * (hi - lo);
  let p1 = power(t, s, c1), p2 = power(t, s, c2);
  for (let it = 0; it < 40; it++) {
    if (p1 > p2) { hi = c2; c2 = c1; p2 = p1; c1 = hi - gr * (hi - lo); p1 = power(t, s, c1); }
    else { lo = c1; c1 = c2; p1 = p2; c2 = lo + gr * (hi - lo); p2 = power(t, s, c2); }
  }
  const f = (lo + hi) / 2;
  const pf = power(t, s, f);

  // Zrcalna frekvenca: pri skoraj enakomernem vzorčenju sta f in m·fs − f nerazločljivi
  let mirrorWarning = false;
  const mMax = Math.max(8, Math.ceil((2 * (nominal + span)) / sampleRate) + 1);
  for (let m = 1; m <= mMax; m++) {
    const mir = m * sampleRate - f;
    if (Math.abs(mir - nominal) <= span && Math.abs(mir - f) > 1 / T && power(t, s, mir) > 0.5 * pf) mirrorWarning = true;
  }

  // 4) Število harmonikov glede na pokritost faze
  const cyc = new Float64Array(N);
  for (let i = 0; i < N; i++) cyc[i] = f * t[i];
  let H = 1;
  for (const h of [40, 30, 25, 20, 15, 13, 11, 9, 7, 5, 3, 1]) {
    if (N < 4 * (2 * h + 2)) continue;
    if (h === 1 || phaseCoverage(cyc, 0, N, 3 * h) >= 0.97) { H = h; break; }
  }
  const coverage = phaseCoverage(cyc, 0, N, 120);

  // 5) Harmoniki z najmanjšimi kvadrati: s = c0 + c1·τ + Σ a_k cos(kθ) + b_k sin(kθ)
  const D = 2 * H + 2;
  const bv = new Float64Array(D);
  const fillBasis = (th: number, i: number, h: number) => {
    bv[0] = 1;
    bv[1] = t[i] / T - 0.5;
    const c = Math.cos(th), sn = Math.sin(th);
    let ck = c, sk = sn;
    for (let k = 1; k <= h; k++) {
      bv[2 * k] = ck; bv[2 * k + 1] = sk;
      const nc = ck * c - sk * sn;
      sk = sk * c + ck * sn; ck = nc;
    }
  };
  const fitAll = (th: Float64Array, h: number) => {
    const D = 2 * h + 2;
    const M = new Float64Array(D * D);
    const rhs = new Float64Array(D);
    for (let i = 0; i < N; i++) {
      fillBasis(th[i], i, h);
      for (let a = 0; a < D; a++) {
        const va = bv[a];
        rhs[a] += va * s[i];
        for (let b = a; b < D; b++) M[a * D + b] += va * bv[b];
      }
    }
    const sol = solveSPD(M, rhs, D);
    if (!sol) return null;
    let ssRes = 0;
    for (let i = 0; i < N; i++) {
      fillBasis(th[i], i, h);
      let v = 0;
      for (let a = 0; a < D; a++) v += sol[a] * bv[a];
      ssRes += (s[i] - v) * (s[i] - v);
    }
    return { sol, ssRes, M };
  };
  const theta = new Float64Array(N);
  for (let i = 0; i < N; i++) theta[i] = TWO_PI * cyc[i];
  const hT = Math.min(H, 9); // za sledenje: poenostavljena (robustna) oblika
  let best = fitAll(theta, hT);
  if (!best) return { ok: false, error: { key: 'err.fitFailed' } };

  // 6) Sledenje fazi: omrežna frekvenca se med meritvijo počasi spreminja.
  //    Vsak odsek poravnamo s celotno obliko toka (ne samo z osnovnim harmonikom),
  //    popravek obdržimo le, če se ujemanje izboljša.
  const corr = new Float64Array(N);
  let tracked = false;
  let segsCovered = true;
  if (T >= 8 && H >= 1) {
    let segs: [number, number][] = [];
    for (const segDur of [1, 1.5, 2, 3, 4, 6]) {
      if (segDur > T / 4) break;
      const cand: [number, number][] = [];
      let start = 0, segEnd = segDur;
      for (let i = 1; i <= N; i++) {
        if (i === N || t[i] >= segEnd) {
          if (i - start >= 20) cand.push([start, i]);
          start = i;
          if (i < N) while (t[i] >= segEnd) segEnd += segDur;
        }
      }
      segs = cand;
      const full = cand.filter(([a, b]) => phaseCoverage(cyc, a, b, 8) === 1).length;
      segsCovered = full >= 0.8 * cand.length;
      if (segsCovered) break;
    }
    for (let iter = 0; iter < 8 && segs.length >= 4; iter++) {
      const sol = best.sol;
      const u: number[] = [], dl: number[] = [], wt: number[] = [];
      for (const [a, b] of segs) {
        let m00 = 0, m01 = 0, m02 = 0, m11 = 0, m12 = 0, m22 = 0, r0 = 0, r1 = 0, r2_ = 0;
        for (let i = a; i < b; i++) {
          const c = Math.cos(theta[i]), sn = Math.sin(theta[i]);
          let ck = c, sk = sn, W = 0, Wp = 0;
          for (let k = 1; k <= hT; k++) {
            const ak = sol[2 * k], bk = sol[2 * k + 1];
            W += ak * ck + bk * sk;
            Wp += k * (bk * ck - ak * sk);
            const nc = ck * c - sk * sn;
            sk = sk * c + ck * sn; ck = nc;
          }
          m00 += 1; m01 += W; m02 += Wp; m11 += W * W; m12 += W * Wp; m22 += Wp * Wp;
          r0 += s[i]; r1 += W * s[i]; r2_ += Wp * s[i];
        }
        const M3 = new Float64Array([m00, m01, m02, 0, m11, m12, 0, 0, m22]);
        const x = solveSPD(M3, new Float64Array([r0, r1, r2_]), 3);
        if (!x) continue;
        const g = x[1];
        if (!(g > 0.5 && g < 2)) continue;
        const det = m00 * (m11 * m22 - m12 * m12) - m01 * (m01 * m22 - m12 * m02) + m02 * (m01 * m12 - m11 * m02);
        const inv22 = (m00 * m11 - m01 * m01) / det;
        if (!(inv22 > 0) || !(det > 0)) continue;
        const delta = x[2] / g;
        if (Math.abs(delta) > 1) continue;
        u.push((t[a] + t[b - 1]) / T - 1);
        dl.push(delta);
        wt.push((g * g) / inv22);
      }
      if (dl.length < 4) break;
      const nt = new Float64Array(N);
      if (dl.length < 10) {
        const poly = polyFit(u, dl, wt, dl.length >= 8 ? 3 : 2);
        for (let i = 0; i < N; i++) nt[i] = theta[i] + polyEval(poly, (2 * t[i]) / T - 1);
      } else {
        // dolge meritve: utežno glajenje (3 sosedi) + odsekoma linearna interpolacija
        const sm = dl.map((_, j) => {
          let sw = 0, sv = 0;
          for (let q = Math.max(0, j - 1); q <= Math.min(dl.length - 1, j + 1); q++) {
            const w = wt[q] * (q === j ? 2 : 1);
            sw += w; sv += w * dl[q];
          }
          return sv / sw;
        });
        let j = 0;
        for (let i = 0; i < N; i++) {
          const uu = (2 * t[i]) / T - 1;
          while (j < u.length - 2 && uu > u[j + 1]) j++;
          let d: number;
          if (uu <= u[0]) d = sm[0];
          else if (uu >= u[u.length - 1]) d = sm[sm.length - 1];
          else d = sm[j] + ((sm[j + 1] - sm[j]) * (uu - u[j])) / (u[j + 1] - u[j]);
          nt[i] = theta[i] + d;
        }
      }
      const cand = fitAll(nt, hT);
      if (!cand || cand.ssRes >= best.ssRes * 0.999) break;
      for (let i = 0; i < N; i++) corr[i] += nt[i] - theta[i];
      theta.set(nt);
      best = cand;
      tracked = true;
    }
  }
  // povprečna frekvenca in nelinearni del faze
  let tm = 0, cm = 0;
  for (let i = 0; i < N; i++) { tm += t[i]; cm += corr[i]; }
  tm /= N; cm /= N;
  let num = 0, den = 0;
  for (let i = 0; i < N; i++) { num += (t[i] - tm) * (corr[i] - cm); den += (t[i] - tm) ** 2; }
  const slope = den > 0 ? num / den : 0;
  const frequency = f + slope / TWO_PI;
  let driftCycles = 0;
  for (let i = 0; i < N; i++) driftCycles = Math.max(driftCycles, Math.abs(corr[i] - cm - slope * (t[i] - tm)) / TWO_PI);

  const final = fitAll(theta, H);
  if (!final) return { ok: false, error: { key: 'err.fitFailed' } };
  const sol = final.sol;
  const ssRes = final.ssRes;
  let ssTot = 0, sm = 0;
  for (let i = 0; i < N; i++) sm += s[i];
  sm /= N;
  for (let i = 0; i < N; i++) ssTot += (s[i] - sm) * (s[i] - sm);
  const noise = Math.sqrt(ssRes / Math.max(1, N - D));
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;

  // 6b) Glajenje senzorja (glej SMOOTH_ON). Šum gledamo v smeri z najmanj izmeničnega polja in po
  //     odštetem harmonskem modelu (vse tri osi z isto fazo), da ocene ne pokvari močan tok.
  let smoothing: { r1: number; recent: number; frac: number; hurts: boolean } | undefined;
  {
    const h = Math.min(H, 9);
    const Dm = 2 * h + 2;
    const M = new Float64Array(Dm * Dm);
    const bx = new Float64Array(Dm), by = new Float64Array(Dm), bz = new Float64Array(Dm);
    for (let i = 0; i < N; i++) {
      fillBasis(theta[i], i, h);
      for (let a = 0; a < Dm; a++) {
        const va = bv[a];
        bx[a] += va * dx[i]; by[a] += va * dy[i]; bz[a] += va * dz[i];
        for (let b = a; b < Dm; b++) M[a * Dm + b] += va * bv[b];
      }
    }
    const cx = solveSPD(M, bx, Dm), cy = solveSPD(M, by, Dm), cz = solveSPD(M, bz, Dm);
    if (cx && cy && cz) {
      const Cm = [0, 0, 0, 0, 0, 0];
      for (let a = 2; a < Dm; a++) {
        Cm[0] += cx[a] * cx[a]; Cm[1] += cy[a] * cy[a]; Cm[2] += cz[a] * cz[a];
        Cm[3] += cx[a] * cy[a]; Cm[4] += cx[a] * cz[a]; Cm[5] += cy[a] * cz[a];
      }
      const nv = minEigVec3(Cm);
      const cn = new Float64Array(Dm);
      for (let a = 0; a < Dm; a++) cn[a] = nv[0] * cx[a] + nv[1] * cy[a] + nv[2] * cz[a];
      const res = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        fillBasis(theta[i], i, h);
        let v = 0;
        for (let a = 0; a < Dm; a++) v += cn[a] * bv[a];
        res[i] = nv[0] * dx[i] + nv[1] * dy[i] + nv[2] * dz[i] - v;
      }
      // bloki od konca nazaj: prvi blok je zadnjih SMOOTH_BLOCK vzorcev
      const blockR1: number[] = [], blockW: number[] = [], blockNum: number[] = [], blockDen: number[] = [];
      let totNum = 0, totDen = 0;
      let end = N;
      while (end > 2) {
        const start = Math.max(0, end - SMOOTH_BLOCK);
        // razlike znotraj bloka; čez vrzel (izpuščeni vzorci, preklop načina) ne
        const dv: number[] = [];
        for (let i = start + 1; i < end; i++) dv.push(t[i] - t[i - 1] > 1.5 * dtMed ? NaN : res[i] - res[i - 1]);
        const valid = dv.filter((v) => Number.isFinite(v));
        if (valid.length >= SMOOTH_MIN) {
          // povprečje odstrani počasno lezenje, omejitev posamezne konice (premik, rob)
          let mean = 0;
          for (const v of valid) mean += v;
          mean /= valid.length;
          const lim = 4 * median(valid.map((v) => Math.abs(v - mean))) || Infinity;
          let num = 0, den = 0, prev = NaN;
          for (const v of dv) {
            if (!Number.isFinite(v)) { prev = NaN; continue; }
            const c = Math.max(-lim, Math.min(lim, v - mean));
            den += c * c;
            if (Number.isFinite(prev)) num += c * prev;
            prev = c;
          }
          if (den > 0) { blockR1.push(num / den); blockW.push(valid.length); blockNum.push(num); blockDen.push(den); totNum += num; totDen += den; }
        }
        end = start;
      }
      if (blockR1.length && totDen > 0) {
        let wAll = 0, wOn = 0;
        blockR1.forEach((r, j) => { wAll += blockW[j]; if (r > SMOOTH_MID) wOn += blockW[j]; });
        const alias = Math.abs(frequency - Math.round(frequency / sampleRate) * sampleRate);
        // trenutno stanje: zadnja dva bloka skupaj (manj naključnega preklapljanja)
        const k = Math.min(2, blockR1.length);
        let rn = 0, rd = 0;
        for (let j = 0; j < k; j++) { rn += blockNum[j]; rd += blockDen[j]; }
        smoothing = { r1: totNum / totDen, recent: rn / rd, frac: wOn / wAll, hurts: alias > 0.25 * sampleRate };
      }
    }
  }

  const amp: number[] = [], psiK: number[] = [];
  for (let k = 1; k <= H; k++) {
    const a = sol[2 * k], b = sol[2 * k + 1];
    amp.push(Math.hypot(a, b));
    psiK.push(Math.atan2(b, a));
  }
  const A1 = amp[0];
  if (!(A1 > 0)) return { ok: false, error: { key: 'err.noCurrent' } };
  const thr = 3.5 * noise * Math.sqrt(2 / N);
  const wrapDeg = (r: number) => { let d = (r * 180) / Math.PI; d = ((d + 180) % 360 + 360) % 360 - 180; return d; };
  const harmonics: Harmonic[] = amp.map((A, i) => {
    const n = i + 1;
    return { n, amp: A, pct: (100 * A) / A1, phaseDeg: n === 1 ? 0 : wrapDeg(n * psiK[0] - psiK[i] + ((1 - n) * Math.PI) / 2), significant: n === 1 || A > thr };
  });

  // 7) Rekonstruirana perioda (osnovni = sinus, ki začne v 0)
  const WN = 256;
  const waveform: number[] = [];
  for (let j = 0; j < WN; j++) {
    const al = (TWO_PI * j) / WN - Math.PI / 2;
    let v = 0;
    for (let k = 1; k <= H; k++) v += amp[k - 1] * Math.cos(k * al - (psiK[k - 1] - k * psiK[0]));
    waveform.push(v);
  }
  const step2 = Math.max(1, Math.floor(N / 900));
  const points: { phase: number; value: number }[] = [];
  for (let i = 0; i < N; i += step2) {
    const ph = frac((theta[i] - psiK[0] + Math.PI / 2) / TWO_PI);
    points.push({ phase: ph, value: s[i] - sol[0] - sol[1] * (t[i] / T - 0.5) });
  }

  // 7b) Polje v prostoru: isti model za vsako os posebej. Matrika je že izračunana, nove so le desne
  //     strani, zato je projekcija poti na izbrano smer natanko enaka krivulji `waveform`.
  let space: SpaceField | undefined;
  {
    const rx = new Float64Array(D), ry = new Float64Array(D), rz = new Float64Array(D);
    for (let i = 0; i < N; i++) {
      fillBasis(theta[i], i, H);
      for (let a = 0; a < D; a++) { rx[a] += bv[a] * dx[i]; ry[a] += bv[a] * dy[i]; rz[a] += bv[a] * dz[i]; }
    }
    const cx = solveSPD(final.M, rx, D), cy = solveSPD(final.M, ry, D), cz = solveSPD(final.M, rz, D);
    if (cx && cy && cz) {
      const loop: [number, number, number][] = [];
      let pk = 0;
      for (let j = 0; j < WN; j++) {
        const th = (TWO_PI * j) / WN - Math.PI / 2 + psiK[0];
        const v: [number, number, number] = [0, 0, 0];
        for (let k = 1; k <= H; k++) {
          const c = Math.cos(k * th), sn = Math.sin(k * th);
          v[0] += cx[2 * k] * c + cx[2 * k + 1] * sn;
          v[1] += cy[2 * k] * c + cy[2 * k + 1] * sn;
          v[2] += cz[2 * k] * c + cz[2 * k + 1] * sn;
        }
        pk = Math.max(pk, Math.hypot(v[0], v[1], v[2]));
        loop.push(v);
      }
      // elipsa osnovnega harmonika a·cos θ + b·sin θ
      const a = [cx[2], cy[2], cz[2]], b = [cx[3], cy[3], cz[3]];
      const aa = a[0] * a[0] + a[1] * a[1] + a[2] * a[2], bb = b[0] * b[0] + b[1] * b[1] + b[2] * b[2];
      const ab = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const root = Math.sqrt((aa - bb) * (aa - bb) + 4 * ab * ab);
      const major = (aa + bb + root) / 2, minor = Math.max(0, (aa + bb - root) / 2);
      const ph = 0.5 * Math.atan2(2 * ab, aa - bb);
      const m = a.map((q, i) => (q * Math.cos(ph) + b[i] * Math.sin(ph)) / Math.sqrt(major || 1));
      const st3 = Math.max(1, Math.ceil(N / 2500));
      const pts: [number, number, number][] = [];
      for (let i = 0; i < N; i += st3) {
        const u = t[i] / T - 0.5;
        pts.push([dx[i] - cx[0] - cx[1] * u, dy[i] - cy[0] - cy[1] * u, dz[i] - cz[0] - cz[1] * u]);
      }
      space = { loop, points: pts, peak: pk, axis: [m[0], m[1], m[2]], ratio: major > 0 ? Math.sqrt(minor / major) : 0 };
    }
  }

  // fazna referenca: ostanek (surova projekcija − harmonski del) je ≈ premica → ničelna raven
  let rt = 0, rv = 0, rtt = 0, rtv = 0;
  const acT: number[] = [], acV: number[] = [];
  for (let i = 0; i < N; i++) {
    fillBasis(theta[i], i, H);
    let hp = 0;
    for (let a = 2; a < D; a++) hp += sol[a] * bv[a];
    if (wantFit) { acT.push(data[i].t); acV.push(hp); }
    const pv = dir[0] * X[i] + dir[1] * Y[i] + dir[2] * Z[i] - hp;
    rt += t[i]; rv += pv; rtt += t[i] * t[i]; rtv += t[i] * pv;
  }
  const rDen = N * rtt - rt * rt;
  const baseSlope = rDen > 0 ? (N * rtv - rt * rv) / rDen : 0;
  const baseAt0 = (rv - baseSlope * rt) / N;
  // hitrost faze na koncu okna (zadnji ~2 s): tako se nadaljuje tudi model z zrcalno frekvenco
  let jEnd = N - 1;
  while (jEnd > 0 && t[N - 1] - t[jEnd - 1] <= Math.min(2, T / 4)) jEnd--;
  const freqEnd = t[N - 1] > t[jEnd] ? (theta[N - 1] - theta[jEnd]) / (TWO_PI * (t[N - 1] - t[jEnd])) : frequency;
  const phaseRef = {
    tEnd: data[N - 1].t,
    cycles: (theta[N - 1] - psiK[0] + Math.PI / 2) / TWO_PI,
    freq: Number.isFinite(freqEnd) ? freqEnd : frequency,
    dir,
    base: baseAt0 + baseSlope * T,
    baseSlope,
  };

  // 8) Parametri
  let sumSq = 0, sumOdd = 0, sumEven = 0, kNum = 0;
  amp.forEach((A, i) => {
    const n = i + 1;
    sumSq += A * A;
    kNum += n * n * A * A;
    if (n > 1) { if (n % 2) sumOdd += A * A; else sumEven += A * A; }
  });
  const rms = Math.sqrt(sumSq / 2);
  const hSum = sumOdd + sumEven;
  let peak = 0, wmax = -Infinity, wmin = Infinity, absMean = 0;
  for (const v of waveform) { peak = Math.max(peak, Math.abs(v)); wmax = Math.max(wmax, v); wmin = Math.min(wmin, v); absMean += Math.abs(v); }
  absMean /= WN;
  const snrDb = 20 * Math.log10(rms / Math.max(noise, 1e-9));
  let vt = 0;
  for (let i = 0; i < N; i++) vt += dx[i] * dx[i] + dy[i] * dy[i] + dz[i] * dz[i];
  vt /= N;
  const resultant = Math.sqrt(Math.max(rms * rms, vt - 3 * noise * noise));
  const kRes = rms > 0 ? resultant / rms : 1;
  let expPub = 0, expOcc = 0;
  for (const h of harmonics) {
    if (!h.significant) continue;
    const b = (h.amp / Math.SQRT2) * kRes;
    const fh = h.n * frequency;
    expPub += b / icnirpRef(fh, false);
    expOcc += b / icnirpRef(fh, true);
  }

  const warnings: Msg[] = [];
  if (H < 7) {
    const need = Math.ceil(Math.min(600, (1.3 * T) / Math.max(coverage, 0.05)) / 10) * 10;
    warnings.push({ key: 'w.coverage', p: { pct: Math.round(coverage * 100), need } });
  } else if (H < 40) warnings.push({ key: 'w.harmonics', p: { h: H } });
  if (autoAmbiguous) warnings.push({ key: 'w.autoAmbiguous', p: { f: nominal } });
  if (mirrorWarning) warnings.push({ key: 'w.mirror' });
  if (rms < 15) warnings.push({ key: 'w.weak' });
  if (r2 < 0.9) warnings.push({ key: 'w.badFit' });
  else if (H >= 7 && !segsCovered && T >= 8) warnings.push({ key: 'w.trackingWeak' });
  if (!tracked) warnings.push({ key: 'w.noTracking' });
  if (clipped) warnings.push({ key: 'w.clip' });
  if (smoothing && smoothing.hurts && smoothing.frac >= 0.1) warnings.push({ key: 'w.attenuated', p: { pct: Math.round(smoothing.frac * 100) } });

  return {
    ok: true,
    nSamples: N, duration: T, sampleRate, frequency, nominal, autoDetected: typeof nominalIn !== 'number', axis, direction: dir, staticField,
    resultant, exposure: { public: expPub, occupational: expOcc }, jitter, bandMax,
    maxHarmonic: H, harmonics,
    rms, peak, peakToPeak: wmax - wmin, crest: peak / rms, formFactor: rms / absMean,
    thdF: (100 * Math.sqrt(hSum)) / A1,
    thdR: (100 * Math.sqrt(hSum)) / Math.sqrt(sumSq),
    thdOdd: (100 * Math.sqrt(sumOdd)) / A1,
    thdEven: (100 * Math.sqrt(sumEven)) / A1,
    kFactor: kNum / sumSq,
    waveform, points, phaseRef, space,
    ...(wantFit ? { acFit: { t: acT, v: acV } } : {}),
    quality: { coverage, r2, noise, snrDb, driftCycles, tracked, mirrorWarning, warnings, ...(smoothing ? { smoothing } : {}) },
  };
}

/**
 * Izmenično polje ozadja (µT RMS, vse osi): po osi odstrani povprečje in
 * linearni trend (premik telefona, drift), nato √(vsota varianc).
 * Zajame lastni šum telefona in polje okolice brez merjenega vodnika.
 */
export function backgroundLevel(raw: Sample[]): number {
  const n = raw.length;
  if (n < 20) return NaN;
  const t0 = raw[0].t;
  let tm = 0;
  for (const d of raw) tm += d.t - t0;
  tm /= n;
  let sum = 0;
  for (const k of ['x', 'y', 'z'] as const) {
    let vm = 0;
    for (const d of raw) vm += d[k];
    vm /= n;
    let num = 0, den = 0;
    for (const d of raw) { const u = d.t - t0 - tm; num += u * (d[k] - vm); den += u * u; }
    const b = den > 0 ? num / den : 0;
    let v = 0;
    for (const d of raw) { const e = d[k] - vm - b * (d.t - t0 - tm); v += e * e; }
    sum += v / n;
  }
  return Math.sqrt(sum);
}
