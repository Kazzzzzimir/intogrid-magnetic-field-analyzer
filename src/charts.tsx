import React from 'react';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText, ClipPath, Defs } from 'react-native-svg';
import type { Harmonic, Sample } from './analysis';

export const DARK = {
  bg: '#0b0d10',
  card: '#15181d',
  border: '#262b33',
  text: '#e8eaed',
  dim: '#8a929c',
  grid: '#2a3038',
  accent: '#ffd24a', // ozadje gumbov
  accentText: '#ffd24a', // poudarjeno besedilo in črte
  onAccent: '#000000',
  segBg: '#0f1215',
  segOn: '#3a414b',
  btnBg: '#262b33',
  warn: '#ffcc66',
  danger: '#ff7a72',
  dangerBorder: '#5a2a28',
  faded: '#5b6470',
  x: '#ff5a52',
  y: '#4cd964',
  z: '#2f8fff',
  odd: '#ffb020',
  even: '#b07cff',
  phases: ['#ff5a52', '#4cd964', '#ff8c1a', '#2f8fff', '#ffd24a', '#3fd7e0', '#ff6fcf', '#c9cdd3'], // L1 L2 L3 N 1 2 3 4
};

export type Palette = typeof DARK;

export const LIGHT: Palette = {
  bg: '#f2f3f5',
  card: '#ffffff',
  border: '#d8dce2',
  text: '#15181d',
  dim: '#5f6773',
  grid: '#e2e5ea',
  accent: '#f5b800',
  accentText: '#a86f00',
  onAccent: '#000000',
  segBg: '#e9ebef',
  segOn: '#ffffff',
  btnBg: '#e4e7ec',
  warn: '#a35c00',
  danger: '#c8322b',
  dangerBorder: '#efb9b5',
  faded: '#a3abb5',
  x: '#e0362e',
  y: '#1f9d48',
  z: '#1f6feb',
  odd: '#e58a00',
  even: '#8a5cf6',
  phases: ['#e0362e', '#1f9d48', '#e06a00', '#1f6feb', '#b08600', '#0f9aa3', '#d0339f', '#5f6773'], // L1 L2 L3 N 1 2 3 4
};

/** Trenutna paleta (spremeni se ob preklopu teme). */
export const C: Palette = { ...DARK, phases: [...DARK.phases] };
export function applyPalette(pal: Palette) {
  Object.assign(C, pal, { phases: [...pal.phases] });
}

const pathOf = (xs: number[], ys: number[]) =>
  xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join('');

export const niceMax = (v: number) => {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
};

/** linearna ali logaritemska navpična os */
export type YScale = 'lin' | 'log';
/**
 * Navpična skala: f(v) = delež višine 0..1, ticks = vrednosti mrežnih črt.
 * lin: 0..max (zaokroženo), log: `decades` dekad pod zaokroženim vrhom.
 */
function scaleOf(max: number, mode: YScale, decades: number, linMax?: number) {
  if (mode === 'lin') {
    const m = linMax ?? niceMax(max);
    return { f: (v: number) => Math.max(0, Math.min(1, v / m)), ticks: [0, m / 2, m] };
  }
  const top = Math.pow(10, Math.ceil(Math.log10(Math.max(max, 1e-9))));
  const bot = top / Math.pow(10, decades);
  return {
    f: (v: number) => Math.max(0, Math.min(1, (Math.log10(Math.max(v, bot)) - Math.log10(bot)) / decades)),
    ticks: Array.from({ length: decades + 1 }, (_, k) => bot * Math.pow(10, k)),
  };
}
/** oznaka na osi: brez odvečnih decimalk */
const tickLabel = (v: number, comma: boolean) => {
  let s: string;
  if (v === 0) s = '0';
  else if (v >= 10) s = v.toFixed(0);
  else s = String(Number(v.toPrecision(2)));
  return comma ? s.replace('.', ',') : s;
};

export type Axis = 'x' | 'y' | 'z';
/** 'a' = samodejno: projekcija na smer najmočnejšega izmeničnega polja */
export type LiveAxis = Axis | 'a';
export const LIVE_AXES: LiveAxis[] = ['a', 'x', 'y', 'z'];
export const liveColor = (a: LiveAxis) => (a === 'a' ? C.accentText : C[a]);

const axisLabel = (v: number, span: number, comma: boolean) => {
  const d = span < 2 ? 2 : span < 20 ? 1 : 0;
  return comma ? v.toFixed(d).replace('.', ',') : v.toFixed(d);
};

/**
 * Surovi podatki senzorja v živo (zadnjih nekaj sekund).
 * show: katere osi so prikazane; zoom: povečava navpične skale;
 * offset: če je podan, je graf relativen na to vrednost (relativna ničla na sredini).
 */
