import { decodeFootprintRows } from '../src/reference/engine/buildingCodec';
import fs from 'node:fs';
/** One bounded downtown cell per listed metro. Network-only evidence; not citywide coverage. */
const cities: Array<[string, number, number]> = [
  ['Miami',25.7617,-80.1918], ['New York',40.7128,-74.0060], ['Chicago',41.8781,-87.6298], ['Los Angeles',34.0522,-118.2437],
  ['Denver',39.7392,-104.9903], ['Seattle',47.6062,-122.3321], ['Dallas',32.7767,-96.7970], ['Atlanta',33.7490,-84.3880],
  ['Toronto',43.6532,-79.3832], ['Vancouver',49.2827,-123.1207], ['Mexico City',19.4326,-99.1332],
];
const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
async function main() {
const rows: Array<Record<string, unknown>> = [];
for (const [name, lat, lon] of cities) {
  const cell = `${Math.floor((lon+180)/.01)},${Math.floor((lat+90)/.01)}`;
  try {
    const r = await fetch(`${base}/api/footprints?grid=10&cell=${cell}`, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) { rows.push({ name, cell, status:r.status }); console.log(name, r.status); continue; }
    const bytes = new Uint8Array(await r.arrayBuffer()), data = decodeFootprintRows(bytes);
    const heights = data.filter(x => x[1].height || x[1]['building:levels'] || x[1].est_height).length;
    const row = { name, cell, status:r.status, buildings:data.length, recordedOrLevelHeights:heights, bytes:bytes.length, source:r.headers.get('x-source'), limited:r.headers.get('x-result-limited'), fetchedAt:r.headers.get('x-fetched-at') };
    rows.push(row); console.log(JSON.stringify(row));
  } catch (e) { const row={name,cell,status:'error',error:String(e).slice(0,120)};rows.push(row);console.log(JSON.stringify(row)); }
}
const result = { testedAt:new Date().toISOString(), note:'One 0.01° cell per metro fetched online. This is not proof of whole-city building coverage, height accuracy, offline availability, or current ground truth.', rows };
fs.writeFileSync('test-results/metro-buildings.json',JSON.stringify(result,null,2)+'\n');

}
main().catch(e => { console.error(e); process.exitCode = 1; });
