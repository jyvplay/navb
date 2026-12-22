/** Shared local Web Mercator plane for imagery, road centerlines, and building bases.
 * All layers use this exact coordinate transform; there is no independently fitted satellite plane. */
export const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * 6378137;
const METRES_PER_DEGREE = EARTH_CIRCUMFERENCE_M / 360;
export const mercatorDegrees = (lat: number) => Math.asinh(Math.tan(Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI / 180)) * 180 / Math.PI;
export const latitudeFromMercator = (y: number) => Math.atan(Math.sinh(y * Math.PI / 180)) * 180 / Math.PI;
export interface GroundReference { lat: number; lon: number; cosLat: number; mercatorY?: number }
export interface CameraProjection extends GroundReference {
  w: number; h: number; sinYaw: number; cosYaw: number; camBackM: number; camHeightM: number;
  sinPitch: number; cosPitch: number; sinRoll: number; cosRoll: number; focal: number; centerY: number;
}
export function geographicToGround(cam: GroundReference, lat: number, lon: number, out: number[]) {
  const lonOffset = ((lon - cam.lon + 540) % 360) - 180;
  out[0] = lonOffset * METRES_PER_DEGREE * cam.cosLat;
  out[1] = (mercatorDegrees(lat) - (cam.mercatorY ?? mercatorDegrees(cam.lat))) * METRES_PER_DEGREE * cam.cosLat;
}
export function groundToGeographic(cam: GroundReference, east: number, north: number, out: number[]) {
  const k = METRES_PER_DEGREE * cam.cosLat;
  out[0] = latitudeFromMercator((cam.mercatorY ?? mercatorDegrees(cam.lat)) + north / k);
  out[1] = cam.lon + east / k;
}
/** Normalized tile coordinates, using no per-row logarithm or trigonometric functions. */
export function groundToTile(cam: GroundReference, east: number, north: number, out: number[]) {
  const k = EARTH_CIRCUMFERENCE_M * cam.cosLat;
  out[0] = (cam.lon + 180) / 360 + east / k;
  out[1] = 0.5 - (cam.mercatorY ?? mercatorDegrees(cam.lat)) / 360 - north / k;
}
const ground = [0, 0];
export function worldToCamera(cam: CameraProjection, lat: number, lon: number, up: number, out: number[]) {
  geographicToGround(cam, lat, lon, ground);
  localToCamera(cam, ground[0], ground[1], up, out);
}
export function localToCamera(cam: CameraProjection, east: number, north: number, up: number, out: number[]) {
  const right = east * cam.cosYaw - north * cam.sinYaw;
  const forward = east * cam.sinYaw + north * cam.cosYaw;
  const dy = forward + cam.camBackM, dz = up - cam.camHeightM;
  const y = dy * cam.sinPitch + dz * cam.cosPitch;
  out[0] = right * cam.cosRoll - y * cam.sinRoll;
  out[1] = right * cam.sinRoll + y * cam.cosRoll;
  out[2] = dy * cam.cosPitch - dz * cam.sinPitch;
}
export function cameraToScreen(cam: CameraProjection, x: number, y: number, depth: number, out: number[]) {
  const k = cam.focal / depth;
  out[0] = cam.w * 0.5 + x * k; out[1] = cam.centerY - y * k;
}
