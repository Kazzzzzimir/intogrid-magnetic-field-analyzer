// Preizkus analize na simuliranih podatkih: node scripts/test-analysis.ts
import { analyze, VFD_RANGE } from '../src/analysis.ts';
import { demoSamples, expectedThd, DEMO_HARMONICS } from '../src/demo.ts';
import { translate } from '../src/i18n.ts';
import { dashedLoop, dragView, hull, rotateToView, seesFront, VIEWS } from '../src/view3d.ts';
import { backToFront, HEAT_DARK, HEAT_LIGHT, heatColor, heatVoxels } from '../src/heat3d.ts';
import { backgroundCov, backgroundField, backgroundIn, covRms } from '../src/background.ts';
import { quickSpace, QuickTracker } from '../src/quickfield.ts';
import { RailRecorder, railCurrents, type RailGeometry } from '../src/railway.ts';
import { runScene, SCENE, type Scene } from './railway-scene.ts';

const cases = [
  { name: '100 Hz senzor (npr. 18 Pro), 20 s', opt: { sampleRate: 99.73 } },
  { name: '~50 Hz senzor, počasen stroboskop (npr. 12 Pro), 20 s', opt: { sampleRate: 50.31 } },
  { name: '100 Hz, 10 s, več šuma', opt: { sampleRate: 100.21, duration: 10, noise: 5 } },
  { name: '100 Hz, 60 s, močnejše nihanje omrežja', opt: { sampleRate: 99.91, duration: 60, mainsDrift: 0.02 }, tol: 0.05 },
  { name: 'skoraj točno 100 Hz, 20 s (mora opozoriti)', opt: { sampleRate: 100.03, mains: 49.99 }, limited: true },
  { name: 'skoraj točno 100 Hz, 90 s', opt: { sampleRate: 100.03, mains: 49.99, duration: 90 }, tol: 0.15 },
  { name: 'čisti sinus', opt: { harmonics: [] } },
  { name: 'poljubno: 16,7 Hz (železnica), 40 s', opt: { mains: 16.71, mainsDrift: 0.002, duration: 40, harmonics: [{ n: 3, pct: 20, phaseDeg: 30 }, { n: 5, pct: 8, phaseDeg: -40 }] }, nominal: 16.7 },
  { name: 'samodejno: 50 Hz, 18 Pro', opt: { sampleRate: 99.73 }, nominal: [50, 60, 16.7, 400], expNom: 50 },
  { name: 'samodejno: 60 Hz, 18 Pro', opt: { sampleRate: 99.73, mains: 60.01 }, nominal: [50, 60, 16.7, 400], expNom: 60 },
  { name: 'samodejno: 16,7 Hz, 12 Pro', opt: { sampleRate: 50.31, mains: 16.71, mainsDrift: 0.002, duration: 40 }, nominal: [50, 60, 16.7, 400], expNom: 16.7 },
  { name: 'samodejno: 400 Hz, 18 Pro', opt: { sampleRate: 99.73, mains: 400.6, mainsDrift: 0, harmonics: [{ n: 3, pct: 20, phaseDeg: 30 }, { n: 5, pct: 8, phaseDeg: -40 }] }, nominal: [50, 60, 16.7, 400], expNom: 400 },
  { name: 'poljubno: 400 Hz, 20 s', opt: { mains: 400.6, mainsDrift: 0, harmonics: [{ n: 3, pct: 20, phaseDeg: 30 }, { n: 5, pct: 8, phaseDeg: -40 }] }, nominal: 400 },
];

