// 3D heatmap: kje v prostoru polja je konica vektorja največ časa.
// Senzor vzorči enakomerno v času, zato je število vzorcev v celici sorazmerno s časom.

import type { V3 } from './view3d';

export interface Heat {
  n: number;
  /** središča celic (x, y, z v enotah dolžine osi) */
  pos: Float32Array;
  /** gostota 0..1 (1 = najbolj pogosto mesto; korenska lestvica, da se vidijo tudi hitri prehodi) */
  val: Float32Array;
  /** velikost celice */
  cell: number;
}

const HALF = 1.1; // območje ±HALF v enotah osi

/** Vsak vzorec se razprši na sosednje celice (Gauss), prazne celice se izpustijo. */
export function heatVoxels(points: V3[], max: number, grid = 54): Heat {
  const cell = (2 * HALF) / grid;
  const g2 = grid * grid;
  const acc = new Map<number, number>();
  const R = 2, w = [0, 0, 0, 0, 0], wy = [0, 0, 0, 0, 0], wz = [0, 0, 0, 0, 0];
  const S2 = 2 * 0.85 * 0.85; // širina Gaussa: 0,85 celice
  for (const p of points) {
    const fx = (p[0] / max + HALF) / cell - 0.5, fy = (p[1] / max + HALF) / cell - 0.5, fz = (p[2] / max + HALF) / cell - 0.5;
    const ix = Math.round(fx), iy = Math.round(fy), iz = Math.round(fz);
    if (!(ix >= 0 && ix < grid && iy >= 0 && iy < grid && iz >= 0 && iz < grid)) continue;
    for (let k = -R; k <= R; k++) {
      w[k + R] = Math.exp(-((ix + k - fx) ** 2) / S2);
      wy[k + R] = Math.exp(-((iy + k - fy) ** 2) / S2);
      wz[k + R] = Math.exp(-((iz + k - fz) ** 2) / S2);
    }
    for (let c = -R; c <= R; c++) {
      const z = iz + c;
      if (z < 0 || z >= grid) continue;
      for (let b = -R; b <= R; b++) {
        const y = iy + b, wbc = wy[b + R] * wz[c + R];
        if (y < 0 || y >= grid || wbc < 0.02) continue;
        for (let a = -R; a <= R; a++) {
          const x = ix + a, v = wbc * w[a + R];
          if (x < 0 || x >= grid || v < 0.02) continue;
          const key = z * g2 + y * grid + x;
          acc.set(key, (acc.get(key) ?? 0) + v);
        }
      }
    }
  }
  let top = 0;
  acc.forEach((v) => { if (v > top) top = v; });
  const pos: number[] = [], val: number[] = [];
  acc.forEach((v, key) => {
    const u = Math.sqrt(v / top);
    if (u < 0.06) return;
    const x = key % grid, y = Math.floor(key / grid) % grid, z = Math.floor(key / g2);
    pos.push((x + 0.5) * cell - HALF, (y + 0.5) * cell - HALF, (z + 0.5) * cell - HALF);
    val.push(u);
  });
  return { n: val.length, pos: Float32Array.from(pos), val: Float32Array.from(val), cell };
}

/**
 * Vrstni red risanja od najbolj oddaljene do najbližje celice (prosojnost zahteva ta red).
 * Razvrstitev v predale: čas narašča linearno s številom celic.
 */
export function backToFront(h: Heat, dir: V3, out: Uint16Array, bins = 256): void {
  const { n, pos } = h;
  const lim = Math.sqrt(3) * HALF, k = bins / (2 * lim);
  const count = new Uint32Array(bins + 1);
  const bin = new Uint16Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const d = pos[j] * dir[0] + pos[j + 1] * dir[1] + pos[j + 2] * dir[2];
    const b = Math.max(0, Math.min(bins - 1, Math.floor((d + lim) * k)));
    bin[i] = b;
    count[b + 1]++;
  }
  for (let b = 0; b < bins; b++) count[b + 1] += count[b];
  for (let i = 0; i < n; i++) out[count[bin[i]]++] = i;
}

/** Barve heatmapa, od redko do pogosto (svetlost se spreminja enosmerno). */
export const HEAT_DARK: [number, number, number][] = [[96, 22, 18], [178, 44, 16], [240, 112, 20], [255, 190, 60], [255, 246, 208]];
export const HEAT_LIGHT: [number, number, number][] = [[255, 214, 120], [250, 160, 40], [222, 84, 16], [160, 28, 20], [84, 8, 22]];

export function heatColor(ramp: [number, number, number][], v: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, v)) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(x)), f = x - i;
  return [0, 1, 2].map((k) => ramp[i][k] + f * (ramp[i + 1][k] - ramp[i][k])) as [number, number, number];
}
