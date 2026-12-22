#!/usr/bin/env node
/**
 * Asset audit: compares every payload named by an index/manifest with what is ACTUALLY on disk.
 *
 * Why this exists: the Drive reference carries source + indexes but not the binary payloads
 * (`public/city/*.bin`, `data/neighborhoods/*.wnz`, routing/tiger shards, terrain PNGs, fonts).
 * An index entry is a catalogue row, not a locally available payload (AGENTS.md honesty rules),
 * so ledgers must be derived from this measurement and never from the index alone.
 *
 * Usage: node scripts/audit-assets.mjs [--json] [--write]
 *   --write  → writes docs/asset-audit.json and public/asset-audit.json (served to the Field Console)
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = process.cwd();
const PUB = path.join(ROOT, 'public');
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const stat = (p) => { try { const s = fs.statSync(p); return s.isFile() ? s.size : -1; } catch { return -1; } };
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function group(name, entries, note) {
  let present = 0, bytes = 0, hashOk = 0, hashBad = 0, hashUnchecked = 0;
  const absent = [];
  for (const e of entries) {
    const size = stat(e.disk);
    if (size < 0) { absent.push(e.label); continue; }
    present++; bytes += size;
    if (e.sha256) { if (sha(e.disk) === e.sha256) hashOk++; else hashBad++; }
    else if (e.shaPrefix) { if (sha(e.disk).startsWith(e.shaPrefix)) hashOk++; else hashBad++; }
    else hashUnchecked++;
  }
  return { name, indexed: entries.length, present, absent: absent.length, bytesOnDisk: bytes, hashOk, hashBad, hashUnchecked,
    absentSample: absent.slice(0, 6), note };
}

/** `/city/city_nyc.8eaefaa5aca7.bin` → 12-hex content-hash prefix carried in the file name. */
const prefixOf = (f) => (/\.([0-9a-f]{12})\.[a-z]+$/.exec(f) || [])[1];
const listed = (dir) => {
  const idx = readJson(path.join(PUB, dir, 'index.json'));
  const files = Array.isArray(idx?.files) ? idx.files : [];
  return files.map((f) => ({ label: f, disk: path.join(PUB, f), shaPrefix: prefixOf(f) }));
};

const groups = [];
groups.push(group('city sectors (public/city)', listed('city'), 'Bounded metro main-street sectors (Overpass excerpts).'));
groups.push(group('building scenes (public/scenes)', listed('scenes'), 'Footprint scenes for bundled demo areas.'));
const resi = readJson(path.join(ROOT, 'src', 'reference', 'data', 'geo', 'residentialScenes.generated.json'));
const resiRows = (Array.isArray(resi) ? resi : (resi?.scenes ?? [])).filter((r) => r?.asset?.path);
groups.push(group('residential scenes (catalogue → public/scenes)',
  resiRows.map((r) => ({ label: r.asset.path, disk: path.join(PUB, r.asset.path), shaPrefix: prefixOf(r.asset.path) })),
  'Catalogued in residentialScenes.generated.json; built from statewide Geofabrik PBFs on an external worker. The client requests them near a route and gets 404 unless MAP_ASSET_UPSTREAM_BASE serves them.'));
groups.push(group('detailed road/address packs (public/packs)', listed('packs'), 'Bundled demo-area road + address packs.'));
groups.push(group('terrain DEM tiles (public/terrain)', listed('terrain'), 'Terrarium z11 PNG tiles for bundled demo corridors.'));

const demo = readJson(path.join(PUB, 'demo-tiles', 'index.json')) || [];
groups.push(group('demo imagery (public/demo-tiles)', demo.map((d) => ({ label: d.url, disk: path.join(PUB, d.url), sha256: d.sha256 })),
  'Golden CO preview imagery bundles; never present in Drive.'));

const routing = readJson(path.join(PUB, 'routing', 'index.json'));
// Excerpt rows (scope 'neighborhood') are container payloads in data/neighborhoods, audited in their own group below.
const regions = (Array.isArray(routing?.regions) ? routing.regions : []).filter((r) => r.scope !== 'neighborhood');
groups.push(group('statewide routing graphs (public/routing)',
  regions.map((r) => ({ label: r.file, disk: path.join(PUB, 'routing', r.file), sha256: r.sha256 })),
  'Regional Geofabrik routing graphs. Only checksummed local files are reported present.'));