let fail = 0;
for (const c of cases) {
  const t0 = Date.now();
  const r = analyze(demoSamples(c.opt), 'auto', (c as any).nominal ?? 50);
  const ms = Date.now() - t0;
  if (!r.ok) { console.log(`✗ ${c.name}: ${translate('sl', r.error.key, r.error.p)}`); fail++; continue; }
  const harm = (c.opt as any).harmonics ?? DEMO_HARMONICS;
  const exp = expectedThd(harm);
  const errThd = Math.abs(r.thdF - exp);
  const h3 = r.harmonics[2];
  const exp3 = harm.find((h: any) => h.n === 3);
  const ok = (c as any).limited
    ? r.quality.warnings.some((w) => w.key === 'w.coverage')
    : errThd < Math.max(0.5, exp * ((c as any).tol ?? 0.02));
  if ((c as any).expNom && r.nominal !== (c as any).expNom) { console.log('   ✗ zaznano nazivno ' + r.nominal); fail++; }
  else if (!ok) fail++;
  console.log(`${ok ? '✓' : '✗'} ${c.name} (${ms} ms)`);
  console.log(`   f=${r.frequency.toFixed(4)} Hz  fs=${r.sampleRate.toFixed(2)} Hz  H=${r.maxHarmonic}  THD=${r.thdF.toFixed(2)} % (pričakovano ${exp.toFixed(2)} %)`);
  if (exp3 && h3) console.log(`   3. harmonik: ${h3.pct.toFixed(2)} % / ${h3.phaseDeg.toFixed(1)}° (pričakovano ${exp3.pct} % / ${exp3.phaseDeg}°)`);
  console.log(`   RMS=${r.rms.toFixed(1)} µT  temenski=${r.crest.toFixed(3)}  K=${r.kFactor.toFixed(2)}  R²=${r.quality.r2.toFixed(4)}  SNR=${r.quality.snrDb.toFixed(1)} dB  drift=${r.quality.driftCycles.toFixed(3)} per.`);
  for (const w of r.quality.warnings) console.log(`   ! ${translate('sl', w.key, w.p)}`);
}
// --- frekvenčnik, rezultanta, nasičenje ---
const check = (name: string, ok: boolean, info: string) => { console.log(`${ok ? '✓' : '✗'} ${name}\n   ${info}`); if (!ok) fail++; };
{
  const r = analyze(demoSamples({ sampleRate: 99.73, mains: 37.3, mainsDrift: 0.002 }), 'auto', VFD_RANGE);
  check('frekvenčnik 37,3 Hz', r.ok && Math.abs(r.frequency - 37.3) < 0.05 && Math.abs(r.thdF - expectedThd()) < 1,
    r.ok ? `f=${r.frequency.toFixed(3)} THD=${r.thdF.toFixed(2)} pas do ${r.bandMax?.toFixed(1)} Hz` : 'napaka');
}
{
  const r = analyze(demoSamples({ sampleRate: 99.73, mains: 12.5, mainsDrift: 0.001, duration: 30 }), 'auto', VFD_RANGE);
  check('frekvenčnik 12,5 Hz', r.ok && Math.abs(r.frequency - 12.5) < 0.05, r.ok ? `f=${r.frequency.toFixed(3)}` : 'napaka');
}
{
  const r = analyze(demoSamples({ sampleRate: 99.73, mains: 70 }), 'auto', VFD_RANGE);
  check('frekvenčnik 70 Hz (nad fs/2)', r.ok && (Math.abs(r.frequency - 70) < 0.1 || Math.abs((r.altFrequency ?? 0) - 70) < 0.1) && Math.abs(r.thdF - expectedThd()) < 1.5,
    r.ok ? `f=${r.frequency.toFixed(2)} ali ${r.altFrequency?.toFixed(2)} THD=${r.thdF.toFixed(2)}` : 'napaka');
}
{
  const r = analyze(demoSamples({ sampleRate: 99.73, mains: 50.012 }), 'auto', VFD_RANGE);
  check('frekvenčnik 50 Hz tik nad fs/2', r.ok && (Math.abs(r.frequency - 50.012) < 0.05 || Math.abs((r.altFrequency ?? 0) - 50.012) < 0.05) && Math.abs(r.thdF - expectedThd()) < 1.5,
    r.ok ? `f=${r.frequency.toFixed(3)} ali ${r.altFrequency?.toFixed(3)} THD=${r.thdF.toFixed(2)}` : 'napaka');
}
{
  const r = analyze(demoSamples({ sampleRate: 99.73 }), 'auto', 50);
  check('rezultanta ≈ RMS pri enosmernem polju', r.ok && Math.abs(r.resultant / r.rms - 1) < 0.03,
    r.ok ? `RMS=${r.rms.toFixed(1)} rezultanta=${r.resultant.toFixed(1)} javnost=${(r.exposure.public * 100).toFixed(1)} % delavci=${(r.exposure.occupational * 100).toFixed(1)} %` : 'napaka');
}
{
  const smp = demoSamples({ sampleRate: 99.73, fundamental: 600 });
  const lim = 250;
  const clipped = smp.map((q) => ({ ...q, x: Math.max(-lim, Math.min(lim, q.x)), z: Math.max(-lim, Math.min(lim, q.z)) }));
  const r1 = analyze(clipped, 'auto', 50), r0 = analyze(smp, 'auto', 50);
  check('nasičenje zaznano', r1.ok && r1.quality.warnings.some((w) => w.key === 'w.clip') && r0.ok && !r0.quality.warnings.some((w) => w.key === 'w.clip'), '');
}
// --- polje v prostoru (3D) ---
{
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = (v: number[]) => v.map((q) => q / Math.hypot(...v));
  // projekcija poti na izbrano smer mora biti ista krivulja kot graf oblike toka
  const sameAsWave = (r: any) => Math.max(...r.space.loop.map((p: number[], j: number) => Math.abs(dot(p, r.direction) - r.waveform[j]))) / r.peak;
  const demoDir = unit([0.55, -0.35, 0.76]);
  for (const axis of ['auto', 'x', 'z'] as const) {
    const r = analyze(demoSamples({ sampleRate: 99.73 }), axis, 50);
    const e = r.ok ? sameAsWave(r) : NaN;
    check(`3D: en vodnik je premica v pravi smeri (os ${axis})`, r.ok && !!r.space && e < 1e-6 && r.space.ratio < 0.01 && Math.abs(dot(r.space.axis, demoDir)) > 0.9999,
      r.ok && r.space ? `odstopanje od oblike toka ${e.toExponential(1)}, razmerje osi ${(r.space.ratio * 100).toFixed(2)} %, smer ${r.space.axis.map((v) => v.toFixed(3)).join(' ')}` : 'napaka');
  }
  // polje a·sin + b·cos z znanima pravokotnima osema, šum 0,3 µT
  const g = (() => { let q = 7; const u = () => { q = (q * 1664525 + 1013904223) >>> 0; return (q + 0.5) / 4294967296; }; return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()); })();
  const a = unit([1, 2, 0.5]), b0 = [0.3, -0.4, 1], k = dot(b0, a), b = unit(b0.map((v, i) => v - k * a[i]));
  for (const [A, B] of [[20, 10], [20, 3], [5, 5], [2, 0]]) for (const fs of [102.4, 50.31]) {
    const smp = Array.from({ length: Math.round(15 * fs) }, (_, i) => {
      const t = i / fs, w = 2 * Math.PI * 50.012 * t;
      const c = [0, 1, 2].map((j) => [22, -8, -41][j] + A * a[j] * Math.sin(w) + B * b[j] * Math.cos(w) + 0.3 * g());
      return { t, x: c[0], y: c[1], z: c[2] };
    });
    const r = analyze(smp, 'auto', 50);
    const sp = r.ok ? r.space : undefined;
    const okDir = A === B || (!!sp && Math.abs(dot(sp.axis, a)) > 0.998);
    check(`3D: elipsa ${A} × ${B} µT, ${fs} Hz`, !!sp && Math.abs(sp.ratio - B / A) < 0.03 && Math.abs(sp.peak - A) < 0.05 * A + 0.15 && okDir,
      sp ? `razmerje ${(sp.ratio * 100).toFixed(1)} % (pričakovano ${((100 * B) / A).toFixed(1)} %), vrh ${sp.peak.toFixed(2)} µT, točk ${sp.points.length}` : 'napaka');
  }
  const near = (p: number[], q: number[]) => p.every((v, i) => Math.abs(v - q[i]) < 1e-9);
  const X = [1, 0, 0] as [number, number, number], Y = [0, 1, 0] as [number, number, number], Z = [0, 0, 1] as [number, number, number];
  check('3D: pogledi', near(rotateToView(X, VIEWS.front), [1, 0, 0]) && near(rotateToView(Y, VIEWS.front), [0, 1, 0]) && near(rotateToView(Z, VIEWS.front), [0, 0, 1])
    && near(rotateToView(X, VIEWS.side), [0, 0, 1]) && near(rotateToView(Y, VIEWS.side), [0, 1, 0]) && near(rotateToView(Z, VIEWS.side), [-1, 0, 0])
    && near(rotateToView(Y, VIEWS.top), [0, 0, 1]) && near(rotateToView(Z, VIEWS.top), [0, -1, 0]), 'spredaj, z desne, od zgoraj');
  const r1 = rotateToView(Z, dragView(VIEWS.front, 30, 0)), r2 = rotateToView(Z, dragView(VIEWS.front, 0, 30));
  let v = VIEWS.front;
  for (let i = 0; i < 100; i++) v = dragView(v, 10, 50);
  check('3D: predmet sledi prstu, nagib omejen', r1[0] > 0 && r2[1] < 0 && v.pitch === Math.PI / 2 && Math.abs(v.yaw) <= Math.PI && !seesFront(dragView(VIEWS.front, 314, 0)) && seesFront(VIEWS.iso),
    `desno → x=${r1[0].toFixed(2)}, dol → y=${r2[1].toFixed(2)}`);
  check('3D: ovojnica', hull([[0, 0], [2, 0], [2, 2], [0, 2], [1, 1], [1, 0]]).length === 4, '');
}
// --- hitra ocena polja med sprotnim merjenjem ---
{
  type P3 = [number, number, number];
  let q = 5;
  const u = () => { q = (q * 1664525 + 1013904223) >>> 0; return (q + 0.5) / 4294967296; };
  const g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const unit = (v: number[]) => { const l = Math.hypot(...v); return v.map((x) => x / l) as P3; };
  const FREQS = [50, 60, 16.7, 400];
  // ob T0 se telefon premakne: druga jakost, smer in razmerje osi; vmes se lahko tudi zasuče
  const A = { a: unit([0.55, 0.3, 0.78]).map((v) => 6 * v), b: unit([-0.6, 0.8, 0.115]).map((v) => 3 * v), peak: 6 };
  const B = { a: unit([1, 0, 0.2]).map((v) => 12 * v), b: [0, 0, 0], peak: 12 };
  const T0 = 9.3, END = 17;
  const run = (fs: number, turn: number, h3: number) => {
    const smp: { t: number; x: number; y: number; z: number }[] = [];
    for (let i = 0; i < END * fs; i++) {
      if (u() < 0.05) continue; // iPhone vzorce izpušča
      const t = i / fs, ph = 2 * Math.PI * 50.012 * t, s = t < T0 ? A : B;
      const w = (Math.min(1, Math.max(0, (t - T0) / 0.6)) * turn * Math.PI) / 180;
      const E = [22 * Math.cos(w) - 41 * Math.sin(w), -8, -41 * Math.cos(w) - 22 * Math.sin(w)];
      const v = [0, 1, 2].map((k) => E[k] + s.a[k] * (Math.sin(ph) + h3 * Math.sin(3 * ph)) + s.b[k] * Math.cos(ph) + 0.3 * g());
      smp.push({ t: 100 + t, x: v[0], y: v[1], z: v[2] });
    }
    const tr = new QuickTracker();
    let full: any = null, from = 0, known: number | null = null, next = 3;
    let first = NaN, bad = T0, calm = 0, ms = 0, n = 0;
    const pk = 1 - h3; // sin φ + h3·sin 3φ ima pri φ = 90° vrh 1 − h3 (za h3 ≤ 1/9)
    for (let now = 0.12; now < END; now += 0.12) {
      const buf = smp.filter((s) => s.t - 100 <= now);
      if (now >= next) {
        const w = buf.filter((s) => s.t - 100 > now - 5), r = analyze(w, 'auto', FREQS);
        if (r.ok) { full = r.space; from = w[0].t; known = r.frequency; }
        next = now + 1.6;
      }
      const t0 = performance.now();
      const f = tr.step(buf, FREQS, known, full, from);
      const sp = f ? quickSpace(f) : full;
      ms += performance.now() - t0; n++;
      if (sp && !(first >= 0)) first = now;
      const s = now < T0 ? A : B;
      const ok = !!sp && Math.abs(sp.peak / (s.peak * pk) - 1) < 0.12 && Math.abs([0, 1, 2].reduce((m, k) => m + (sp.axis[k] * s.a[k]) / Math.hypot(...s.a), 0)) > 0.985;
      if (now > T0 && !ok) bad = now + 0.12;
      if (f && ((now > 5 && now < T0) || now > T0 + 7.5)) calm++;
    }
    return { first, react: bad - T0, calm, ms: ms / n };
  };
  for (const [name, turn, h3] of [['premik', 0, 0], ['premik in zasuk 30°', 30, 0], ['premik, 10 % 3. harmonika', 0, 0.1]] as const) {
    const r = run(102.4, turn, h3);
    check(`hitra ocena: ${name}`, r.first < 0.6 && r.react < 0.65 && r.calm === 0,
      `prvi izris po ${r.first.toFixed(2)} s, nova lega po ${r.react.toFixed(2)} s, v mirovanju ${r.calm}-krat namesto celotnega izračuna, ${r.ms.toFixed(2)} ms`);
  }
  // tik ob 2·50 Hz in tik ob 50 Hz kratek izsek krivulje ne določa: velja celotni izračun
  for (const fs of [99.73, 50.31]) {
    const r = run(fs, 0, 0);
    check(`hitra ocena: pri ${fs} Hz ostane celotni izračun`, r.first >= 3 && r.calm === 0, `prvi izris po ${r.first.toFixed(2)} s`);
  }
}
// --- 3D heatmap ---
{
  type P3 = [number, number, number];
  // sinus po osi x: največ časa na skrajnih točkah
  const line = Array.from({ length: 2000 }, (_, i): P3 => [10 * Math.sin(i * 0.7331), 0, 0]);
  const t0 = performance.now();
  const h = heatVoxels(line, 10);
  const ms = performance.now() - t0;
  let best = 0;
  for (let i = 0; i < h.n; i++) if (h.val[i] > h.val[best]) best = i;
  const mid = Math.max(...Array.from({ length: h.n }, (_, i) => (Math.abs(h.pos[3 * i]) < 0.06 ? h.val[i] : 0)));
  const off = Math.max(...Array.from({ length: h.n }, (_, i) => Math.hypot(h.pos[3 * i + 1], h.pos[3 * i + 2])));
  check('heatmap: sinus je najpogostejši na koncih, celice so ob poti', Math.abs(Math.abs(h.pos[3 * best]) - 1) < 0.08 && mid < 0.75 && mid > 0.2 && off < 0.16,
    `celic ${h.n}, vrh pri x=${h.pos[3 * best].toFixed(2)}, sredina ${mid.toFixed(2)}, ${ms.toFixed(1)} ms`);
  const g = heatVoxels(Array.from({ length: 2500 }, (_, i): P3 => [Math.sin(i), Math.cos(i * 1.7), Math.sin(i * 2.3)]), 1);
  const ord = new Uint16Array(g.n), d = rotateToView([0, 0, 1], VIEWS.iso);
  const dir: P3 = [rotateToView([1, 0, 0], VIEWS.iso)[2], rotateToView([0, 1, 0], VIEWS.iso)[2], d[2]];
  const t1 = performance.now();
  backToFront(g, dir, ord);
  const ms2 = performance.now() - t1;
  const z = Array.from(ord, (i) => g.pos[3 * i] * dir[0] + g.pos[3 * i + 1] * dir[1] + g.pos[3 * i + 2] * dir[2]);
  check('heatmap: vrstni red od zadaj naprej, vsaka celica enkrat', new Set(ord).size === g.n && z.every((v, i) => i === 0 || v > z[i - 1] - 0.02), `celic ${g.n}, ${ms2.toFixed(2)} ms`);
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const mono = (r: P3[], s: number) => Array.from({ length: 41 }, (_, i) => lum(heatColor(r, i / 40))).every((v, i, a) => i === 0 || s * (v - a[i - 1]) > 0);
  check('heatmap: svetlost barv se spreminja enosmerno', mono(HEAT_DARK, 1) && mono(HEAT_LIGHT, -1), '');
  check('heatmap: brez vzorcev', heatVoxels([], 1).n === 0, '');
}
// --- ozadje ---
{
  type P3 = [number, number, number];
  let q = 3;
  const u = () => { q = (q * 1664525 + 1013904223) >>> 0; return (q + 0.5) / 4294967296; };
  const g = () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  const make = (A: P3, h3: number, s: number) => Array.from({ length: 512 }, (_, i) => {
    const t = i / 102.4, w = 2 * Math.PI * 49.987 * t + 0.8, v = Math.sin(w) + h3 * Math.sin(3 * w);
    return { t, x: 20 + A[0] * v + s * g(), y: -5 + 0.1 * t + A[1] * v + s * g(), z: -40 + A[2] * v + s * g() };
  });
  const smp = make([2, 0, 1], 0.4, 0.2);
  const r = analyze(smp, 'auto', 50);
  const f = r.ok ? backgroundField(r) : null;
  const inX = f && backgroundIn(f, [1, 0, 0]), inY = f && backgroundIn(f, [0, 1, 0]);
  check('ozadje: oblika in harmoniki v smeri meritve', !!inX && !!inY && Math.abs(inX.amp.get(1)! - 2) < 0.06 && Math.abs(inX.amp.get(3)! - 0.8) < 0.06 && inY.peak < 0.08
    && Math.abs(inX.waveform[0]) < 0.1 && inX.waveform[20] > 0,
    inX && inY ? `1. harmonik ${inX.amp.get(1)!.toFixed(2)} µT (2,00), 3. ${inX.amp.get(3)!.toFixed(2)} µT (0,80), pravokotno ${inY.peak.toFixed(2)} µT` : 'napaka');
  const c = backgroundCov(smp), eX = Math.sqrt((4 * 1.16) / 2 + 0.04);
  check('ozadje: RMS v smeri', Math.abs(covRms(c, [1, 0, 0]) - eX) < 0.05 && Math.abs(covRms(c, [0, 1, 0]) - 0.2) < 0.03, `x ${covRms(c, [1, 0, 0]).toFixed(3)} (${eX.toFixed(3)}), y ${covRms(c, [0, 1, 0]).toFixed(3)} (0,200)`);
  let falseHits = 0;
  for (let k = 0; k < 20; k++) { const rn = analyze(make([0, 0, 0], 0, 0.3), 'auto', 50); if (rn.ok && backgroundField(rn)) falseHits++; }
  check('ozadje: samo šum ne da krivulje', falseHits <= 1, `lažnih zaznav ${falseHits} od 20`);
  // polje po premici: črtice poti tja in nazaj se prekrijejo, med njimi ostanejo presledki
  const seg = dashedLoop(Array.from({ length: 256 }, (_, i): P3 => [Math.sin((2 * Math.PI * i) / 256), 0, 0]));
  let covered = 0;
  for (let i = 0; i < 1000; i++) { const x = -0.999 + (1.998 * i) / 999; if (seg.some(([a, b]) => x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]))) covered++; }
  check('ozadje: črta po premici ostane črtkana', covered > 550 && covered < 680, `prekrito ${(covered / 10).toFixed(0)} % (pričakovano ~60 %)`);
}

