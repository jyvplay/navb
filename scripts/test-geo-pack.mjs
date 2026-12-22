#!/usr/bin/env -S node --import tsx
/** Lossless proof for scripts/pack-geo-modules.mjs: every decoded payload hashes to the pre-pack SHA-256 receipt. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const receipt = JSON.parse(fs.readFileSync('docs/geo-pack-receipt.json', 'utf8'));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const geo = (n) => import(`../src/reference/data/geo/${n}.generated.ts`);
let checked = 0;
{
  const m = await geo('naRoadNetwork');
  for (const [col, r] of Object.entries(receipt.naRoadNetwork.columns)) {
    const bytes = m.naRoadnetColumn(col);
    assert.equal(bytes.length, r.rawBytes, `naRoadNetwork.${col} length`);
    assert.equal(sha(bytes), r.rawSha256, `naRoadNetwork.${col} sha256`); checked++;
  }
}
for (const [mod, fn] of [['naNatural', 'naNaturalText'], ['naPlaces', 'naPlacesText']]) {
  const raw = Buffer.from((await geo(mod))[fn](), 'utf8');
  assert.equal(raw.length, receipt[mod].rawBytes, `${mod} length`);
  assert.equal(sha(raw), receipt[mod].rawSha256, `${mod} sha256`); checked++;
}
{
  const rows = (await geo('nearbyPois')).bundledNearbyPois();
  assert.equal(rows.length, receipt.nearbyPois.rows);
  assert.equal(sha(Buffer.from(JSON.stringify(rows))), receipt.nearbyPois.rawSha256); checked++;
}
if (receipt.corridorElevations) {
  const obj = (await geo('corridorElevations')).corridorElevations();
  assert.equal(Object.keys(obj).length, receipt.corridorElevations.entries);
  assert.equal(sha(Buffer.from(JSON.stringify(obj))), receipt.corridorElevations.rawSha256); checked++;
}
if (receipt.basemap) {
  const obj = (await geo('basemap')).geoLayers();
  assert.equal(sha(Buffer.from(JSON.stringify(obj))), receipt.basemap.rawSha256); checked++;
}
console.log(JSON.stringify({ pass: checked, fail: 0, note: 'decoded bytes identical to pre-pack payloads' }));
