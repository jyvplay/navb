import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { validateProviderRoute } from '../src/lib/route-validation';
import { GOLDEN_JOURNEY, validateJourney } from '../src/lib/journeys';
import { readShardSync } from '../src/lib/shardContainer';
import { decodeSignedRoadGraph, routeJoinedSignedNetworks, routeSignedNetwork, localStreetGraph } from '../src/reference/engine/geofabrikGraph';
import { decodeAddressRangePack, lookupInAddressRangePack } from '../src/reference/engine/addressRangePack';
import { decodeCitySectorBytes } from '../src/reference/engine/cityCodec';
import { CITY_SECTOR_INDEX } from '../src/reference/data/geo/cityMainStreets.generated';

const from:[number,number]=[-105.22,39.75], to:[number,number]=[-105.22,39.751];
const response={code:'Ok',waypoints:[{location:from,distance:0},{location:to,distance:0}],routes:[{distance:111,duration:13,legs:[{steps:[{distance:111,duration:13,geometry:{type:'LineString',coordinates:[from,to]},maneuver:{location:from},intersections:[{location:from,lanes:[{valid:true,indications:['straight']}]}]},{distance:0,duration:0,geometry:{type:'LineString',coordinates:[to]},maneuver:{location:to},intersections:[]}]}]}]};
let pass=0;
function check(name:string,run:()=>void){run();pass++;console.log('PASS',name);}
check('Accept connected provider road geometry',()=>assert.equal(validateProviderRoute(response,from,to,100),null));
check('Reject far endpoint even if reported snap is zero',()=>{const r=structuredClone(response);r.waypoints[1].location=[-104,39];assert.ok(validateProviderRoute(r,from,to,100));});
check('Reject non-finite coordinates',()=>{const r=structuredClone(response);r.routes[0].legs[0].steps[0].geometry.coordinates[1]=[NaN,39];assert.ok(validateProviderRoute(r,from,to,100));});
check('Reject a disconnected geometry seam',()=>{const r=structuredClone(response);r.routes[0].legs[0].steps[1].geometry.coordinates=[[-105,39]];assert.ok(validateProviderRoute(r,from,to,100));});
check('Reject malformed lane evidence',()=>{const r=structuredClone(response);r.routes[0].legs[0].steps[0].intersections[0].lanes[0].indications=['invented'];assert.ok(validateProviderRoute(r,from,to,100));});
check('Reject inconsistent distance totals',()=>{const r=structuredClone(response);r.routes[0].distance=1000;assert.ok(validateProviderRoute(r,from,to,100));});
check('Reject missing instructions',()=>{const r=structuredClone(response);r.routes[0].legs[0].steps=[];assert.ok(validateProviderRoute(r,from,to,100));});
check('Accept valid journey descriptors',()=>assert.ok(validateJourney(GOLDEN_JOURNEY)));
check('Reject identical journey endpoints',()=>assert.equal(validateJourney({...GOLDEN_JOURNEY,destination:GOLDEN_JOURNEY.origin}),null));
check('Reject unsupported travel mode',()=>assert.equal(validateJourney({...GOLDEN_JOURNEY,profile:'flight'}),null));
check('Reject out-of-range coordinate',()=>assert.equal(validateJourney({...GOLDEN_JOURNEY,origin:{...GOLDEN_JOURNEY.origin,lat:91}}),null));
check('Reject oversized journey name',()=>assert.equal(validateJourney({...GOLDEN_JOURNEY,name:'x'.repeat(101)}),null));

async function main(){
  const graph=(id:string)=>decodeSignedRoadGraph(readShardSync('data/neighborhoods',id+'-center').payloads.graph!);
  const names=['golden-approach','golden-sixth','golden-south-table'];
  const joined=await routeJoinedSignedNetworks(names.map(graph),GOLDEN_JOURNEY.origin,GOLDEN_JOURNEY.destination,undefined,100,'junction-preview');
  check('Golden historical three-excerpt simulation join',()=>{assert.ok(joined);assert.ok(joined.distanceKm>4&&joined.distanceKm<7);assert.ok(joined.snapFromM<=100&&joined.snapToM<=100);assert.ok(joined.wayIds.every(id=>id>0));});
  const local=localStreetGraph(graph('golden'));
  const short=routeSignedNetwork(local,{lat:39.758142,lon:-105.2222691},{lat:39.7563649,lon:-105.2254835},20);
  check('Golden local-street-only route',()=>{assert.ok(short.ok);assert.ok(short.distanceKm>.4);});

  const dcRangeBytes = await fs.readFile('public/routing/district-of-columbia.addr-range.bin');
  const dcRange = decodeAddressRangePack(new Uint8Array(dcRangeBytes));
  check('Shrunk WNR1 range-indexed address book lookup (DC)', () => {
    assert.ok(dcRange.sourceAddresses > 20000 && dcRange.rangeCount < dcRange.sourceAddresses);
    const hits = lookupInAddressRangePack(dcRange, '1600', st => st.toLowerCase().includes('pennsylvania'), 5);
    assert.ok(hits.length > 0 && Math.abs(hits[0].lat - 38.897) < 0.05);
  });

  const wasEntry = CITY_SECTOR_INDEX.find(c => c.id === 'city_was' && c.installed);
  check('City Main Streets .bin (city_was) decodes with real OSM ways', () => {
    assert.ok(wasEntry?.asset?.path);
    const rawCity = require('node:fs').readFileSync('public' + wasEntry!.asset.path);
    const decoded = decodeCitySectorBytes(new Uint8Array(rawCity));
    assert.ok(decoded.roadMeta.length >= 100 && decoded.strings.some(s => /Pennsylvania|Constitution|Massachusetts/i.test(s)));
  });

  const vtBytes = await fs.readFile((await fs.readdir('public/routing')).filter(f => f === 'vermont.graph.bin')[0] ? 'public/routing/vermont.graph.bin' : '');
  const nhBytes = await fs.readFile('public/routing/new-hampshire.graph.bin');
  const vtNh = await routeJoinedSignedNetworks(
    [decodeSignedRoadGraph(new Uint8Array(vtBytes)), decodeSignedRoadGraph(new Uint8Array(nhBytes))],
    { lat: 44.4759, lon: -73.2121 }, // Burlington, VT
    { lat: 43.2081, lon: -71.5376 }, // Concord, NH
    undefined,
    250,
    'vt-nh-cross-state',
  );
  check('Cross-state directed OSM WNG5 join (Burlington VT -> Concord NH)', () => {
    assert.ok(vtNh && vtNh.distanceKm > 150 && vtNh.distanceKm < 350);
    assert.ok((vtNh.joinedRegions?.length ?? 0) >= 2 && vtNh.roadNames.some(Boolean));
  });

  const report={testedAt:new Date().toISOString(),passed:true,checks:pass,golden:joined?{km:joined.distanceKm,snapFromM:joined.snapFromM,snapToM:joined.snapToM,regions:joined.joinedRegions}:null};
  await fs.mkdir('test-results',{recursive:true});await fs.writeFile('test-results/workspace-core.json',JSON.stringify(report,null,2)+'\n');
  console.log(pass+' workspace core checks passed.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
