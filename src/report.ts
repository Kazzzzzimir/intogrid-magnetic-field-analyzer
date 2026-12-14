import type { Analysis, AnalysisOutput, Msg } from './analysis';
import { formatNumber, type Lang } from './i18n';
import { intogridLogoSvg } from './intogridLogo';

/**
 * PDF poročilo (HTML, ki ga expo-print pretvori v PDF).
 * Vsaka meritev na svoji strani: podatki, oblika toka, harmoniki, tabela, opozorila.
 * Grafi so vgrajeni SVG (brez zunanjih datotek).
 */
export interface ReportItem {
  label: string; // vodnik · ime
  conductor?: string; // L1, L2, L3, N, 1–4 (za barvo v primerjavi)
  ts?: number; // čas meritve
  demo: boolean;
  result: AnalysisOutput;
}

const TXT = {
  sl: {
    title: 'Poročilo o meritvi magnetnega polja',
    summary: 'Povzetek meritev',
    compare: 'Primerjava',
    compareWave: 'Oblike toka vseh meritev (ena perioda, polje v µT, prave amplitude)',
    imbalance: 'Neravnovesje tokov L1–L3',
    compareNote: 'Meritve niso sočasne, zato je vsaka oblika poravnana na svoj osnovni harmonik. Primerjava amplitud velja le, če je bil telefon pri vseh na enaki razdalji in v enaki legi glede na vodnik.',
    measurement: 'Meritev',
    time: 'Čas meritve',
    created: 'Poročilo ustvarjeno',
    demo: 'DEMO – simulirani podatki, ne prava meritev',
    results: 'Rezultati',
    quality: 'Kakovost meritve',
    waveform: 'Oblika toka (ena perioda, polje v µT)',
    spectrum: 'Harmoniki (% osnovnega; osnovni = 100 %, stolpec odrezan)',
    harmTable: 'Harmoniki',
    warnings: 'Opozorila',
    noWarnings: 'Ni opozoril.',
    error: 'Meritve ni bilo mogoče analizirati',
    f: 'Frekvenca', thd: 'THD-F', thdR: 'THD-R', thdOdd: 'THD lihi', thdEven: 'THD sodi',
    crest: 'Faktor temena', form: 'Faktor oblike', k: 'K-faktor',
    rms: 'RMS (izbrana os)', peak: 'Temenska vrednost', pp: 'Vrh–vrh',
    resultant: 'Polje vseh osi (RMS)', stat: 'Statično polje',
    expPub: 'ICNIRP 2010 – prebivalstvo', expOcc: 'ICNIRP 2010 – poklicno',
    axis: 'Os', nominal: 'Nazivna frekvenca', auto: 'samodejno',
    samples: 'Vzorcev', duration: 'Trajanje', rate: 'Hitrost senzorja',
    coverage: 'Pokritost faze', r2: 'R² prileganja', noise: 'Šum', snr: 'SNR', jitter: 'Neenakomernost vzorčenja',
    n: 'n', freq: 'f [Hz]', pct: '% osn.', hrms: 'RMS [µT]', ph: 'Faza [°]', sig: 'nad šumom',
    yes: 'da', no: 'ne',
    disclaimer:
      'Meritev z magnetometrom telefona je orientacijska: telefon ni umerjen merilni instrument. ' +
      'Harmoniki nad polovico hitrosti senzorja so izračunani iz preslikanih (aliasiranih) frekvenc. ' +
      'Za uradne meritve uporabite umerjen merilnik.',
  },
  en: {
    title: 'Magnetic field measurement report',
    summary: 'Summary',
    compare: 'Comparison',
    compareWave: 'Waveforms of all measurements (one period, field in µT, real amplitude)',
    imbalance: 'Current imbalance L1–L3',
    compareNote: 'Measurements are not simultaneous, so each waveform is aligned to its own fundamental. Amplitudes are comparable only if the phone was at the same distance and orientation to each conductor.',
    measurement: 'Measurement',
    time: 'Measured',
    created: 'Report created',
    demo: 'DEMO – simulated data, not a real measurement',
    results: 'Results',
    quality: 'Measurement quality',
    waveform: 'Current waveform (one period, field in µT)',
    spectrum: 'Harmonics (% of fundamental; fundamental = 100 %, bar clipped)',
    harmTable: 'Harmonics',
    warnings: 'Warnings',
    noWarnings: 'No warnings.',
    error: 'The measurement could not be analysed',
    f: 'Frequency', thd: 'THD-F', thdR: 'THD-R', thdOdd: 'THD odd', thdEven: 'THD even',
    crest: 'Crest factor', form: 'Form factor', k: 'K-factor',
    rms: 'RMS (selected axis)', peak: 'Peak', pp: 'Peak-to-peak',
    resultant: 'Field, all axes (RMS)', stat: 'Static field',
    expPub: 'ICNIRP 2010 – public', expOcc: 'ICNIRP 2010 – occupational',
    axis: 'Axis', nominal: 'Nominal frequency', auto: 'auto',
    samples: 'Samples', duration: 'Duration', rate: 'Sensor rate',
    coverage: 'Phase coverage', r2: 'Fit R²', noise: 'Noise', snr: 'SNR', jitter: 'Sampling jitter',
    n: 'n', freq: 'f [Hz]', pct: '% fund.', hrms: 'RMS [µT]', ph: 'Phase [°]', sig: 'above noise',
    yes: 'yes', no: 'no',
    disclaimer:
      'A phone magnetometer measurement is indicative only: the phone is not a calibrated instrument. ' +
      'Harmonics above half the sensor rate are derived from aliased frequencies. ' +
      'Use a calibrated meter for official measurements.',
  },
};

