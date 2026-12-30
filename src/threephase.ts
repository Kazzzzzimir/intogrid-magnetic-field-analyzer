// Current of a three-phase line from its magnetic field.
//
// The fields of the three phases largely cancel out, so the current follows from the field only when the
// positions of the conductors are known. With equally loaded phases the total field (RMS over all axes)
// is proportional to the current and does not depend on how the phone is turned.

import type { Sample } from './analysis';
import { phasorOf } from './railwayac.ts';

export type LineLayout = 'flat' | 'delta' | 'vertical' | 'cable';
export interface LineGeometry {
  layout: LineLayout;
  /** horizontal distance from the phone to the middle of the line (m) */
  distance: number;
  /** lowest conductor above the phone, or depth of the cable below it (m) */
  height: number;
  /** distance between neighbouring conductors (m) */
  spacing: number;
}
export type LinePreset = '0.4' | '20' | '110' | '400' | 'cable';
/** typical dimensions; the user corrects them for the actual line */
export const LINE_PRESETS: Record<LinePreset, LineGeometry> = {
  '0.4': { layout: 'vertical', distance: 3, height: 5, spacing: 0.3 },
  '20': { layout: 'delta', distance: 5, height: 7, spacing: 1.2 },
  '110': { layout: 'delta', distance: 10, height: 10, spacing: 4.5 },
  '400': { layout: 'flat', distance: 10, height: 13, spacing: 9.5 },
  cable: { layout: 'cable', distance: 0, height: 0.8, spacing: 0.04 },
};

/** positions of L1, L2, L3 as seen from the phone: [horizontal, up] (m) */
export function conductors({ layout, distance: d, height: h, spacing: s }: LineGeometry): [number, number][] {
  const rise = (s * Math.sqrt(3)) / 2;
  switch (layout) {
    case 'flat': return [[d - s, h], [d, h], [d + s, h]];
    case 'delta': return [[d - s / 2, h], [d, h + rise], [d + s / 2, h]];
    case 'vertical': return [[d, h + 2 * s], [d, h + s], [d, h]];
    // trefoil: the depth is measured to the middle of the bundle
    case 'cable': return [[d - s / 2, -h - rise / 3], [d, -h + (2 * rise) / 3], [d + s / 2, -h - rise / 3]];
  }
}

/**
 * Field at the phone for 1 A in each phase: total (µT RMS over all axes), and the ratio of the shorter to the
 * longer axis of the ellipse that the field vector draws (0 = it swings on a line, 1 = it goes round).
 */
export function lineField(g: LineGeometry): { perAmp: number; ratio: number } {
  let xr = 0, xi = 0, zr = 0, zi = 0;
  conductors(g).forEach(([dx, dz], i) => {
    const a = (-2 * Math.PI * i) / 3, r2 = Math.max(1e-6, dx * dx + dz * dz), bx = (-0.2 * dz) / r2, bz = (0.2 * dx) / r2;
    xr += bx * Math.cos(a); xi += bx * Math.sin(a); zr += bz * Math.cos(a); zi += bz * Math.sin(a);
  });
  const sum = xr * xr + xi * xi + zr * zr + zi * zi;
  const q = Math.hypot(xr * xr - xi * xi + zr * zr - zi * zi, 2 * (xr * xi + zr * zi));
  return { perAmp: Math.sqrt(sum), ratio: Math.sqrt(Math.max(0, (sum - q) / (sum + q))) };
}

/**
 * Field at the frequency of the line only (µT RMS over all axes). Beside a line the field is often weaker than
 * the noise of the sensor, so the field over all frequencies would show too much. Short pieces are fitted
 * separately, because the frequency of the grid and the position of the phone change slowly.
 */
export function lineFrequencyField(samples: Sample[], f: number): number | null {
  const PIECE = 3;
  let sum = 0, n = 0;
  for (let i = 0; i < samples.length;) {
    let j = i;
    while (j < samples.length && samples[j].t - samples[i].t < PIECE) j++;
    const p = samples[j - 1].t - samples[i].t > 0.8 * PIECE ? phasorOf(samples.slice(i, j), f) : null;
    if (p) { sum += p.reduce((s, v) => s + v * v, 0) / 2; n++; }
    i = j;
  }
  return n ? Math.sqrt(sum / n) : null;
}
