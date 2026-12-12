// Gibanje telefona med meritvijo (giroskop + pospeškometer iz DeviceMotion).
//
// Ko se telefon zasuka, se Zemljino (in drugo statično) polje v oseh telefona spremeni:
// že 1° pri ~50 µT da ~0,9 µT, kar je pogosto toliko kot merjeni signal. Pri vzorčenju
// ~100 Hz se 50 Hz preslika blizu 0 Hz, kjer je tudi gibanje roke, zato ga izračun ne loči.
//
// Kompenzacija: iz hitrosti vrtenja (giroskop) izračunamo lego telefona R_i za vsak vzorec.
// Statično polje E je v prostoru nepremično, v telefonu pa je R_iᵀ·E. Z najmanjšimi kvadrati
// poiščemo E (skupaj z lastnim odmikom senzorja in počasnim lezenjem) in odštejemo spremembo
// (R_iᵀ − R̄ᵀ)·E. Izmenični del toka iz prejšnjega izračuna pred tem odštejemo, da ne zmoti ocene.
//
// Premika (bližje/dlje od vodnika) ni mogoče izravnati: položaj iz pospeškov se hitro izgubi
// (dvojno seštevanje), polje pa je odvisno od neznane razdalje. Premik samo zaznamo.

import { analyze, solveSPD, type Analysis, type AnalysisOutput, type AxisChoice, type FreqRange, type Msg, type MotionInfo, type Sample } from './analysis';

/** čas (s, ista ura kot magnetometer), hitrost vrtenja v oseh telefona (rad/s), velikost pospeška brez teže (m/s²) */
export type MotionSample = { t: number; wx: number; wy: number; wz: number; a: number };

/** zasuk nad tem pragom (µT RMS in delež RMS signala) sproži opozorilo */
const ROT_WARN_UT = 0.3;
const ROT_WARN_REL = 0.05;
/** pospešek premikanja nad tem pragom (m/s² RMS) sproži opozorilo */
const MOVE_WARN = 0.3;

type M3 = Float64Array; // 3×3, po vrsticah

function expRot(x: number, y: number, z: number): M3 {
  const th = Math.hypot(x, y, z);
  const R = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  if (th < 1e-12) return R;
  const kx = x / th, ky = y / th, kz = z / th;
  const c = Math.cos(th), s = Math.sin(th), v = 1 - c;
  R[0] = c + kx * kx * v; R[1] = kx * ky * v - kz * s; R[2] = kx * kz * v + ky * s;
  R[3] = ky * kx * v + kz * s; R[4] = c + ky * ky * v; R[5] = ky * kz * v - kx * s;
  R[6] = kz * kx * v - ky * s; R[7] = kz * ky * v + kx * s; R[8] = c + kz * kz * v;
  return R;
}
function mul(A: M3, B: M3): M3 {
  const C = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    C[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j];
  }
  return C;
}

/** urejeni vzorci brez podvojenih časov (enako kot v analyze) */
const clean = (raw: Sample[]) => [...raw].sort((a, b) => a.t - b.t).filter((s, i, arr) => i === 0 || s.t > arr[i - 1].t);

/**
 * Lega telefona (R: iz osi telefona v prostor ob začetku) za vsak vzorec magnetometra.
 * null, če gibanje ne pokrije meritve (manjka ali ima vrzeli).
 */
function orientations(data: Sample[], motion: MotionSample[]) {
  const ms = [...motion].sort((a, b) => a.t - b.t).filter((s, i, arr) => i === 0 || s.t > arr[i - 1].t);
  if (ms.length < 10 || !data.length) return null;
  const t0 = data[0].t, t1 = data[data.length - 1].t;
  if (ms[0].t > t0 + 0.3 || ms[ms.length - 1].t < t1 - 0.3) return null;
  // integracija hitrosti vrtenja: dR/dt = R·[ω]×
  const Rs: M3[] = [new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1])];
  for (let k = 1; k < ms.length; k++) {
    const dt = ms[k].t - ms[k - 1].t;
    if (dt > 0.3 && ms[k].t > t0 && ms[k - 1].t < t1) return null; // vrzel med meritvijo
    const wx = 0.5 * (ms[k].wx + ms[k - 1].wx), wy = 0.5 * (ms[k].wy + ms[k - 1].wy), wz = 0.5 * (ms[k].wz + ms[k - 1].wz);
    Rs.push(mul(Rs[k - 1], expRot(wx * dt, wy * dt, wz * dt)));
  }
  // lega za vsak vzorec (linearno med sosednjima)
  const N = data.length;
  const R = new Float64Array(9 * N);
  let k = 0;
  for (let i = 0; i < N; i++) {
    const t = data[i].t;
    while (k < ms.length - 2 && ms[k + 1].t < t) k++;
    const ta = ms[k].t, tb = ms[k + 1].t;
    const u = Math.min(1, Math.max(0, (t - ta) / (tb - ta)));
    const A = Rs[k], B = Rs[k + 1];
    for (let q = 0; q < 9; q++) R[9 * i + q] = A[q] + (B[q] - A[q]) * u;
  }
  // največji zasuk glede na sredino meritve
  const mid = N >> 1;
  let maxDeg = 0;
  for (let i = 0; i < N; i++) {
    // sled(R_midᵀ·R_i)
    let tr = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) tr += R[9 * mid + 3 * b + a] * R[9 * i + 3 * b + a];
    const ang = Math.acos(Math.min(1, Math.max(-1, (tr - 1) / 2)));
    maxDeg = Math.max(maxDeg, (ang * 180) / Math.PI);
  }
  let aSum = 0, aN = 0;
  for (const m of ms) if (m.t >= t0 && m.t <= t1) { aSum += m.a * m.a; aN++; }
  return { R, maxDeg, accRms: aN ? Math.sqrt(aSum / aN) : 0 };
}