/** nihanje ozadja okrog trenutne ravni signala na osi a */
interface Band { a: LiveAxis; mid: number; half: number }
/** Trenutni obseg vertikalne osi grafa senzorja (enako kot ga izbere graf). */
export function liveScale(
  samples: Sample[], auto: number[] | undefined, show: Record<LiveAxis, boolean>, zoom: number, offset: number | null,
  bands: Band[] = [],
): { lo: number; hi: number } | null {
  const axes = LIVE_AXES.filter((a) => show[a] && (a !== 'a' || (auto && auto.length === samples.length)));
  if (samples.length < 2 || !axes.length) return null;
  const val = (a: LiveAxis, i: number) => (a === 'a' ? auto![i] : samples[i][a]);
  const off = offset ?? 0;
  let lo = Infinity, hi = -Infinity;
  for (const a of axes) for (let i = 0; i < samples.length; i++) { const v = val(a, i) - off; if (v < lo) lo = v; if (v > hi) hi = v; }
  for (const b of bands) { lo = Math.min(lo, b.mid - b.half); hi = Math.max(hi, b.mid + b.half); }
  // središče: relativna ničla ali sredina podatkov
  const mid = offset != null ? 0 : (lo + hi) / 2;
  let half = offset != null ? Math.max(Math.abs(lo), Math.abs(hi)) : (hi - lo) / 2;
  half = (half * 1.08 + 0.5) / zoom;
  return { lo: mid - half, hi: mid + half };
}

export function LivePlot({
  samples, auto, width, height, show = { a: false, x: true, y: true, z: true }, zoom = 1, offset = null, decimalComma = true, fixed, bg,
}: {
  /** posneto ozadje: amplituda nihanja na posamezni osi (µT); nariše se kot par črtkanih črt */
  bg?: Record<LiveAxis, number> | null;
  /** zaklenjen obseg vertikalne osi */
  fixed?: { lo: number; hi: number } | null;
  samples: Sample[];
  auto?: number[];
  width: number;
  height: number;
  show?: Record<LiveAxis, boolean>;
  zoom?: number;
  offset?: number | null;
  decimalComma?: boolean;
}) {
  const axes = LIVE_AXES.filter((a) => show[a] && (a !== 'a' || (auto && auto.length === samples.length)));
  const val = (a: LiveAxis, i: number) => (a === 'a' ? auto![i] : samples[i][a]);
  const bands: Band[] = bg && samples.length ? axes.map((a) => {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += val(a, i);
    return { a, mid: sum / samples.length - (offset ?? 0), half: bg[a] };
  }) : [];
  const sc = fixed ?? liveScale(samples, auto, show, zoom, offset, bands);
  if (samples.length < 2 || !axes.length || !sc) {
    return (
      <Svg width={width} height={height}>
        <Rect x={0} y={0} width={width} height={height} fill="none" stroke={C.grid} />
      </Svg>
    );
  }
  const off = offset ?? 0;
  const t0 = samples[0].t, t1 = samples[samples.length - 1].t;
  const span = t1 - t0 || 1;
  const { lo, hi } = sc;
  const L = 44;
  const R = width - 4;
  const top = 4, bot = height - 16; // spodaj prostor za čas
  const xs = samples.map((s) => L + ((s.t - t0) / span) * (R - L));
  // vrednosti izven skale se prirežejo na rob
  const Y = (v: number) => Math.min(bot, Math.max(top, top + (1 - (v - lo) / (hi - lo)) * (bot - top)));
  // časovne oznake od desnega roba (0 = zdaj) nazaj
  const step = span <= 4 ? 1 : span <= 12 ? 2 : 5;
  const ticks: number[] = [];
  for (let k = 0; k * step <= span + 1e-6; k++) ticks.push(k * step);
  // pri veliko vzorcih na piksel rišemo za vsak stolpec le najmanjšo in največjo vrednost (enaka slika, manj dela)
  const cols = Math.max(1, Math.round(R - L));
  const thin = samples.length > 3 * cols;
  const pathFor = (a: LiveAxis) => {
    if (!thin) return pathOf(xs, samples.map((_, i) => Y(val(a, i) - off)));
    const px: number[] = [], py: number[] = [];
    let c = -1, iMin = 0, iMax = 0;
    const flush = () => {
      if (c < 0) return;
      const [i1, i2] = iMin < iMax ? [iMin, iMax] : [iMax, iMin];
      px.push(xs[i1], xs[i2]);
      py.push(Y(val(a, i1) - off), Y(val(a, i2) - off));
    };
    for (let i = 0; i < samples.length; i++) {
      const ci = Math.floor(((samples[i].t - t0) / span) * cols);
      if (ci !== c) { flush(); c = ci; iMin = i; iMax = i; continue; }
      const v = val(a, i);
      if (v < val(a, iMin)) iMin = i;
      if (v > val(a, iMax)) iMax = i;
    }
    flush();
    return pathOf(px, py);
  };
  return (
    <Svg width={width} height={height}>
      {[0, 0.25, 0.5, 0.75, 1].map((q) => {
        const v = lo + q * (hi - lo);
        const zero = offset != null && q === 0.5;
        return (
          <G key={q}>
            <Line x1={L} x2={width} y1={Y(v)} y2={Y(v)} stroke={zero ? C.dim : C.grid} strokeWidth={1} />
            {q !== 0.25 && q !== 0.75 && (
              <SvgText x={L - 4} y={Y(v) + 4} fill={zero ? C.accentText : C.dim} fontSize={10} textAnchor="end">
                {offset != null && v > 0.0001 ? '+' : ''}{axisLabel(v, hi - lo, decimalComma)}
              </SvgText>
            )}
          </G>
        );
      })}
      {ticks.map((k) => {
        const x = R - (k / span) * (R - L);
        return (
          <G key={`t${k}`}>
            {k > 0 && <Line x1={x} x2={x} y1={top} y2={bot} stroke={C.grid} strokeWidth={1} />}
            {/* oznaka tik ob levem robu bi prekrila enoto µT */}
            {x > L + 12 && <SvgText x={x} y={height - 3} fill={C.dim} fontSize={9} textAnchor={k === 0 ? 'end' : 'middle'}>{k === 0 ? '0 s' : `−${k}`}</SvgText>}
          </G>
        );
      })}
      {/* enota navpične osi levo spodaj (vrednosti senzorja so v µT) */}
      <SvgText x={L - 4} y={height - 3} fill={C.dim} fontSize={9} textAnchor="end">[µT]</SvgText>
      {axes.map((a) => (
        <Path key={a} d={pathFor(a)} stroke={liveColor(a)} strokeWidth={a === 'a' ? 1.6 : 1.2} fill="none" />
      ))}
      {bands.map((b) => [-1, 1].map((q) => {
        const v = b.mid + q * b.half;
        return v > lo && v < hi
          ? <Line key={`b${b.a}${q}`} x1={L} x2={R} y1={Y(v)} y2={Y(v)} stroke={C.text} strokeWidth={1.3} strokeDasharray="5,4" />
          : null;
      }))}
    </Svg>
  );
}

