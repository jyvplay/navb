import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { decodeFootprintRows } from '../src/reference/engine/buildingCodec';
/** Fetch only the 0.01° cells already measured by audit-metro-buildings.ts.
 * Exact compressed bytes + SHA receipts; never download state-wide source files. */
async function main() {
  const audit = JSON.parse(fs.readFileSync('test-results/metro-buildings.json', 'utf8')) as {rows:Array<{name:string; cell:string; status:number}>};
  const base = process.env.WATCHNAV_TEST_URL || 'http://127.0.0.1:3000';
  const dir = 'public/structure-cells'; fs.mkdirSync(dir, {recursive:true});
  const cells: Array<Record<string, unknown>> = [];
  for (const row of audit.rows.filter(x => x.status === 200)) {
    const url = `${base}/api/footprints?grid=10&cell=${row.cell}`;
    try {
      const r = await fetch(url, {signal:AbortSignal.timeout(35000)}); if (!r.ok) throw Error(`HTTP ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer()); if (!b.length || b.length > 250000) throw Error('cell outside 250 KB build budget');
      const sha = createHash('sha256').update(b).digest('hex');
      if (sha !== r.headers.get('x-watchnav-sha256')) throw Error('source hash mismatch');
      const rows = decodeFootprintRows(b); if (!rows.length || rows.length !== Number(r.headers.get('x-feature-count'))) throw Error('feature count mismatch');
      const [x,y] = row.cell.split(',').map(Number);
      const file = `${row.cell.replace(',','-')}.${sha.slice(0,12)}.bin`;
      fs.writeFileSync(`${dir}/${file}`, b);
      cells.push({city:row.name,cell:row.cell,lat:-90+(y+.5)*.01,lon:-180+(x+.5)*.01,path:`/structure-cells/${file}`,bytes:b.length,sha256:sha,
        buildings:rows.length,source:r.headers.get('x-source'),limited:r.headers.get('x-result-limited')==='true',fetchedAt:r.headers.get('x-fetched-at')});
      console.log(row.name,row.cell,rows.length,'footprints',b.length,'bytes');
    } catch (e) { console.error(`NOT BUNDLED ${row.name}: ${String(e)}`); }
  }
  const keep = new Set(cells.map(x => String(x.path).split('/').pop()));
  for (const file of fs.readdirSync(dir)) if (file.endsWith('.bin') && !keep.has(file)) fs.rmSync(`${dir}/${file}`);
  fs.writeFileSync(`${dir}/index.json`, JSON.stringify({version:1, note:'Bounded 0.01° snapshots, not full-city coverage. Source footprints and heights may be incomplete or outdated.', cells}, null, 2)+'\n');
  console.log(`Bundled ${cells.length} small source cells; install requires checksum verification.`);
}
main().catch(e => {console.error(e);process.exitCode=1;});
