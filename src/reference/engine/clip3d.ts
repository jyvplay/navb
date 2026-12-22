import type { CameraProjection } from './projection3d';

/**
 * Clip a camera-space polygon against the near plane, then project it.
 * Input is interleaved x,y,depth; output is interleaved screen x,y.
 * The caller owns/reuses output, so clipping doesn't allocate per vertex.
 * Unlike clamping depths, crossing edges meet the actual near plane and do
 * not create stretched walls or make an entire partly visible house disappear.
 */
export function clipProjectPolygon(
  camera: Pick<CameraProjection, 'w' | 'focal' | 'centerY'>,
  xyz: ArrayLike<number>,
  near: number,
  output: number[],
): number {
  output.length = 0;
  const count = Math.floor(xyz.length / 3);
  if (count < 3 || !Number.isFinite(near) || near <= 0) return 0;
  const append = (x: number, y: number, z: number) => {
    const scale = camera.focal / z;
    output.push(camera.w * 0.5 + x * scale, camera.centerY - y * scale);
  };
  let px = xyz[(count - 1) * 3], py = xyz[(count - 1) * 3 + 1], pz = xyz[(count - 1) * 3 + 2];
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return 0;
  let previousInside = pz >= near;
  for (let i = 0; i < count; i++) {
    const x = xyz[i * 3], y = xyz[i * 3 + 1], z = xyz[i * 3 + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) { output.length = 0; return 0; }
    const inside = z >= near;
    if (inside !== previousInside) {
      const t = (near - pz) / (z - pz);
      append(px + (x - px) * t, py + (y - py) * t, near);
    }
    if (inside) append(x, y, z);
    px = x; py = y; pz = z; previousInside = inside;
  }
  if (output.length < 6) { output.length = 0; return 0; }
  return output.length / 2;
}