/**
 * Delež periode (0..1) naraščajočega prehoda skozi 0, ki je najbližji začetku.
 * Oblika je poravnana na osnovni harmonik; s tem zamikom se izris začne pri 0.
 */
export function zeroShift(w: number[]): number {
  const n = w.length;
  let best = 0, bestDist = Infinity;
  for (let i = 0; i < n; i++) {
    const a = w[i], b = w[(i + 1) % n];
    if (a <= 0 && b > 0) {
      const pos = (i + -a / (b - a)) / n; // 0..1
      const dist = Math.min(pos, 1 - pos);
      if (dist < bestDist) { bestDist = dist; best = pos; }
    }
  }
  return bestDist === Infinity ? 0 : best;
}

/** Oblika, zamaknjena za delež periode (linearna interpolacija). */
function rotate(w: number[], shift: number): number[] {
  const n = w.length;
  if (!shift) return w;
  return w.map((_, i) => {
    const x = (((i / n + shift) % 1) + 1) % 1 * n;
    const k = Math.floor(x), f = x - k;
    return w[k % n] * (1 - f) + w[(k + 1) % n] * f;
  });
}

/** Obseg vertikalne osi, ki bi ga graf oblike izbral samodejno. */
export function waveformRange(waveform: number[], points?: { value: number }[]): number {
  let m = 0;
  for (const v of waveform) m = Math.max(m, Math.abs(v));
  if (points) for (const q of points) m = Math.max(m, Math.abs(q.value) * 0.85);
  return niceMax(m * 1.05);
}

