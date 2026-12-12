import type { AnalysisOutput, Sample } from './analysis';

/**
 * CSV z vsemi rezultati: parametri, harmoniki, ena perioda oblike in surovi vzorci.
 * Razdelki so ločeni s prazno vrstico; decimalna pika, ločilo vejica.
 */
export function buildCsv(label: string, samples: Sample[], result: AnalysisOutput): string {
  const out: string[] = [];
  const n = (v: number, d = 4) => (Number.isFinite(v) ? v.toFixed(d) : '');

  out.push('# PARAMETERS', 'parameter,value,unit');
  out.push(`measurement,${label},`);
  out.push(`exported,${new Date().toISOString()},`);
  if (result.ok) {
    const r = result;
    const q = r.quality;
    const rows: [string, string, string][] = [
      ['thd', n(r.thdF, 3), '%'],
      ['frequency', n(r.frequency, 4), 'Hz'],
      ['crest_factor', n(r.crest, 4), ''],
      ['rms', n(r.rms, 3), 'uT'],
      ['peak', n(r.peak, 3), 'uT'],
      ['peak_to_peak', n(r.peakToPeak, 3), 'uT'],
      ['form_factor', n(r.formFactor, 4), ''],
      ['thd_r', n(r.thdR, 3), '%'],
      ['k_factor', n(r.kFactor, 4), ''],
      ['thd_odd', n(r.thdOdd, 3), '%'],
      ['thd_even', n(r.thdEven, 3), '%'],
      ['harmonics_computed', String(r.maxHarmonic), ''],
      ['nominal_frequency', n(r.nominal, 2), 'Hz'],
      ['nominal_auto_detected', r.autoDetected ? 'yes' : 'no', ''],
      ['axis', r.axis, ''],
      ['direction_x', n(r.direction[0], 4), ''],
      ['direction_y', n(r.direction[1], 4), ''],
      ['direction_z', n(r.direction[2], 4), ''],
      ['static_field', n(r.staticField, 2), 'uT'],
      ['field_all_axes_rms', n(r.resultant, 3), 'uT'],
      ['exposure_icnirp_public', n(r.exposure.public * 100, 2), '%'],
      ['exposure_icnirp_occupational', n(r.exposure.occupational * 100, 2), '%'],
      ['sampling_jitter', n(r.jitter, 3), ''],
      ['samples', String(r.nSamples), ''],
      ['duration', n(r.duration, 3), 's'],
      ['sensor_rate', n(r.sampleRate, 2), 'Hz'],
      ['phase_coverage', n(q.coverage * 100, 1), '%'],
      ['fit_r2', n(q.r2, 5), ''],
      ['noise', n(q.noise, 3), 'uT'],
      ['snr', n(q.snrDb, 1), 'dB'],
      ['field_fluctuation', n(q.driftCycles, 4), 'periods'],
      ['frequency_tracked', q.tracked ? 'yes' : 'no', ''],
      ['warnings', q.warnings.map((w) => w.key).join(' '), ''],
    ];
    for (const [k, v, u] of rows) out.push(`${k},${v},${u}`);

    out.push('', '# HARMONICS', 'n,frequency_Hz,percent_of_fundamental,rms_uT,amplitude_uT,phase_deg,significant');
    for (const h of r.harmonics) {
      out.push([h.n, n(h.n * r.frequency, 3), n(h.pct, 4), n(h.amp / Math.SQRT2, 4), n(h.amp, 4), n(h.n === 1 ? 0 : h.phaseDeg, 2), h.significant ? 1 : 0].join(','));
    }

    out.push('', '# WAVEFORM (one period)', 'phase_deg,time_ms,value_uT');
    const W = r.waveform.length;
    for (let i = 0; i < W; i++) {
      const ph = i / W;
      out.push(`${n(ph * 360, 2)},${n((ph * 1000) / r.frequency, 4)},${n(r.waveform[i], 3)}`);
    }
  } else {
    out.push(`error,${result.error.key},`);
  }

  out.push('', '# RAW SAMPLES', 't_s,x_uT,y_uT,z_uT');
  const t0 = samples[0]?.t ?? 0;
  for (const s of samples) out.push(`${(s.t - t0).toFixed(6)},${s.x.toFixed(3)},${s.y.toFixed(3)},${s.z.toFixed(3)}`);
  return out.join('\n');
}

/** Več meritev v eni datoteki: najprej povzetek, nato vsaka meritev v celoti. */
export function buildCsvMulti(items: { label: string; samples: Sample[]; result: AnalysisOutput }[]): string {
  const n = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '');
  const out: string[] = ['# SUMMARY', 'measurement,thd_%,frequency_Hz,crest_factor,rms_uT,field_all_axes_uT,k_factor,harmonics_computed'];
  for (const it of items) {
    const r = it.result;
    out.push(r.ok
      ? [it.label, n(r.thdF), n(r.frequency, 4), n(r.crest), n(r.rms), n(r.resultant), n(r.kFactor), r.maxHarmonic].join(',')
      : `${it.label},error ${r.error.key}`);
  }
  for (const it of items) out.push('', '', `########## ${it.label} ##########`, buildCsv(it.label, it.samples, it.result));
  return out.join('\n');
}