/**
 * Oceni statično polje v prostoru E in vrne popravek za vsak vzorec: (R_iᵀ − R̄ᵀ)·E.
 * ac: izmenični del toka (smer, vrednost po vzorcih), ki ga pred oceno odštejemo.
 */
function fitStatic(data: Sample[], R: Float64Array, ac?: { dir: [number, number, number]; v: number[] }) {
  const N = data.length;
  const Rb = new Float64Array(9);
  for (let i = 0; i < N; i++) for (let q = 0; q < 9; q++) Rb[q] += R[9 * i + q] / N;
  const tA = data[0].t, T = Math.max(1e-6, data[N - 1].t - tA);
  // neznanke: E (3), odmik senzorja b (3), lezenje d (3)
  const D = 9;
  const M = new Float64Array(D * D), rhs = new Float64Array(D);
  const row = new Float64Array(D);
  for (let i = 0; i < N; i++) {
    const tau = (data[i].t - tA) / T - 0.5;
    const m = [data[i].x, data[i].y, data[i].z];
    for (let j = 0; j < 3; j++) {
      row.fill(0);
      // (R_iᵀ − R̄ᵀ)[j][k] = R_i[k][j] − R̄[k][j]
      for (let k = 0; k < 3; k++) row[k] = R[9 * i + 3 * k + j] - Rb[3 * k + j];
      row[3 + j] = 1;
      row[6 + j] = tau;
      const y = m[j] - (ac ? ac.dir[j] * ac.v[i] : 0);
      for (let a = 0; a < D; a++) {
        if (!row[a]) continue;
        rhs[a] += row[a] * y;
        for (let b = a; b < D; b++) M[a * D + b] += row[a] * row[b];
      }
    }
  }
  const trE = M[0] + M[D + 1] + M[2 * D + 2];
  if (!(trE > 1e-10 * N)) return null; // telefon se ni vrtel
  // rahla stabilizacija: smeri, v katerih se telefon ni vrtel, ne vplivajo na popravek
  for (let k = 0; k < 3; k++) M[k * D + k] += 1e-3 * (trE / 3);
  const sol = solveSPD(M, rhs, D);
  if (!sol) return null;
  const corr = new Float64Array(3 * N);
  let ss = 0;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < 3; j++) {
      let c = 0;
      for (let k = 0; k < 3; k++) c += (R[9 * i + 3 * k + j] - Rb[3 * k + j]) * sol[k];
      corr[3 * i + j] = c;
      ss += c * c;
    }
  }
  return { corr, rotField: Math.sqrt(ss / N) };
}

const applyCorr = (data: Sample[], corr: Float64Array): Sample[] =>
  data.map((d, i) => ({ t: d.t, x: d.x - corr[3 * i], y: d.y - corr[3 * i + 1], z: d.z - corr[3 * i + 2] }));

/**
 * Izračun z upoštevanjem gibanja telefona: opozorila o vrtenju/premikanju,
 * ob comp = true pa še odšteta motnja zaradi vrtenja.
 */
export function analyzeWithMotion(
  raw: Sample[], motion: MotionSample[] | undefined, axis: AxisChoice, nominal: number | number[] | FreqRange, comp: boolean,
): AnalysisOutput {
  if (!motion || motion.length < 10) return analyze(raw, axis, nominal);
  const data = clean(raw);
  const or = orientations(data, motion);
  if (!or) return analyze(raw, axis, nominal);
  const base = analyze(data, axis, nominal, true);
  if (!base.ok) return base;
  const acOf = (r: Analysis) => (r.acFit && r.acFit.v.length === data.length ? { dir: r.direction, v: r.acFit.v } : undefined);
  let fit = fitStatic(data, or.R, acOf(base));
  let result: Analysis = base;
  let compensated = false;
  if (comp && fit) {
    // dva koraka: boljši izmenični del → boljša ocena statičnega polja
    const r1 = analyze(applyCorr(data, fit.corr), axis, nominal, true);
    if (r1.ok) {
      result = r1;
      compensated = true;
      const fit2 = fitStatic(data, or.R, acOf(r1));
      if (fit2) {
        const r2 = analyze(applyCorr(data, fit2.corr), axis, nominal);
        if (r2.ok) { result = r2; fit = fit2; }
      }
    }
  }
  const { acFit: _ac, ...rest } = result;
  const rotField = fit?.rotField ?? 0;
  const motionInfo: MotionInfo = { maxDeg: or.maxDeg, rotField, accRms: or.accRms, compensated };
  const warnings: Msg[] = [...rest.quality.warnings];
  if (rotField > Math.max(ROT_WARN_UT, ROT_WARN_REL * rest.rms)) {
    warnings.push(compensated
      ? { key: 'w.rotationComp', p: { deg: or.maxDeg, ut: rotField } }
      : { key: 'w.rotation', p: { deg: or.maxDeg, ut: rotField } });
  }
  if (or.accRms > MOVE_WARN) warnings.push({ key: 'w.moved', p: { a: or.accRms } });
  return { ...rest, motion: motionInfo, quality: { ...rest.quality, warnings } };
}