/** Ena perioda: izmerjeni vzorci (pike) in izračunana oblika (črta). */
export function WaveformPlot({
  series: seriesIn, points: pointsIn, yMax, shiftFrom, width, height, frequency, decimalComma = true, stream: streamIn,
}: {
  /** tekoči izris: najnovejši vzorci (age 0 = najnovejši, 1 = najstarejši) */
  stream?: { phase: number; value: number; age: number }[];
  series: { waveform: number[]; color: string; width?: number; dash?: string }[];
  points?: { phase: number; value: number }[];
  width: number;
  height: number;
  /** Hz; če je podana, je spodaj časovna os v ms */
  frequency?: number;
  decimalComma?: boolean;
  /** zaklenjena vertikalna os (±yMax); brez nje se prilagaja podatkom */
  yMax?: number;
  /** če je podan, se vse krivulje zamaknejo enako kot krivulja s tem indeksom */
  shiftFrom?: number;
}) {
  const own = seriesIn.map((x) => zeroShift(x.waveform));
  const shifts = shiftFrom != null ? own.map(() => own[shiftFrom] ?? 0) : own;
  const series = seriesIn.map((x, k) => ({ ...x, waveform: rotate(x.waveform, shifts[k]) }));
  const sh0 = shifts[shiftFrom ?? 0] ?? 0;
  const points = pointsIn?.map((q) => ({ phase: (((q.phase - sh0) % 1) + 1) % 1, value: q.value }));
  const stream = streamIn?.map((q) => ({ ...q, phase: (((q.phase - sh0) % 1) + 1) % 1 }));
  let m = 0;
  for (const s of series) for (const v of s.waveform) m = Math.max(m, Math.abs(v));
  if (points) for (const p of points) m = Math.max(m, Math.abs(p.value) * 0.85);
  const max = yMax ?? niceMax(m * 1.05);
  const showTime = !!frequency && frequency > 0;
  // stopinje zgoraj, čas spodaj
  const L = 44, T = 16, B = showTime ? 18 : 4;
  const W = width - L - 6, H = height - T - B;
  const X = (ph: number) => L + ph * W;
  const Y = (v: number) => T + (1 - (Math.max(-max, Math.min(max, v)) + max) / (2 * max)) * H;
  const periodMs = showTime ? 1000 / (frequency as number) : 0;
  const msDec = periodMs < 5 ? 2 : periodMs < 50 ? 1 : 0;
  const msLabel = (ph: number) => {
    const s = (ph * periodMs).toFixed(ph === 0 ? 0 : msDec);
    return decimalComma ? s.replace('.', ',') : s;
  };
  const anchor = (d: number) => (d === 0 ? 'start' : d === 360 ? 'end' : 'middle');
  // oznake v µT: do 3 mestna števila brez odvečnih ničel (tudi pri šibkem polju, npr. 0,25)
  const yLabel = (v: number) => {
    const t = v === 0 ? '0' : String(Number(v.toPrecision(3)));
    return decimalComma ? t.replace('.', ',') : t;
  };
  return (
    <Svg width={width} height={height}>
      {[-1, -0.5, 0, 0.5, 1].map((q) => (
        <G key={q}>
          <Line x1={L} x2={L + W} y1={Y(q * max)} y2={Y(q * max)} stroke={q === 0 ? C.dim : C.grid} strokeWidth={1} />
          <SvgText x={L - 4} y={Y(q * max) + 4} fill={C.dim} fontSize={10} textAnchor="end">{yLabel(q * max)}</SvgText>
        </G>
      ))}
      {/* enota navpične osi levo zgoraj (kot [ms] spodaj) */}
      <SvgText x={L - 4} y={T - 5} fill={C.dim} fontSize={10} textAnchor="end">[µT]</SvgText>
      {[0, 90, 180, 270, 360].map((d) => (
        <G key={d}>
          <Line x1={X(d / 360)} x2={X(d / 360)} y1={T} y2={T + H} stroke={C.grid} strokeWidth={1} />
          <SvgText x={X(d / 360)} y={T - 5} fill={C.dim} fontSize={10} textAnchor={anchor(d)}>{`${d}°`}</SvgText>
          {showTime && (
            <SvgText x={X(d / 360)} y={height - 4} fill={C.dim} fontSize={10} textAnchor={anchor(d)}>
              {msLabel(d / 360)}
            </SvgText>
          )}
        </G>
      ))}
      {/* enota časovne osi levo pred 0 */}
      {showTime && (
        <SvgText x={L - 4} y={height - 4} fill={C.dim} fontSize={10} textAnchor="end">[ms]</SvgText>
      )}
      {points?.map((p, i) => (
        <Circle key={i} cx={X(p.phase)} cy={Y(p.value)} r={1.3} fill={C.faded} />
      ))}
      {series.map((s, k) => {
        const n = s.waveform.length;
        const xs = [...s.waveform.map((_, i) => X(i / n)), X(1)];
        const ys = [...s.waveform.map((v) => Y(v)), Y(s.waveform[0])];
        return <Path key={k} d={pathOf(xs, ys)} stroke={s.color} strokeWidth={s.width ?? 2} strokeDasharray={s.dash} fill="none" />;
      })}
      {stream?.map((p, i) => (
        <Circle key={`s${i}`} cx={X(p.phase)} cy={Y(p.value)} r={p.age < 0.1 ? 3.2 : 2.2} fill={p.age < 0.1 ? C.text : C.accentText} opacity={1 - 0.85 * p.age} />
      ))}
    </Svg>
  );
}

/**
 * Poševne črte znotraj pravokotnika (šrafura). Izračunane neposredno,
 * ker SVG vzorci (Pattern) na iOS niso zanesljivo prikazani.
 */
function hatchLines(x0: number, y0: number, w: number, h: number, gap = 3.2): number[][] {
  const out: number[][] = [];
  // črte x + y = c, od levega spodnjega proti desnemu zgornjemu kotu
  for (let c = x0 + y0 + gap / 2; c < x0 + w + y0 + h; c += gap) {
    const xa = Math.max(x0, c - (y0 + h));
    const xb = Math.min(x0 + w, c - y0);
    if (xb - xa > 0.3) out.push([xa, c - xa, xb, c - xb]);
  }
  return out;
}