/** oznaka na osi µT: 3 mestna števila (557 / 55,7 / 5,57 / 0,557 …) */
const axisFmt = (fmt: (v: number, d?: number) => string, v: number) =>
  fmt(v, Math.min(4, Math.max(0, 2 - Math.floor(Math.log10(Math.max(Math.abs(v), 1e-9))))));

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function dateTime(ts: number, lang: Lang) {
  const d = new Date(ts);
  const p = (v: number) => String(v).padStart(2, '0');
  return lang === 'sl'
    ? `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
    : `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** oblika toka: ena perioda, os x v ms */
function waveSvg(r: Analysis, fmt: (v: number, d?: number) => string) {
  const W = 500, H = 170, L = 46, R = 8, T = 10, B = 24;
  const w = r.waveform;
  const max = Math.max(1e-9, ...w.map(Math.abs)) * 1.1;
  const x = (i: number) => L + (i / Math.max(1, w.length - 1)) * (W - L - R);
  const y = (v: number) => T + ((max - v) / (2 * max)) * (H - T - B);
  const path = w.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const per = 1000 / r.frequency;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return `<svg width="100%" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-size="10" font-family="Helvetica, Arial">
  <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="none" stroke="#ccc"/>
  <line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#bbb" stroke-dasharray="3 3"/>
  ${ticks.map((f) => `<line x1="${x(f * (w.length - 1))}" x2="${x(f * (w.length - 1))}" y1="${T}" y2="${H - B}" stroke="#eee"/>
  <text x="${x(f * (w.length - 1))}" y="${H - 8}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}" fill="#555">${fmt(f * per, 1)}${f === 1 ? ' ms' : ''}</text>`).join('')}
  <text x="${L - 4}" y="${y(max / 1.1) + 4}" text-anchor="end" fill="#555">${axisFmt(fmt, max / 1.1)}</text>
  <text x="${L - 4}" y="${y(0) + 4}" text-anchor="end" fill="#555">0</text>
  <text x="${L - 4}" y="${y(-max / 1.1) + 4}" text-anchor="end" fill="#555">${axisFmt(fmt, -max / 1.1)}</text>
  <text x="${L - 4}" y="${T - 1}" text-anchor="end" fill="#555" font-size="9">µT</text>
  <path d="${path}" fill="none" stroke="#1565c0" stroke-width="1.8"/>
</svg>`;
}

// barve vodnikov kot v aplikaciji (svetla tema): L1 rdeča, L2 zelena, L3 oranžna, N modra
const PHASE_COLORS = ['#e0362e', '#1f9d48', '#e06a00', '#1f6feb', '#b08600', '#0f9aa3', '#d0339f', '#5f6773'];
const colorOf = (conductor: string | undefined, i: number) => {
  const k = ['L1', 'L2', 'L3', 'N', '1', '2', '3', '4'].indexOf(conductor ?? '');
  return PHASE_COLORS[k >= 0 ? k : i % PHASE_COLORS.length];
};

/** primerjava: oblike toka vseh meritev na istem grafu (prave amplitude) */
function compareSvg(series: { w: number[]; color: string }[], freq: number, fmt: (v: number, d?: number) => string) {
  const W = 500, H = 190, L = 46, R = 8, T = 10, B = 24;
  let max = 1e-9;
  for (const s of series) for (const v of s.w) max = Math.max(max, Math.abs(v));
  max *= 1.1;
  const x = (f: number) => L + f * (W - L - R);
  const y = (v: number) => T + ((max - v) / (2 * max)) * (H - T - B);
  const per = 1000 / freq;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const paths = series
    .map((s) => {
      const n = Math.max(1, s.w.length - 1);
      const d = s.w.map((v, i) => `${i ? 'L' : 'M'}${x(i / n).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="1.8"/>`;
    })
    .join('');
  return `<svg width="100%" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-size="10" font-family="Helvetica, Arial">
  <rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="none" stroke="#ccc"/>
  <line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#bbb" stroke-dasharray="3 3"/>
  ${ticks.map((f) => `<line x1="${x(f)}" x2="${x(f)}" y1="${T}" y2="${H - B}" stroke="#eee"/>
  <text x="${x(f)}" y="${H - 8}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}" fill="#555">${fmt(f * per, 1)}${f === 1 ? ' ms' : ''}</text>`).join('')}
  <text x="${L - 4}" y="${y(max / 1.1) + 4}" text-anchor="end" fill="#555">${axisFmt(fmt, max / 1.1)}</text>
  <text x="${L - 4}" y="${y(0) + 4}" text-anchor="end" fill="#555">0</text>
  <text x="${L - 4}" y="${y(-max / 1.1) + 4}" text-anchor="end" fill="#555">${axisFmt(fmt, -max / 1.1)}</text>
  <text x="${L - 4}" y="${T - 1}" text-anchor="end" fill="#555" font-size="9">µT</text>
  ${paths}
</svg>`;
}

/** harmoniki v %; merilo po največjem višjem harmoniku, osnovni je odrezan */
function specSvg(r: Analysis, fmt: (v: number, d?: number) => string) {
  const W = 500, H = 170, L = 36, R = 8, T = 12, B = 24;
  const hs = r.harmonics;
  const top = Math.min(100, Math.max(2, ...hs.filter((h) => h.n > 1).map((h) => h.pct)) * 1.25);
  const bw = (W - L - R) / Math.max(1, hs.length);
  const y = (v: number) => T + (1 - Math.min(v, top) / top) * (H - T - B);
  const bars = hs
    .map((h, i) => {
      const x0 = L + i * bw + bw * 0.15;
      const yy = y(h.pct);
      const col = h.n === 1 ? '#1565c0' : h.n % 2 ? '#e65100' : '#2e7d32';
      const op = h.significant || h.n === 1 ? 1 : 0.35;
      const lbl = hs.length <= 25 || h.n % 5 === 0 || h.n === 1 ? `<text x="${x0 + bw * 0.35}" y="${H - 8}" text-anchor="middle" fill="#555">${h.n}</text>` : '';
      const clip = '';
      return `<rect x="${x0.toFixed(1)}" y="${yy.toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${(H - B - yy).toFixed(1)}" fill="${col}" opacity="${op}"/>${clip}${lbl}`;
    })
    .join('');
  return `<svg width="100%" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-size="10" font-family="Helvetica, Arial">
  <line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="#999"/>
  ${[0.5, 1].map((f) => `<line x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}" stroke="#eee"/>
  <text x="${L - 4}" y="${y(top * f) + 4}" text-anchor="end" fill="#555">${fmt(top * f, top < 10 ? 1 : 0)}</text>`).join('')}
  <text x="${L - 4}" y="${H - B + 4}" text-anchor="end" fill="#555">0</text>
  ${bars}
</svg>`;
}

export function buildReportHtml(
  items: ReportItem[],
  lang: Lang,
  msgText: (m: Msg) => string,
  version: string,
): string {
  const tx = TXT[lang];
  const fmt = formatNumber(lang);
  const now = Date.now();
  const row = (k: string, v: string) => `<tr><td>${esc(k)}</td><td class="v">${v}</td></tr>`;
  // glava Intogrid (samo na vrhu poročila): logotip levo, aplikacija in različica desno, rdeča črta spodaj
  const brand = `<div class="brand">${intogridLogoSvg(18)}<div class="app"><b>Magnetni tok</b><br>${esc(version)}</div></div>`;

  // primerjava: le uspešne meritve, vsaj dve
  const okItems = items
    .map((it, i) => ({ it, color: colorOf(it.conductor, i) }))
    .filter((x): x is { it: ReportItem & { result: Analysis }; color: string } => x.it.result.ok);
  let compare = '';
  if (okItems.length >= 2) {
    const ph = okItems.filter((x) => ['L1', 'L2', 'L3'].includes(x.it.conductor ?? ''));
    let imb = '';
    if (ph.length === 3) {
      const v = ph.map((x) => x.it.result.rms);
      const avg = (v[0] + v[1] + v[2]) / 3;
      if (avg > 0) imb = `<p>${tx.imbalance}: <b>${fmt((100 * Math.max(...v.map((q) => Math.abs(q - avg)))) / avg, 1)} %</b></p>`;
    }
    compare = `<h2>${tx.compare}</h2>
<h3>${tx.compareWave}</h3>
<div class="legend">${okItems.map((x) => `<span><i style="background:${x.color}"></i>${esc(x.it.label)}${x.it.demo ? ' · DEMO' : ''}</span>`).join('')}</div>
${compareSvg(okItems.map((x) => ({ w: x.it.result.waveform, color: x.color })), okItems[0].it.result.frequency, fmt)}
${imb}
<p class="note">${tx.compareNote}</p>`;
  }
  const dot = (it: ReportItem, i: number) => (compare && it.result.ok ? `<i class="dot" style="background:${colorOf(it.conductor, i)}"></i>` : '');

  const summary =
    items.length > 1
      ? `<h2>${tx.summary}</h2>
<table class="grid"><tr><th>${tx.measurement}</th><th>${tx.time}</th><th>${tx.f}</th><th>${tx.thd}</th><th>${tx.crest}</th><th>RMS µT</th><th>${tx.k}</th></tr>
${items
  .map((it, i) => {
    const r = it.result;
    return `<tr><td>${dot(it, i)}${esc(it.label)}${it.demo ? ' · DEMO' : ''}</td><td>${it.ts ? dateTime(it.ts, lang) : ''}</td>${
      r.ok
        ? `<td>${fmt(r.frequency, 2)} Hz</td><td>${fmt(r.thdF, 1)} %</td><td>${fmt(r.crest, 2)}</td><td>${fmt(r.rms, 2)}</td><td>${fmt(r.kFactor, 2)}</td>`
        : `<td colspan="5">${esc(msgText(r.error))}</td>`
    }</tr>`;
  })
  .join('')}</table>
${compare}`
      : '';

  const pages = items.map((it, idx) => {
    const r = it.result;
    const head = `<div class="${idx || items.length > 1 ? 'page' : ''}">
<h2>${tx.measurement}: ${esc(it.label)}</h2>
<div class="meta">${tx.time}: ${dateTime(it.ts ?? now, lang)}</div>
${it.demo ? `<div class="demo">${tx.demo}</div>` : ''}`;
    if (!r.ok) return `${head}<p class="warn">${tx.error}: ${esc(msgText(r.error))}</p></div>`;
    const q = r.quality;
    const res = [
      row(tx.f, `${fmt(r.frequency, 3)} Hz`),
      row(tx.nominal, `${fmt(r.nominal, 1)} Hz${r.autoDetected ? ` (${tx.auto})` : ''}`),
      row(tx.thd, `${fmt(r.thdF, 2)} %`),
      row(tx.thdR, `${fmt(r.thdR, 2)} %`),
      row(tx.thdOdd, `${fmt(r.thdOdd, 2)} %`),
      row(tx.thdEven, `${fmt(r.thdEven, 2)} %`),
      row(tx.crest, fmt(r.crest, 3)),
      row(tx.form, fmt(r.formFactor, 3)),
      row(tx.k, fmt(r.kFactor, 2)),
    ].join('');
    const fld = [
      row(tx.rms, `${fmt(r.rms, 3)} µT`),
      row(tx.peak, `${fmt(r.peak, 3)} µT`),
      row(tx.pp, `${fmt(r.peakToPeak, 3)} µT`),
      row(tx.resultant, `${fmt(r.resultant, 3)} µT`),
      row(tx.stat, `${fmt(r.staticField, 1)} µT`),
      row(tx.expPub, `${fmt(r.exposure.public * 100, 2)} %`),
      row(tx.expOcc, `${fmt(r.exposure.occupational * 100, 2)} %`),
      row(tx.axis, String(r.axis).toUpperCase()),
    ].join('');
    const qual = [
      row(tx.samples, String(r.nSamples)),
      row(tx.duration, `${fmt(r.duration, 1)} s`),
      row(tx.rate, `${fmt(r.sampleRate, 1)} Hz`),
      row(tx.coverage, `${fmt(q.coverage * 100, 0)} %`),
      row(tx.r2, fmt(q.r2, 4)),
      row(tx.noise, `${fmt(q.noise, 3)} µT`),
      row(tx.snr, `${fmt(q.snrDb, 1)} dB`),
      row(tx.jitter, fmt(r.jitter, 3)),
    ].join('');
    const harm = r.harmonics
      .map(
        (h) =>
          `<tr${h.significant || h.n === 1 ? '' : ' class="dim"'}><td>${h.n}</td><td>${fmt(h.n * r.frequency, 1)}</td><td>${fmt(h.pct, 2)}</td><td>${fmt(h.amp / Math.SQRT2, 3)}</td><td>${h.n === 1 ? '0' : fmt(h.phaseDeg, 0)}</td><td>${h.significant ? tx.yes : tx.no}</td></tr>`,
      )
      .join('');
    const warns = q.warnings.length ? q.warnings.map((w) => `<li>${esc(msgText(w))}</li>`).join('') : '';
    return `${head}
<div class="cols">
  <div><h3>${tx.results}</h3><table class="kv">${res}</table></div>
  <div><h3>&nbsp;</h3><table class="kv">${fld}</table></div>
</div>
<h3>${tx.waveform}</h3>${waveSvg(r, fmt)}
<h3>${tx.spectrum}</h3>${specSvg(r, fmt)}
<div class="cols">
  <div><h3>${tx.quality}</h3><table class="kv">${qual}</table>
  <h3>${tx.warnings}</h3>${warns ? `<ul class="warn">${warns}</ul>` : `<p>${tx.noWarnings}</p>`}</div>
  <div><h3>${tx.harmTable}</h3><table class="grid small"><tr><th>${tx.n}</th><th>${tx.freq}</th><th>${tx.pct}</th><th>${tx.hrms}</th><th>${tx.ph}</th><th>${tx.sig}</th></tr>${harm}</table></div>
</div>
</div>`;
  });

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${tx.title}</title><style>
body{font-family:-apple-system,Helvetica,Arial,sans-serif;color:#222;font-size:10.5px;margin:0}
h1{font-size:18px;margin:0 0 2px}
h2{font-size:14px;margin:14px 0 4px;border-bottom:1px solid #ccc;padding-bottom:2px}
h3{font-size:11.5px;margin:10px 0 3px}
.meta{color:#555;margin-bottom:4px}
.demo{background:#e65100;color:#fff;font-weight:700;padding:5px 8px;border-radius:4px;margin:6px 0}
.page{page-break-before:always}
.cols{display:flex;gap:18px}.cols>div{flex:1;min-width:0}
table{border-collapse:collapse;width:100%}
.kv td{padding:1.5px 0;border-bottom:1px solid #f0f0f0}.kv td.v{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.grid th,.grid td{border:1px solid #ddd;padding:2px 4px;text-align:right;font-variant-numeric:tabular-nums}
.grid th:first-child,.grid td:first-child{text-align:left}
.grid th{background:#f3f3f3}
.small{font-size:9px}
tr.dim td{color:#999}
.warn{color:#b71c1c}
ul{margin:2px 0;padding-left:16px}
.foot{margin-top:16px;color:#777;font-size:9px;border-top:1px solid #ddd;padding-top:4px}
svg{display:block}
.brand{display:flex;align-items:flex-end;justify-content:space-between;border-bottom:2px solid #cc3333;padding-bottom:6px;margin-bottom:12px}
.brand .app{text-align:right;color:#666;font-size:9px;line-height:1.35}
.brand .app b{color:#231f20;font-size:11px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:2px 0 4px}
.legend i,i.dot{display:inline-block;width:14px;height:3px;border-radius:2px;margin-right:5px;vertical-align:middle}
i.dot{width:8px;height:8px;border-radius:4px}
.note{color:#666;font-size:9.5px}
</style></head><body>
${brand}
<h1>${tx.title}</h1>
<div class="meta">${tx.created}: ${dateTime(now, lang)}</div>
${summary}
${pages.join('\n')}
<div class="foot">${tx.disclaimer}</div>
</body></html>`;
}
