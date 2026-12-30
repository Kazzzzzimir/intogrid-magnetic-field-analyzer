// Geometrija vrtljivega 3D prikaza polja (brez knjižnic): osi telefona → zaslon.
// Osi telefona: x desno, y proti vrhu telefona, z iz zaslona proti uporabniku.

export type V3 = [number, number, number];
/** pogled: yaw = zasuk okrog dolge osi telefona, pitch = nagib (pozitivno: gledamo od zgoraj), rad */
export interface View3 { yaw: number; pitch: number }

export type ViewName = 'iso' | 'front' | 'side' | 'top';
export const VIEWS: Record<ViewName, View3> = {
  iso: { yaw: -0.35, pitch: 0.35 },
  front: { yaw: 0, pitch: 0 },
  side: { yaw: -Math.PI / 2, pitch: 0 },
  top: { yaw: 0, pitch: Math.PI / 2 },
};

/** v osi pogleda: [desno, gor, proti gledalcu] */
export function rotateToView(p: V3, v: View3): V3 {
  const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
  const x = p[0] * cy + p[2] * sy;
  const z = p[2] * cy - p[0] * sy;
  return [x, p[1] * cp - z * sp, p[1] * sp + z * cp];
}

/** nov pogled po potegu prsta za dx, dy točk zaslona: predmet sledi prstu */
export function dragView(v: View3, dx: number, dy: number, radPerPx = 0.01): View3 {
  const h = Math.PI / 2;
  let yaw = v.yaw + dx * radPerPx;
  yaw -= 2 * Math.PI * Math.round(yaw / (2 * Math.PI));
  return { yaw, pitch: Math.max(-h, Math.min(h, v.pitch + dy * radPerPx)) };
}

/** ali gledamo zaslon telefona (sicer hrbet) */
export const seesFront = (v: View3) => Math.cos(v.yaw) * Math.cos(v.pitch) >= 0;

/** konveksna ovojnica točk [x, y] (obris telefona z debelino) */
export function hull(pts: [number, number][]): [number, number][] {
  const s = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (s.length < 3) return s;
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of list) {
      while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(s), ...half(s.reverse())];
}

// --- telefon (v enotah dolžine osi): polovična širina, višina, debelina
export const PW = 0.31, PH = 0.63, PD = 0.035;

/** zaobljen pravokotnik v ravnini z (nasprotno urnemu kazalcu, gledano s +z) */
export function roundRect(cx: number, cy: number, hw: number, hh: number, r: number, z: number): V3[] {
  const out: V3[] = [];
  const corners: [number, number, number][] = [[cx + hw - r, cy + hh - r, 0], [cx - hw + r, cy + hh - r, 1], [cx - hw + r, cy - hh + r, 2], [cx + hw - r, cy - hh + r, 3]];
  for (const [x, y, q] of corners) for (let k = 0; k <= 5; k++) {
    const a = ((q + k / 5) * Math.PI) / 2;
    out.push([x + r * Math.cos(a), y + r * Math.sin(a), z]);
  }
  return out;
}
export const PHONE = {
  front: roundRect(0, 0, PW, PH, 0.09, PD),
  back: roundRect(0, 0, PW, PH, 0.09, -PD),
  screen: roundRect(0, 0, PW - 0.025, PH - 0.025, 0.07, PD),
  notch: roundRect(0, PH - 0.075, 0.08, 0.02, 0.0199, PD),
  camera: roundRect(PW - 0.14, PH - 0.14, 0.1, 0.1, 0.04, -PD),
};

/**
 * Odseki črtkane sklenjene krivulje: črtice so enako dolge ne glede na pogled, majhna krivulja jih ima manj. Prva črtica je na sredini najbolj oddaljene točke, zato se pri polju po premici
 * črtice poti tja in nazaj prekrijejo in črta ostane črtkana.
 */
export function dashedLoop(src: V3[], period = 0.13, steps = 4): [V3, V3][] {
  const n = src.length;
  if (n < 2) return [];
  let far = 0;
  for (let i = 1; i < n; i++) if (Math.hypot(...src[i]) > Math.hypot(...src[far])) far = i;
  const loop = [...src.slice(far), ...src.slice(0, far)];
  const cum = [0];
  for (let i = 0; i < n; i++) {
    const a = loop[i], b = loop[(i + 1) % n];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
  }
  const L = cum[n];
  if (!(L > 0)) return [];
  const dashes = Math.max(6, Math.min(48, Math.round(L / period)));
  let j = 0;
  const at = (x: number): V3 => {
    const s = x < 0 ? x + L : x;
    if (cum[j] > s) j = 0;
    while (j < n - 1 && cum[j + 1] < s) j++;
    const a = loop[j], b = loop[(j + 1) % n], d = cum[j + 1] - cum[j];
    const u = d > 0 ? Math.min(1, Math.max(0, (s - cum[j]) / d)) : 0;
    return [a[0] + u * (b[0] - a[0]), a[1] + u * (b[1] - a[1]), a[2] + u * (b[2] - a[2])];
  };
  const out: [V3, V3][] = [];
  for (let k = 0; k < dashes; k++) {
    let prev = at(((k - 0.3) / dashes) * L);
    for (let q = 1; q <= steps; q++) {
      const p = at(((k - 0.3 + (0.6 * q) / steps) / dashes) * L);
      out.push([prev, p]);
      prev = p;
    }
  }
  return out;
}