/** Stolpci harmonikov 2..H v % osnovnega. bg: ozadje istega harmonika (v % osnovnega harmonika meritve). */
export function HarmonicBars({ harmonics, width, height, count, scale = 'lin', decimalComma = true, bg }: { harmonics: Harmonic[]; width: number; height: number; count?: number; scale?: YScale; decimalComma?: boolean; bg?: Map<number, number> }) {
  // os X ima vedno mesta za harmonike 2..count, tudi če jih je izračunanih manj
  const top = count ?? Math.max(2, ...harmonics.map((h) => h.n));
  const hs = harmonics.filter((h) => h.n >= 2 && h.n <= top);
  if (!hs.length) return null;
  const pmax = Math.max(...hs.map((h) => Math.max(h.pct, bg?.get(h.n) ?? 0)), 0.1);
  const sc = scaleOf(pmax, scale, 3, niceMax(Math.max(5, pmax) * 1.05));
  const L = 40, B = 18;
  const W = width - L - 4, H = height - B - 6;
  const slots = top - 1;
  const bw = W / slots;
  const labels: number[] = [];
  for (let n = 3; n <= top; n += 2) labels.push(n);
  const Y = (v: number) => 6 + (1 - sc.f(v)) * H;
  const labelEvery = bw < 9 ? 4 : bw < 14 ? 2 : 1;
  return (
    <Svg width={width} height={height}>
      {sc.ticks.map((v) => (
        <G key={v}>
          <Line x1={L} x2={L + W} y1={Y(v)} y2={Y(v)} stroke={C.grid} strokeWidth={1} />
          <SvgText x={L - 4} y={Y(v) + 4} fill={C.dim} fontSize={10} textAnchor="end">{`${tickLabel(v, decimalComma)}%`}</SvgText>
        </G>
      ))}
      {labels.filter((n) => ((n - 3) / 2) % labelEvery === 0).map((n) => (
        <SvgText key={`l${n}`} x={L + (n - 2) * bw + bw / 2} y={height - 4} fill={C.dim} fontSize={9} textAnchor="middle">{n}</SvgText>
      ))}
      {hs.map((h) => {
        const x = L + (h.n - 2) * bw;
        const color = h.n % 2 ? C.odd : C.even;
        const bx = x + bw * 0.15, by = Y(h.pct), bwid = Math.max(1, bw * 0.7), bh = Math.max(0.5, 6 + H - Y(h.pct));
        return (
          <G key={h.n} opacity={h.significant ? 1 : 0.35}>
            <Rect x={bx} y={by} width={bwid} height={bh} fill={color} />
            {h.n % 3 === 0 && hatchLines(bx, by, bwid, bh).map((d, k) => (
              <Line key={k} x1={d[0]} y1={d[1]} x2={d[2]} y2={d[3]} stroke={C.bg} strokeWidth={1.3} />
            ))}
          </G>
        );
      })}
      {bg && hs.map((h) => {
        const v = bg.get(h.n);
        if (!v) return null;
        const x = L + (h.n - 2) * bw;
        return (
          <G key={`b${h.n}`}>
            <Line x1={x} x2={x + bw} y1={Y(v)} y2={Y(v)} stroke={C.card} strokeWidth={4} />
            <Line x1={x} x2={x + bw} y1={Y(v)} y2={Y(v)} stroke={C.text} strokeWidth={1.8} />
          </G>
        );
      })}
    </Svg>
  );
}

export type TrendPoint = { t: number; thd: number; rms: number };

/** Trend sprotne meritve: RMS (levo, rumeno) in THD (desno, modro). */
export function TrendPlot({ data, width, height, decimalComma = true, scale = 'lin', bgRms }: { data: TrendPoint[]; width: number; height: number; decimalComma?: boolean; scale?: YScale; /** raven posnetega ozadja (µT RMS) */ bgRms?: number }) {
  if (data.length < 2) return <Svg width={width} height={height} />;
  const L = 34, R = 40, T = 6, B = 16;
  const W = width - L - R, H = height - T - B;
  const t1 = data[data.length - 1].t;
  const t0 = Math.min(data[0].t, t1 - 10);
  const thdMaxV = Math.max(...data.map((d) => d.thd), 0.1);
  const rmsMaxV = Math.max(...data.map((d) => d.rms), bgRms ?? 0, 0.01);
  const scT = scaleOf(thdMaxV, scale, 3, niceMax(Math.max(5, thdMaxV) * 1.1));
  const scR = scaleOf(rmsMaxV, scale, 3, niceMax(Math.max(1, rmsMaxV) * 1.1));
  const X = (tt: number) => L + ((tt - t0) / (t1 - t0)) * W;
  const Yt = (v: number) => T + (1 - scT.f(v)) * H;
  const Yr = (v: number) => T + (1 - scR.f(v)) * H;
  const span = t1 - t0;
  const ticks = [0, 0.5, 1].map((q) => t0 + q * span);
  return (
    <Svg width={width} height={height}>
      {scR.ticks.map((v, i) => (
        <G key={i}>
          <Line x1={L} x2={L + W} y1={Yr(v)} y2={Yr(v)} stroke={C.grid} strokeWidth={1} />
          <SvgText x={L - 4} y={Yr(v) + 4} fill={C.accentText} fontSize={10} textAnchor="end">{tickLabel(v, decimalComma)}</SvgText>
          <SvgText x={L + W + 4} y={Yt(scT.ticks[i]) + 4} fill={C.z} fontSize={10} textAnchor="start">{tickLabel(scT.ticks[i], decimalComma)}</SvgText>
        </G>
      ))}
      {ticks.map((tt, i) => (
        <SvgText key={i} x={X(tt)} y={height - 3} fill={C.dim} fontSize={10} textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
          {i === 2 ? '0 s' : `−${Math.round(t1 - tt)} s`}
        </SvgText>
      ))}
      <Path d={pathOf(data.map((d) => X(d.t)), data.map((d) => Yt(d.thd)))} stroke={C.z} strokeWidth={1.6} fill="none" />
      <Path d={pathOf(data.map((d) => X(d.t)), data.map((d) => Yr(d.rms)))} stroke={C.accentText} strokeWidth={2} fill="none" />
      {bgRms != null && <Line x1={L} x2={L + W} y1={Yr(bgRms)} y2={Yr(bgRms)} stroke={C.text} strokeWidth={1.3} strokeDasharray="5,4" />}
    </Svg>
  );
}

