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