// direct current beside a railway line
{
  const check = (name: string, ok: boolean, info: string) => { console.log(`${ok ? '✓' : '✗'} ${name}: ${info}`); if (!ok) fail++; };
  const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
  const one = (s: Scene, g: RailGeometry = { distance: s.d, height: s.h }) => {
    const { rec, at } = runScene(s);
    const cur = (v: Parameters<typeof railCurrents>[0]) => railCurrents(v, rec.zero!, g);
    const p = rec.passes[0];
    return { rec, far: cur(at(s.pass - 15)), before: p && cur(p.before), after: p && cur(p.after) };
  };
  for (const [name, s, bef, aft] of [
    ['substation behind the train', SCENE, 0, 900],
    ['substation ahead, beyond the phone', { ...SCENE, fA: 0 }, -900, 0],
    ['fed from both sides 60/40', { ...SCENE, fA: 0.6 }, -360, 540],
    ['20 m from the track, phone 1.5 m below the rails', { ...SCENE, d: 20, h: -1.5 }, 0, 900],
    ['phone laid 10° askew', { ...SCENE, fA: 0, askew: 10 }, -900, 0],
    ['freight train with 25 cars', { ...SCENE, v: 15, wagons: 25, T: 120 }, 0, 900],
  ] as [string, Scene, number, number][]) {
    const r = one(s), tol = s.d > 15 ? 150 : 90;
    const jump = r.before ? r.after.wire - r.before.wire : NaN;
    check(`railway: ${name}`, r.rec.passes.length === 1 && !r.rec.moved && near(r.before.wire, bef, tol) && near(r.after.wire, aft, tol) && near(jump, 900, tol),
      `passages ${r.rec.passes.length}, wire ${r.before?.wire.toFixed(0)} → ${r.after?.wire.toFixed(0)} A (${bef} → ${aft}), train ${jump.toFixed(0)} A (900)`);
  }
  const lk = one(SCENE);
  check('railway: rails leak current ahead of the train', near(lk.far.wire, 0, 60) && lk.far.rail > 120 && lk.far.rail < 320, `wire ${lk.far.wire.toFixed(0)} A, rails ${lk.far.rail.toFixed(0)} A (model ~230)`);
  const quiet = runScene({ ...SCENE, pass: 900, T: 100, wagons: 0, fA: 0, askew: 10, I: (t) => (t < 20 ? 0 : 600 + 500 * Math.sin(t / 3)) });
  check('railway: changing current alone is not a passage', !quiet.rec.passes.length && !quiet.rec.passing && !quiet.rec.moved, `passages ${quiet.rec.passes.length}`);
  const bump = runScene({ ...SCENE, pass: 900, wagons: 0, I: () => 0, bump: 40, T: 60 });
  check('railway: moved phone is reported, not counted', bump.rec.moved && !bump.rec.passes.length, `moved ${bump.rec.moved}, passages ${bump.rec.passes.length}`);
  const old = bump.rec.points[40], oldZero = old.zero;
  bump.rec.setZero();
  const z = railCurrents(bump.rec.now()!, bump.rec.zero!, { distance: 10, height: 0 });
  check('railway: Zero clears it and keeps the older history', !bump.rec.moved && near(z.wire, 0, 40) && !!oldZero && old.zero === oldZero && near(railCurrents(old, oldZero, { distance: 10, height: 0 }).wire, 0, 60)
    && bump.rec.invalid.length === 1 && near(bump.rec.invalid[0][0], 540, 1) && near(bump.rec.invalid[0][1], 560, 1), `wire ${z.wire.toFixed(0)} A, no currents ${bump.rec.invalid.map((v) => v.map((q) => (q - 500).toFixed(1)).join('–')).join()} s`);
  const gap = new RailRecorder();
  for (let i = 0; i < 1000; i++) gap.push({ t: i / 100 + (i > 600 ? 20 : 0), x: 1, y: 2, z: 3 });
  check('railway: missing samples break the line', gap.points.filter((p) => p.gap).length === 1 && !gap.passes.length, `breaks ${gap.points.filter((p) => p.gap).length}`);
}
process.exit(fail ? 1 : 0);