/** one moment on the railway graph: currents in amperes (signed, positive = to the left) */
export interface RailPlotPoint { t: number; wire: number; rail: number; gap?: boolean; /** the phone was moved: drawn faintly, without a say in the scale */ faint?: boolean }

/**
 * Currents beside a railway: contact wire and rails on one ampere axis with zero in the middle, or at the
 * bottom for alternating current (rms), which has no direction.
 * bands: times when a train was beside the phone or the phone was moved (the values there are not currents);
 * minHalf: smallest half range, so that sensor drift does not look like a current.
 */
export function RailPlot({ data, end, bands, seconds, minHalf, rms = false, width, height, decimalComma = true }: {
  /** end: time of the newest sample (the line may stop earlier) */
  data: RailPlotPoint[]; end: number; bands: [number, number][]; seconds: number; minHalf: number; rms?: boolean; width: number; height: number; decimalComma?: boolean;
}) {
  if (data.length < 2) {
    return <Svg width={width} height={height}><Rect x={0} y={0} width={width} height={height} fill="none" stroke={C.grid} /></Svg>;
  }
  const L = 44, R = width - 4, top = 4, bot = height - 16;
  const t1 = Math.max(end, data[data.length - 1].t);
  const span = Math.min(seconds, Math.max(30, t1 - data[0].t));
  const t0 = t1 - span;
  const pts = data.filter((p) => p.t >= t0);
  let m = minHalf;
  const sure = pts.filter((p) => !p.faint);
  for (const p of sure.length ? sure : pts) m = Math.max(m, Math.abs(p.wire), Math.abs(p.rail));
  const max = niceMax(m * 1.05), min = rms ? 0 : -max;
  const X = (t: number) => L + ((t - t0) / span) * (R - L);
  const Y = (v: number) => top + ((max - v) / (max - min)) * (bot - top);
  // many points per pixel column: draw only the smallest and the largest value of the column
  const cols = Math.max(1, Math.round(R - L));
  const pathFor = (k: 'wire' | 'rail', faint: boolean) => {
    let d = '', pen = 'M';
    const add = (p: RailPlotPoint) => { d += `${pen}${X(p.t).toFixed(1)},${Y(p[k]).toFixed(1)}`; pen = 'L'; };
    for (let i = 0; i < pts.length;) {
      if (!!pts[i].faint !== faint) { pen = 'M'; i++; continue; }
      if (pts[i].gap) pen = 'M';
      const c = Math.floor(((pts[i].t - t0) / span) * cols);
      let lo = i, hi = i, j = i + 1;
      for (; j < pts.length && !pts[j].gap && !!pts[j].faint === faint && Math.floor(((pts[j].t - t0) / span) * cols) === c; j++) {
        if (pts[j][k] < pts[lo][k]) lo = j;
        if (pts[j][k] > pts[hi][k]) hi = j;
      }
      add(pts[Math.min(lo, hi)]);
      if (lo !== hi) add(pts[Math.max(lo, hi)]);
      i = j;
    }
    return d;
  };
  const step = [10, 30, 60, 120, 300].find((s) => span / s <= 4) ?? 300;
  const ticks: number[] = [];
  for (let k = 0; k * step <= span + 1e-6; k++) ticks.push(k * step);
  return (
    <Svg width={width} height={height}>
      {bands.filter(([a, b]) => b > t0 && a < t1).map(([a, b]) => (
        <Rect key={a} x={X(Math.max(a, t0))} y={top} width={Math.max(2, X(Math.min(b, t1)) - X(Math.max(a, t0)))} height={bot - top} fill={C.dim} fillOpacity={0.18} />
      ))}
      {[0, 1, 2, 3, 4].map((i) => max - ((max - min) * i) / 4).map((v, i) => (
        <G key={i}>
          <Line x1={L} x2={width} y1={Y(v)} y2={Y(v)} stroke={v === 0 ? C.dim : C.grid} strokeWidth={1} />
          {i % 2 === 0 && <SvgText x={L - 4} y={Y(v) + 4} fill={C.dim} fontSize={10} textAnchor="end">{tickLabel(Math.abs(v), decimalComma)}</SvgText>}
        </G>
      ))}
      {!rms && <SvgText x={L + 4} y={top + 11} fill={C.dim} fontSize={10}>←</SvgText>}
      {!rms && <SvgText x={L + 4} y={bot - 4} fill={C.dim} fontSize={10}>→</SvgText>}
      {ticks.map((k) => (
        <G key={`t${k}`}>
          {k > 0 && <Line x1={X(t1 - k)} x2={X(t1 - k)} y1={top} y2={bot} stroke={C.grid} strokeWidth={1} />}
          {X(t1 - k) > L + 16 && (
            <SvgText x={X(t1 - k)} y={height - 3} fill={C.dim} fontSize={9} textAnchor={k === 0 ? 'end' : 'middle'}>
              {k === 0 ? '0 s' : step >= 60 ? `−${k / 60} min` : `−${k} s`}
            </SvgText>
          )}
        </G>
      ))}
      <SvgText x={L - 4} y={height - 3} fill={C.dim} fontSize={9} textAnchor="end">[A]</SvgText>
      <Defs><ClipPath id="railArea"><Rect x={L} y={top} width={R - L} height={bot - top} /></ClipPath></Defs>
      <G clipPath="url(#railArea)" opacity={0.5}>
        <Path d={pathFor('rail', true)} stroke={C.z} strokeWidth={1.6} fill="none" />
        <Path d={pathFor('wire', true)} stroke={C.accentText} strokeWidth={2} fill="none" />
      </G>
      <Path d={pathFor('rail', false)} stroke={C.z} strokeWidth={1.6} fill="none" />
      <Path d={pathFor('wire', false)} stroke={C.accentText} strokeWidth={2} fill="none" />
    </Svg>
  );
}

