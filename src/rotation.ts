// Small 3×3 rotation helpers shared by the motion modules.

/** 3×3 matrix, row by row */
export type M3 = Float64Array;

/** rotation by the vector (x, y, z): axis times angle in radians */
export function expRot(x: number, y: number, z: number): M3 {
  const th = Math.hypot(x, y, z);
  const R = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
  if (th < 1e-12) return R;
  const kx = x / th, ky = y / th, kz = z / th;
  const c = Math.cos(th), s = Math.sin(th), v = 1 - c;
  R[0] = c + kx * kx * v; R[1] = kx * ky * v - kz * s; R[2] = kx * kz * v + ky * s;
  R[3] = ky * kx * v + kz * s; R[4] = c + ky * ky * v; R[5] = ky * kz * v - kx * s;
  R[6] = kz * kx * v - ky * s; R[7] = kz * ky * v + kx * s; R[8] = c + kz * kz * v;
  return R;
}

export function mul(A: M3, B: M3): M3 {
  const C = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    C[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j];
  }
  return C;
}
