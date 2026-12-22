import type { SerializedModel3D } from '../types/navigation';

export type InfrastructureTemplate = 'overpass' | 'toll-station';

/** Low-poly illustrative templates only. They do not detect bridges, set road elevations, or assert survey dimensions. */
export function createInfrastructureModel(kind: InfrastructureTemplate, lat: number, lon: number, yawDeg = 0): SerializedModel3D {
  if (!Number.isFinite(lat) || Math.abs(lat) > 85 || !Number.isFinite(lon) || Math.abs(lon) > 180 || !Number.isFinite(yawDeg)) throw new Error('Use valid model placement coordinates and heading.');
  const vertices: number[] = [], faces: number[] = [];
  const scaleM = 40;
  function box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
    const base = vertices.length / 3;
    for (const [x,y,z] of [[x0,y0,z0],[x1,y0,z0],[x1,y1,z0],[x0,y1,z0],[x0,y0,z1],[x1,y0,z1],[x1,y1,z1],[x0,y1,z1]]) vertices.push(x/scaleM,y/scaleM,z/scaleM);
    for (const [a,b,c,d] of [[0,1,2,3],[4,7,6,5],[0,4,5,1],[1,5,6,2],[2,6,7,3],[3,7,4,0]]) faces.push(base+a,base+b,base+c,base+a,base+c,base+d);
  }
  if (kind === 'overpass') {
    // 1. Main span bridge deck
    box(-22, -6, 5.4, 22, 6, 6.6);
    // 2. Concrete side parapets / guardrails
    box(-22, -6.1, 6.6, 22, -5.6, 7.5);
    box(-22, 5.6, 6.6, 22, 6.1, 7.5);
    // 3. Dual pier bents supporting the center and shoulders
    for (const x of [-14, 0, 14]) {
      box(x - 0.8, -4.5, 0, x + 0.8, -3.2, 5.4);
      box(x - 0.8, 3.2, 0, x + 0.8, 4.5, 5.4);
      // Pier cap crossbeam
      box(x - 1.2, -4.8, 4.8, x + 1.2, 4.8, 5.4);
    }
    // 4. West and East approach abutment walls
    box(-25, -6.8, 0, -22, 6.8, 5.8);
    box(22, -6.8, 0, 25, 6.8, 5.8);
  } else {
    // Multi-lane Toll Plaza Station:
    // 1. Main overhead canopy structure
    box(-16, -6, 5.2, 16, 6, 6.4);
    // 2. Overhead sign truss / fascia
    box(-16, -6.2, 6.4, 16, -5.6, 7.8);
    box(-16, 5.6, 6.4, 16, 6.2, 7.8);
    // 3. Four lane toll islands & operator booths
    for (const x of [-10, -3.3, 3.3, 10]) {
      // Concrete protective island
      box(x - 0.9, -5.5, 0, x + 0.9, 5.5, 0.45);
      // Toll collection booth
      box(x - 0.75, -1.8, 0.45, x + 0.75, 1.8, 3.2);
      // Canopy structural support column
      box(x - 0.35, -0.35, 3.2, x + 0.35, 0.35, 5.2);
    }
  }
  return {
    id: `m3d-illustration-${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,7)}`,
    name: kind === 'overpass' ? 'Illustration · Overpass' : 'Illustration · Toll station',
    lat, lon, yawDeg: ((yawDeg % 360) + 360) % 360, scaleM,
    color: '#7c858b', accentColor: kind === 'overpass' ? '#dde3e6' : '#f2c94c',
    vertices, faces, isBuiltin: false,
  };
}
