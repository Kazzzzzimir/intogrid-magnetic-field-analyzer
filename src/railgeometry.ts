// Contact wire and rails as seen from a phone beside the track.

/** height of the contact wire above the rails (m) */
export const WIRE_HEIGHT = 5.5;
const HALF_GAUGE = 0.75;

export interface Vec { x: number; y: number; z: number }
/** distance to the track axis (m); height of the phone above the top of the rails (m) */
export interface RailGeometry { distance: number; height: number }

/** field per ampere (µT/A) at the phone: [x, z] of the wire and of the two rails together */
export function coefficients({ distance: d, height }: RailGeometry) {
  const of = (dx: number, dz: number) => { const r2 = dx * dx + dz * dz; return [(-0.2 * dz) / r2, (0.2 * dx) / r2]; };
  const wire = of(d, WIRE_HEIGHT - height);
  const a = of(d - HALF_GAUGE, -height), b = of(d + HALF_GAUGE, -height);
  return { wire, rail: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] };
}