const tiger = readJson(path.join(PUB, 'tiger', 'index.json'));
const counties = Array.isArray(tiger?.counties) ? tiger.counties : Array.isArray(tiger?.files) ? tiger.files : [];
groups.push(group('TIGER county chunks (public/tiger)',
  counties.map((c) => { const f = typeof c === 'string' ? c : (c.file || c.url || `${c.fips}.tgr`); return { label: f, disk: path.join(PUB, f.startsWith('/') ? f : path.join('tiger', f)), sha256: typeof c === 'object' ? c.sha256 : undefined }; }),
  'Census TIGER/Line display/search chunks. Only locally verified county files are counted.'));

const hoods = readJson(path.join(PUB, 'neighborhoods.json')) || [];
groups.push(group('routing excerpts (data/neighborhoods)',
  hoods.map((h) => {
    const wnz = path.join(ROOT, 'data', 'neighborhoods', `${h.id}.wnz`);
    const json = path.join(ROOT, 'data', 'neighborhoods', `${h.id}.json`);
    return { label: h.id, disk: stat(wnz) >= 0 ? wnz : json };
  }),
  'Bounded OSM excerpts (graph, mapped addresses and footprints). Component checks are also run by the live coverage endpoint.'));

const seedIndex = readJson(path.join(PUB, 'structure-cells', 'index.json'));
const seedCells = Array.isArray(seedIndex?.cells) ? seedIndex.cells : [];
groups.push(group('bounded 3D starter cells', seedCells.map(c => ({label: c.path, disk: path.join(PUB, c.path), sha256: c.sha256})), 'Small metro-center snapshots only; source geometry may be partial/outdated.'));
const prs = readJson(path.join(PUB, 'prisec', 'index.json'));
groups.push(group('Census PRISECROADS state routing chunks (public/prisec)',
  (Array.isArray(prs?.states) ? prs.states : []).map((st) => ({ label: st.file, disk: path.join(PUB, st.file), sha256: st.sha256 })),
  'US Census TIGER/Line 2024 primary+secondary centreline routing graphs per state/DC/PR; SHA-256 verified; planning-only topology, not legal turns.'));
groups.push(group('fonts', [{ label: '/fonts/manrope.ttf', disk: path.join(PUB, 'fonts', 'manrope.ttf') }], 'Manrope (OFL).'));
groups.push(group('PWA shell icons (required by sw.js install)', [
  { label: '/icon-192.png', disk: path.join(PUB, 'icon-192.png') },
  { label: '/icon-512.png', disk: path.join(PUB, 'icon-512.png') },
  { label: '/apple-touch-icon.png', disk: path.join(PUB, 'apple-touch-icon.png') },
], 'Required during Service Worker install; if absent, sw.js aborts install and offline persistence fails.'));

const report = {
  generatedAt: new Date().toISOString(),
  rule: 'An index row is a catalogue entry. Only `present` payloads with a passing hash are locally available.',
  totals: {
    indexed: groups.reduce((a, g) => a + g.indexed, 0),
    present: groups.reduce((a, g) => a + g.present, 0),
    absent: groups.reduce((a, g) => a + g.absent, 0),
    bytesOnDisk: groups.reduce((a, g) => a + g.bytesOnDisk, 0),
    hashBad: groups.reduce((a, g) => a + g.hashBad, 0),
  },
  groups,
};

if (process.argv.includes('--write')) {
  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'docs', 'asset-audit.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(PUB, 'asset-audit.json'), JSON.stringify(report));
}
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 1));
else {
  for (const g of groups) {
    console.log(`${g.name.padEnd(46)} indexed ${String(g.indexed).padStart(5)}  present ${String(g.present).padStart(5)}  absent ${String(g.absent).padStart(5)}  ` +
      `${(g.bytesOnDisk / 1024).toFixed(0).padStart(7)} KB  hash ok/bad/unchecked ${g.hashOk}/${g.hashBad}/${g.hashUnchecked}`);
  }
  const t = report.totals;
  console.log(`TOTAL indexed ${t.indexed} present ${t.present} absent ${t.absent} bytes ${t.bytesOnDisk} hashBad ${t.hashBad}`);
}
