#!/usr/bin/env node
/** Honest installed-vs-catalog report. Catalog rows are not roads. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EAST = new Set([
  'alabama','connecticut','delaware','district-of-columbia','florida','georgia',
  'illinois','indiana','kentucky','maine','maryland','massachusetts','michigan',
  'mississippi','new-hampshire','new-jersey','new-york','north-carolina','ohio',
  'pennsylvania','rhode-island','south-carolina','tennessee','vermont','virginia',
  'west-virginia','wisconsin',
]);

function listed(indexRel, pick) {
  const file = path.join(ROOT, indexRel);
  if (!fs.existsSync(file)) return { cataloged: 0, installed: 0, missing: 0, bytes: 0 };
  const idx = JSON.parse(fs.readFileSync(file, 'utf8'));
  const items = pick(idx);
  let installed = 0, bytes = 0;
  for (const rel of items) {
    const p = path.join(ROOT, 'public', String(rel).replace(/^\/+/, ''));
    if (fs.existsSync(p) && fs.statSync(p).size > 64) { installed++; bytes += fs.statSync(p).size; }
  }
  return { cataloged: items.length, installed, missing: items.length - installed, bytes };
}

const routing = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/routing/index.json'), 'utf8'));
const regions = routing.regions || [];
const eastCatalog = regions.filter((r) => EAST.has(r.id));
const eastInstalled = eastCatalog.filter((r) => fs.existsSync(path.join(ROOT, 'public/routing', r.file)));
const report = {
  generatedAt: new Date().toISOString(),
  routingShards: {
    cataloged: regions.length,
    installed: regions.filter((r) => fs.existsSync(path.join(ROOT, 'public/routing', r.file))).length,
    eastOfMississippiCataloged: eastCatalog.length,
    eastOfMississippiInstalled: eastInstalled.length,
  },
  city: listed('public/city/index.json', (d) => d.files || []),
  packs: listed('public/packs/index.json', (d) => d.files || []),
  tiger: listed('public/tiger/index.json', (d) => (d.counties || []).map((c) => c.file)),
  scenes: listed('public/scenes/index.json', (d) => d.files || []),
  pyosmium: false,
  note: 'No Geofabrik PBF was extracted this turn: pyosmium is not installable in this environment. East-of-Mississippi extracts total ~5.9 GiB. Catalog entries are not installed graphs.',
};
console.log(JSON.stringify(report, null, 2));