/**
 * Cross-section of a three-phase line with the phone, to scale: overhead conductors above the phone or a cable
 * below it. points: conductors as seen from the phone, [horizontal, up] in metres.
 */
export function LineSketch({ points, distance, height, phone, width }: {
  points: [number, number][]; /** labels of the two dimensions */ distance: string; height: string; phone: string; width: number;
}) {
  const h = 150, below = points[0][1] < 0;
  const cx = points.reduce((s, p) => s + p[0], 0) / 3, cz = points.reduce((s, p) => s + p[1], 0) / 3;
  const near = below ? cz : Math.min(...points.map((p) => p[1]));
  const wide = Math.max(1, cx, ...points.map((p) => p[0])) - Math.min(0, ...points.map((p) => p[0]));
  const tall = Math.max(...points.map((p) => Math.abs(p[1])));
  const k = Math.min((width - 130) / wide, (h - 48) / tall);
  // close conductors are drawn apart, otherwise a cable would be a single dot
  const gap = Math.min(...[[0, 1], [1, 2], [0, 2]].map(([a, b]) => Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1])));
  const spread = Math.max(k, 13 / gap);
  const px = width / 2 - (k * (wide + 2 * Math.min(0, ...points.map((p) => p[0])))) / 2, py = below ? 34 : h - 26;
  const X = (x: number) => px + k * cx + spread * (x - cx), Y = (z: number) => py - k * near - spread * (z - near);
  const ground = below ? py + 7 : h - 8, mx = px + k * cx, my = py - k * near;
  return (
    <Svg width={width} height={h}>
      <Line x1={0} x2={width} y1={ground} y2={ground} stroke={C.dim} strokeWidth={1.5} />
      <Rect x={px - 11} y={py - 3} width={22} height={6} rx={2} fill={C.text} />
      <SvgText x={px - 16} y={py + 4} fill={C.dim} fontSize={11} textAnchor="end">{phone}</SvgText>
      {mx - px > 14 && <Line x1={px + 14} x2={mx} y1={py} y2={py} stroke={C.dim} strokeWidth={1.2} strokeDasharray="4,3" />}
      {mx - px > 14 && <SvgText x={(px + 14 + mx) / 2} y={py - 5} fill={C.text} fontSize={11} textAnchor="middle">{distance}</SvgText>}
      <Line x1={mx} x2={mx} y1={below ? py + 5 : py} y2={below ? my - 10 : my + 6} stroke={C.dim} strokeWidth={1.2} strokeDasharray="4,3" />
      <SvgText x={mx + 7} y={(py + my) / 2 + (below ? 6 : 4)} fill={C.text} fontSize={11}>{height}</SvgText>
      {points.map(([x, z], i) => <Circle key={i} cx={X(x)} cy={Y(z)} r={5.5} fill={C.phases[i]} />)}
    </Svg>
  );
}

/** small sign for the placement of the phone: phone on the left, track on the right */
export function RailPlacementIcon({ color }: { color: string }) {
  return (
    <Svg width={26} height={20}>
      <Rect x={1.5} y={3} width={8} height={14} rx={1.8} fill="none" stroke={color} strokeWidth={1.6} />
      {[3.5, 8, 12.5, 17].map((y) => <Line key={y} x1={14} x2={25} y1={y} y2={y} stroke={color} strokeWidth={1.4} />)}
      {[16.5, 22.5].map((x) => <Line key={x} x1={x} x2={x} y1={0.5} y2={19.5} stroke={color} strokeWidth={1.6} />)}
    </Svg>
  );
}

