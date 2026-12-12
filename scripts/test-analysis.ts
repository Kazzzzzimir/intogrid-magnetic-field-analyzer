// Preizkus analize na simuliranih podatkih: node scripts/test-analysis.ts
import { analyze, VFD_RANGE } from '../src/analysis.ts';
import { demoSamples, expectedThd, DEMO_HARMONICS } from '../src/demo.ts';
import { translate } from '../src/i18n.ts';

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
process.exit(fail ? 1 : 0);
