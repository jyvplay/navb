import assert from 'node:assert/strict';
import fs from 'node:fs';
import { decodeAddressPack, searchAddressPack } from '../src/reference/engine/addressPack';
import { decodeAddressRangePack, lookupInAddressRangePack } from '../src/reference/engine/addressRangePack';

// WNA1 is the exact source-of-truth pack. WNR1 is deliberately tested as an
// approximate index, never silently substituted for it during navigation.
const exactBytes=fs.readFileSync('public/routing/district-of-columbia.addr.bin');
const exact=decodeAddressPack(new Uint8Array(exactBytes));
assert.ok(exact.count>20000);
const sample=searchAddressPack(exact,'1600','pennsylvania',5);
assert.ok(sample.length>0);
assert.ok(sample.every(p=>Number.isFinite(p.lat)&&Number.isFinite(p.lon)&&p.osmNodeId>0));
const range=decodeAddressRangePack(new Uint8Array(fs.readFileSync('public/routing/district-of-columbia.addr-range.bin')));
let interpolatedNumber='',interpolatedStreet='';
for(let i=0;i<range.rangeCount;i++){
 if(range.exactStrings[i]||range.endNum[i]-range.startNum[i]<4)continue;
 const number=String(range.startNum[i]+2),street=range.streets[range.streetIdx[i]];
 const hits=lookupInAddressRangePack(range,number,s=>s===street,50);
 if(hits.some(h=>h.interpolated&&h.number===number)){interpolatedNumber=number;interpolatedStreet=street;break;}
}
assert.ok(interpolatedNumber,'range index must contain an interpolable interval');
const approximate=lookupInAddressRangePack(range,interpolatedNumber,s=>s===interpolatedStreet,50);
assert.ok(approximate.some(p=>p.interpolated), 'range index must disclose interpolation');
const navigationSource=fs.readFileSync('src/reference/engine/regionalAddressLookup.ts','utf8');
assert.ok(navigationSource.includes('const hasWnr1 = (_r: GeofabrikRegionCatalog) => false;'));
const report={testedAt:new Date().toISOString(),passed:true,exactAddresses:exact.count,exactSample:sample[0],rangeInterpolated:approximate.some(p=>p.interpolated),navigationUsesOnlyExactWna1:true};
fs.writeFileSync('test-results/address-fidelity.json',JSON.stringify(report,null,2));console.log(report);