/** Top view of how the phone lies beside the track: right edge towards the rails. */
export function RailPlacement({ width, phone, track, distance }: { width: number; phone: string; track: string; distance: string }) {
  const h = 118, px = Math.round(width * 0.2), tx = Math.round(width * 0.74), g = 17;
  return (
    <Svg width={width} height={h}>
      {Array.from({ length: 8 }, (_, i) => <Line key={i} x1={tx - g - 9} x2={tx + g + 9} y1={6 + i * 14} y2={6 + i * 14} stroke={C.faded} strokeWidth={4} />)}
      {[-g, g].map((q) => <Line key={q} x1={tx + q} x2={tx + q} y1={0} y2={104} stroke={C.text} strokeWidth={2.5} />)}
      <Rect x={px - 17} y={18} width={34} height={68} rx={6} fill={C.segBg} stroke={C.dim} strokeWidth={1.5} />
      <Line x1={px - 5} x2={px + 5} y1={24} y2={24} stroke={C.dim} strokeWidth={2} />
      <Line x1={px + 17} x2={px + 17} y1={24} y2={80} stroke={C.accentText} strokeWidth={4} />
      <Line x1={px + 24} x2={tx} y1={52} y2={52} stroke={C.accentText} strokeWidth={1.5} strokeDasharray="5,4" />
      <Path d={`M${tx - 7},47L${tx},52L${tx - 7},57`} stroke={C.accentText} strokeWidth={1.5} fill="none" />
      <SvgText x={(px + 24 + tx - g - 9) / 2} y={45} fill={C.accentText} fontSize={11} textAnchor="middle">{distance}</SvgText>
      <SvgText x={px} y={h - 4} fill={C.dim} fontSize={11} textAnchor="middle">{phone}</SvgText>
      <SvgText x={tx} y={h - 2} fill={C.dim} fontSize={11} textAnchor="middle">{track}</SvgText>
    </Svg>
  );
}

/**
 * Spekter vidnih frekvenc (logaritemska os amplitude) z oznakami,
 * kje se vidijo harmoniki (lihi/sodi barvno, številka nad oznako).
 */
export function SpectrumPlot({ freq, amp, fsHalf, marks, width, height, decimalComma = true, bgAmp, scale = 'log' }: {
  freq: number[]; amp: number[]; fsHalf: number; marks: { n: number; f: number }[];
  width: number; height: number; decimalComma?: boolean;
  /** spekter ozadja na isti frekvenčni mreži (NaN = ni podatka) */
  bgAmp?: number[];
  scale?: YScale;
}) {
  const L = 40, R = 6, T = 16, B = 16;
  const W = width - L - R, H = height - T - B;
  const mx = Math.max(...amp, 1e-3);
  const sc = scaleOf(mx, scale, 4, niceMax(mx * 1.05));
  const X = (f: number) => L + (f / fsHalf) * W;
  const Y = (a: number) => T + (1 - sc.f(a)) * H;
  const lab = (v: number) => tickLabel(v, decimalComma);
  const decades = sc.ticks;
  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((q) => q * fsHalf);
  // oznake harmonikov; številke le, kjer je dovolj prostora
  const shown: { n: number; f: number; x: number; label: boolean }[] = [];
  const sorted = [...marks].sort((p, q) => p.f - q.f);
  for (let i = 0, lastX = -99; i < sorted.length; i++) {
    const x = X(sorted[i].f);
    const label = sorted[i].n <= 15 && x - lastX > 13;
    if (label) lastX = x;
    shown.push({ ...sorted[i], x, label });
  }
  const xs = freq.map(X), ys = amp.map(Y);
  const area = `M${xs[0]},${T + H} ` + xs.map((x, i) => `L${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ') + ` L${xs[xs.length - 1]},${T + H} Z`;
  return (
    <Svg width={width} height={height}>
      {decades.map((d, k) => (
        <G key={k}>
          <Line x1={L} x2={L + W} y1={Y(d)} y2={Y(d)} stroke={C.grid} strokeWidth={1} />
          <SvgText x={L - 4} y={Y(d) + 4} fill={C.dim} fontSize={10} textAnchor="end">{lab(d)}</SvgText>
        </G>
      ))}
      {xTicks.map((f, i) => (
        <SvgText key={i} x={X(f)} y={height - 3} fill={C.dim} fontSize={10} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}>
          {i === 0 ? '0' : (decimalComma ? f.toFixed(0).replace('.', ',') : f.toFixed(0))}
        </SvgText>
      ))}
      {/* enota levo pred 0 */}
      <SvgText x={L - 4} y={height - 3} fill={C.dim} fontSize={10} textAnchor="end">[Hz]</SvgText>
      {shown.map((m) => (
        <G key={m.n}>
          <Line x1={m.x} x2={m.x} y1={T} y2={T + H} stroke={m.n % 2 ? C.odd : C.even} strokeWidth={1} opacity={0.35} />
          {m.label && <SvgText x={m.x} y={T - 4} fill={m.n % 2 ? C.odd : C.even} fontSize={9} textAnchor="middle">{m.n}</SvgText>}
        </G>
      ))}
      <Path d={area} fill={C.accentText} opacity={0.15} />
      <Path d={pathOf(xs, ys)} stroke={C.accentText} strokeWidth={1.3} fill="none" />
      {bgAmp && (() => {
        const bx: number[] = [], by: number[] = [];
        bgAmp.forEach((a, i) => { if (Number.isFinite(a)) { bx.push(xs[i]); by.push(Y(a)); } });
        return bx.length > 1 ? <Path d={pathOf(bx, by)} stroke={C.text} strokeWidth={1.2} strokeDasharray="4,3" fill="none" opacity={0.7} /> : null;
      })()}
    </Svg>
  );
}
