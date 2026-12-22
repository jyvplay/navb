#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const index=JSON.parse(fs.readFileSync('public/places/index.json','utf8'));
const m=index.museums;
assert.ok(m,'museum manifest is published');
assert.match(m.path,/^\/places\/na-museums\.[a-f0-9]{12}\.bin$/);
const packed=fs.readFileSync('public'+m.path);
assert.equal(packed.length,m.bytes);
assert.equal(crypto.createHash('sha256').update(packed).digest('hex'),m.sha256);
const raw=zlib.inflateRawSync(packed);
assert.equal(raw.length,m.rawBytes);
const p=JSON.parse(raw.toString('utf8'));
assert.equal(p.format,'WNC1');
assert.equal(p.rows.length,m.records);
assert.equal(p.rows.length,9890);
const strings=p.strings;
const categories={art:0,history:0,science:0,museum:0};
let tagged=0;
const seen=new Set();
for(const r of p.rows){
  assert.equal(r.length,13);
  assert.ok(['node','way','relation'][r[0]]);
  const id=`${r[0]}/${r[1]}`; assert.ok(!seen.has(id)); seen.add(id);
  assert.ok(Number.isFinite(r[2])&&Math.abs(r[2])<=90);
  assert.ok(Number.isFinite(r[3])&&Math.abs(r[3])<=180);
  const category=strings[r[4]]; assert.ok(category in categories); categories[category]++;
  const values=r.slice(5).map(i=>strings[i]);
  if((values[1]&&values[2])||values[5])tagged++;
}
assert.deepEqual(categories,m.counts);
assert.equal(tagged,m.withTaggedAddress);
assert.equal(m.coverage.complete,false);
assert.equal(m.coverage.retrievedTiles.length,5);
assert.equal(m.coverage.missingTiles.length,6);
console.log(`PASS museums .bin: ${m.records} features · ${tagged} mapper-tagged addresses · ${packed.length} B · SHA-256 verified · coverage honestly ${m.coverage.retrievedTiles.length}/${m.coverage.totalTiles} tiles.`);
