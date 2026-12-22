#!/usr/bin/env node
/**
 * Compiles real OpenStreetMap 0.6 JSON sectors into ultra-compact AdvOSM HD Sectors
 * with:
 *  - Official AdvOSM road classes (A,B,C,D,E,1,2,3,4,5) & warnings (S2-S5, G2-G5, N2-N4, Ford, Weir)
 *  - Intersection-preserving polyline simplification for street-accurate A* auto/overland/foot routing
 *  - Real freeway junction exit numbers, lane counts, turn:lanes, and overhead signboard destinations
 *  - Real 3D building/structure footprints & heights (in meters)
 *  - Real waterways & street-level Auto/Topo POIs (Fuel, Food, Hospital, Parking, Lodging, Viewpoint, Trailhead, Structure)
 *
 * Also writes a standalone wireless OTA sample pack to public/samples/moab-arches-advosm.json
 */
import fs from 'node:fs';
import path from 'node:path';

const SCALE = 100000; // 1e-5 deg (~1.11m precision), fits +/- 0.327 deg in Int16

const UNPAVED_RE = /unpaved|gravel|fine_gravel|compacted|dirt|earth|ground|mud|sand|grass|pebbles|rock|stone|scree|clay|woodchips|ice|snow/i;
const PAVED_HW = new Set([
  'motorway', 'motorway_link', 'trunk', 'trunk_link',
  'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential',
  'living_street', 'service', 'track', 'path', 'footway', 'cycleway', 'pedestrian', 'steps',
]);

function classifyAdvOsmWay(tags) {
  const hw = tags.highway || '';
  const surf = tags.surface || '';
  const smooth = tags.smoothness || '';
  const tracktype = tags.tracktype || '';
  const mv = tags.motor_vehicle || tags.motorcar || tags.vehicle || tags.access || '';
  const isUnpaved = UNPAVED_RE.test(surf) || (hw === 'track' && !/asphalt|concrete|paved/i.test(surf));

  let cls = 'E';
  if (hw === 'footway' || hw === 'path' || hw === 'steps' || hw === 'pedestrian' || hw === 'cycleway' || hw === 'bridleway') {
    cls = '5';
  } else if (hw === 'track') {
    cls = /^(no|private|forestry|agricultural)$/i.test(mv) ? '3' : '2';
  } else if (hw === 'service') {
    if (/^(no|private)$/i.test(mv)) cls = '3';
    else cls = isUnpaved ? '2' : '4';
  } else if (isUnpaved) {
    cls = '1';
  } else if (hw === 'motorway' || hw === 'motorway_link' || hw === 'trunk' || hw === 'trunk_link') {
    cls = 'A';
  } else if (hw === 'primary' || hw === 'primary_link') {
    cls = 'B';
  } else if (hw === 'secondary' || hw === 'secondary_link') {
    cls = 'C';
  } else if (hw === 'tertiary' || hw === 'tertiary_link') {
    cls = 'D';
  } else {
    cls = 'E';
  }

  let warn = '';
  if (tags.ford && tags.ford !== 'no') warn = 'Ford';
  else if (tags.waterway === 'weir') warn = 'Weir';
  else if (/very_horrible|impassable/i.test(smooth)) warn = 'S5';
  else if (/very_bad|horrible/i.test(smooth)) warn = 'S4';
  else if (/^bad$/i.test(smooth)) warn = 'S3';
  else if (/intermediate/i.test(smooth)) warn = 'S2';
  else if (tracktype === 'grade5') warn = 'G5';
  else if (tracktype === 'grade4') warn = 'G4';
  else if (tracktype === 'grade3') warn = 'G3';
  else if (tracktype === 'grade2') warn = 'G2';
  else if (tags.width) {
    const w = parseFloat(tags.width);
    if (Number.isFinite(w)) {
      if (w <= 1.2) warn = 'N4';
      else if (w <= 2.2) warn = 'N3';
      else if (w <= 3.2) warn = 'N2';
    }
  }
  return { cls, warn, isLink: hw.endsWith('_link') };
}

function parseSpeedKmh(tags, cls, isLink) {
  if (tags.maxspeed) {
    const m = String(tags.maxspeed).match(/(\d+)/);
    if (m) {
      const v = Number(m[1]);
      return /mph/i.test(tags.maxspeed) ? Math.round(v * 1.60934) : v;
    }
  }
  if (isLink) return 65;
  switch (cls) {
    case 'A': return 105;
    case 'B': return 80;
    case 'C': return 65;
    case 'D': return 50;
    case 'E': return 40;
    case '1': return 45;
    case '2': return 28;
    case '3': return 20;
    case '4': return 25;
    default: return 6;
  }
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function simplifyPinned(pts, pinnedMask, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  for (let i = 1; i < pts.length - 1; i++) if (pinnedMask[i]) keep[i] = 1;

  // Run DP between consecutive pinned indices
  let segStart = 0;
  for (let i = 1; i < pts.length; i++) {
    if (keep[i]) {
      const stack = [[segStart, i]];
      while (stack.length) {
        const [s, e] = stack.pop();
        if (e - s <= 1) continue;
        let maxD = 0;
        let idx = -1;
        for (let k = s + 1; k < e; k++) {
          const d = perpDist(pts[k], pts[s], pts[e]);
          if (d > maxD) { maxD = d; idx = k; }
        }
        if (maxD > tol && idx > 0) {
          keep[idx] = 1;
          stack.push([s, idx], [idx, e]);
        }
      }
      segStart = i;
    }
  }
  return pts.filter((_, idx) => keep[idx]);
}

function polyAreaSqDeg(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += (pts[j][1] + pts[i][1]) * (pts[j][0] - pts[i][0]);
  }
  return Math.abs(a * 0.5);
}

function compileSector(meta, elements, opts = {}) {
  const maxBuildings = opts.maxBuildings ?? 950;
  const maxPois = opts.maxPois ?? 160;
  const includeParkingService = opts.includeParkingService ?? false;

  // Deduplicate elements by type+id
  const nodes = new Map();
  const waysMap = new Map();
  const exitNodes = new Map(); // nodeId -> { ref, name }
  const rawPois = [];

  for (const el of elements) {
    if (el.type === 'node') {
      nodes.set(el.id, [el.lat, el.lon, el.tags || null]);
      if (el.tags?.highway === 'motorway_junction') {
        exitNodes.set(el.id, { ref: el.tags.ref || '', name: el.tags.name || el.tags.exit_to || '' });
      }
      if (el.tags) extractPoiCandidate(el.lat, el.lon, el.tags, rawPois);
    } else if (el.type === 'way' && el.nodes && el.tags) {
      waysMap.set(el.id, el);
    }
  }

  // Compute center origin
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [lat, lon] of nodes.values()) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const cLat = Number(((minLat + maxLat) / 2).toFixed(5));
  const cLon = Number(((minLon + maxLon) / 2).toFixed(5));

  // Count highway node references so intersections stay pinned!
  const hwNodeCount = new Map();
  const hwWays = [];
  const bldgCandidates = [];
  const waterways = [];

  for (const w of waysMap.values()) {
    const t = w.tags;
    if (t.highway && PAVED_HW.has(t.highway)) {
      if (!includeParkingService && t.highway === 'service' && (t.service === 'parking_aisle' || t.service === 'driveway')) {
        continue;
      }
      hwWays.push(w);
      for (const nid of w.nodes) hwNodeCount.set(nid, (hwNodeCount.get(nid) || 0) + 1);
    } else if (t.building && t.building !== 'no') {
      const pts = [];
      for (const nid of w.nodes) {
        const nd = nodes.get(nid);
        if (nd) pts.push([nd[0], nd[1]]);
      }
      if (pts.length >= 4) {
        const area = polyAreaSqDeg(pts);
        bldgCandidates.push({ w, pts, area });
        if (t.name || t.amenity || t.tourism || t.historic) {
          extractPoiCandidate(pts[0][0], pts[0][1], t, rawPois);
        }
      }
    } else if (t.waterway && (t.waterway === 'river' || t.waterway === 'stream' || t.waterway === 'canal')) {
      const pts = [];
      for (const nid of w.nodes) {
        const nd = nodes.get(nid);
        if (nd) pts.push([nd[0], nd[1]]);
      }
      if (pts.length >= 2) waterways.push({ name: t.name || '', pts });
    } else if (t.amenity || t.shop || t.tourism || t.historic || t.man_made) {
      const nd = nodes.get(w.nodes[0]);
      if (nd) extractPoiCandidate(nd[0], nd[1], t, rawPois);
    }
  }

  // Encode roads
  // String table to deduplicate street names, refs, destinations, turnLanes
  const strPool = [''];
  const strIdx = new Map([['', 0]]);
  const intern = (s) => {
    const clean = (s || '').trim().slice(0, 56);
    if (strIdx.has(clean)) return strIdx.get(clean);
    const id = strPool.length;
    strPool.push(clean);
    strIdx.set(clean, id);
    return id;
  };

  const roadCoords = [];
  const roadMeta = [];
  // roadMeta tuple: [ptCount, clsCode, warnIdx, nameIdx, refIdx, destIdx, exitIdx, lanes, turnLanesIdx, flags, speedKmh]
  // flags bitmask: 1=onewayForward, 2=onewayReverse, 4=bridge, 8=link, 16=tat
  const CLS_ORDER = 'ABCDE12345';

  for (const w of hwWays) {
    const t = w.tags;
    const pts = [];
    const pinned = [];
    let exitRef = '';
    for (let i = 0; i < w.nodes.length; i++) {
      const nid = w.nodes[i];
      const nd = nodes.get(nid);
      if (!nd) continue;
      pts.push([nd[0], nd[1]]);
      const isShared = (hwNodeCount.get(nid) || 0) > 1 || i === 0 || i === w.nodes.length - 1;
      pinned.push(isShared ? 1 : 0);
      if (!exitRef && exitNodes.has(nid)) {
        exitRef = exitNodes.get(nid).ref || exitNodes.get(nid).name;
      }
    }
    if (pts.length < 2) continue;

    const { cls, warn, isLink } = classifyAdvOsmWay(t);
    const tol = cls === 'A' || cls === 'B' ? 0.00004 : 0.00007; // ~4-7m curve fidelity
    const simp = simplifyPinned(pts, pinned, tol);
    if (simp.length < 2) continue;

    // Quantize relative to (cLat, cLon)
    const qPts = [];
    for (const [la, lo] of simp) {
      const qy = Math.max(-32767, Math.min(32767, Math.round((la - cLat) * SCALE)));
      const qx = Math.max(-32767, Math.min(32767, Math.round((lo - cLon) * SCALE)));
      const prev = qPts[qPts.length - 1];
      if (!prev || prev[0] !== qy || prev[1] !== qx) qPts.push([qy, qx]);
    }
    if (qPts.length < 2) continue;

    for (const [qy, qx] of qPts) roadCoords.push(qy, qx);

    const oneway = t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.junction === 'roundabout' || t.highway === 'motorway' || t.highway === 'motorway_link'
      ? 1
      : t.oneway === '-1'
        ? -1
        : 0;
    const bridge = t.bridge && t.bridge !== 'no' ? 1 : 0;
    let flags = 0;
    if (oneway === 1) flags |= 1;
    if (oneway === -1) flags |= 2;
    if (bridge) flags |= 4;
    if (isLink) flags |= 8;

    const lanes = Math.max(1, Math.min(8, parseInt(t.lanes || (cls === 'A' ? (isLink ? '1' : '3') : cls === 'B' ? '2' : '1'), 10) || 1));
    const dest = [t['destination:ref'], t.destination || t['destination:street']].filter(Boolean).join(' • ').replace(/;/g, ' / ');
    const turnLanes = t['turn:lanes'] || t['turn:lanes:forward'] || '';
    const ref = (t.ref || '').split(';')[0].trim();
    const speed = parseSpeedKmh(t, cls, isLink);

    roadMeta.push([
      qPts.length,
      CLS_ORDER.indexOf(cls),
      intern(warn),
      intern(t.name || t['tiger:name_base'] || ''),
      intern(ref),
      intern(dest),
      intern(exitRef),
      lanes,
      intern(turnLanes),
      flags,
      speed,
    ]);
  }

  // Sort buildings by footprint area descending (keep largest & named commercial/historic structures)
  bldgCandidates.sort((a, b) => {
    const aNamed = a.w.tags.name ? 4 : 1;
    const bNamed = b.w.tags.name ? 4 : 1;
    return b.area * bNamed - a.area * aNamed;
  });

  const bldgCoords = [];
  const bldgMeta = []; // [ptCount, heightMeters, kindCode(0=res,1=comm/ind,2=civic/hist)]
  for (const item of bldgCandidates.slice(0, maxBuildings)) {
    const t = item.w.tags;
    const simp = simplifyPinned(item.pts, new Uint8Array(item.pts.length), 0.00004);
    const qPts = [];
    for (const [la, lo] of simp) {
      const qy = Math.max(-32767, Math.min(32767, Math.round((la - cLat) * SCALE)));
      const qx = Math.max(-32767, Math.min(32767, Math.round((lo - cLon) * SCALE)));
      const prev = qPts[qPts.length - 1];
      if (!prev || prev[0] !== qy || prev[1] !== qx) qPts.push([qy, qx]);
    }
    if (qPts.length < 4) continue;
    for (const [qy, qx] of qPts) bldgCoords.push(qy, qx);

    let h = 7;
    if (t.height) h = parseFloat(t.height) || 8;
    else if (t['building:levels']) h = (parseFloat(t['building:levels']) || 2) * 3.4;
    else if (/commercial|retail|office|hotel|hospital|university|industrial|warehouse/i.test(t.building)) h = 13;
    else if (/church|civic|public|train_station|historic/i.test(t.building)) h = 15;
    h = Math.max(4, Math.min(90, Math.round(h)));

    const kind = /civic|public|hospital|school|university|historic|church|hotel/i.test(t.building)
      ? 2
      : /commercial|retail|office|industrial|warehouse/i.test(t.building)
        ? 1
        : 0;
    bldgMeta.push([qPts.length, h, kind]);
  }

  // Encode local waterways
  const waterCoords = [];
  const waterMeta = []; // [ptCount, nameIdx]
  for (const ww of waterways.slice(0, 120)) {
    const simp = simplifyPinned(ww.pts, new Uint8Array(ww.pts.length), 0.00008);
    const qPts = [];
    for (const [la, lo] of simp) {
      const qy = Math.max(-32767, Math.min(32767, Math.round((la - cLat) * SCALE)));
      const qx = Math.max(-32767, Math.min(32767, Math.round((lo - cLon) * SCALE)));
      const prev = qPts[qPts.length - 1];
      if (!prev || prev[0] !== qy || prev[1] !== qx) qPts.push([qy, qx]);
    }
    if (qPts.length < 2) continue;
    for (const [qy, qx] of qPts) waterCoords.push(qy, qx);
    waterMeta.push([qPts.length, intern(ww.name)]);
  }

  // Dedupe & rank POIs
  const seenPoi = new Set();
  const pois = [];
  for (const p of rawPois) {
    const key = `${p.cat}:${p.name}:${p.lat.toFixed(3)}:${p.lon.toFixed(3)}`;
    if (seenPoi.has(key)) continue;
    seenPoi.add(key);
    pois.push(p);
  }
  pois.sort((a, b) => a.prio - b.prio);
  const compactPois = pois.slice(0, maxPois).map((p) => [
    p.cat,
    p.name.slice(0, 38),
    p.sub.slice(0, 44),
    Number(p.lat.toFixed(5)),
    Number(p.lon.toFixed(5)),
  ]);

  return {
    id: meta.id,
    name: meta.name,
    subtitle: meta.subtitle,
    cLat,
    cLon,
    bbox: [Number(minLat.toFixed(4)), Number(minLon.toFixed(4)), Number(maxLat.toFixed(4)), Number(maxLon.toFixed(4))],
    strings: strPool,
    roadCoordsB64: Buffer.from(new Int16Array(roadCoords).buffer).toString('base64'),
    roadMeta,
    bldgCoordsB64: Buffer.from(new Int16Array(bldgCoords).buffer).toString('base64'),
    bldgMeta,
    waterCoordsB64: Buffer.from(new Int16Array(waterCoords).buffer).toString('base64'),
    waterMeta,
    pois: compactPois,
  };
}

function extractPoiCandidate(lat, lon, t, out) {
  const name = t.name || t.brand || t.operator || '';
  if (t.amenity === 'fuel' || t.amenity === 'charging_station') {
    out.push({ cat: 'fuel', name: name || (t.amenity === 'charging_station' ? 'EV Charging' : 'Fuel Station'), sub: t.amenity === 'charging_station' ? 'EV Fast Charge' : 'Fuel & Service', lat, lon, prio: 1 });
  } else if (t.amenity === 'hospital' || t.amenity === 'clinic' || t.amenity === 'doctors' || t.amenity === 'fire_station' || t.amenity === 'police') {
    if (!name && t.amenity === 'doctors') return;
    out.push({ cat: 'emergency', name: name || t.amenity.replace('_', ' '), sub: t.amenity.toUpperCase(), lat, lon, prio: 1 });
  } else if (t.tourism === 'viewpoint' || t.natural === 'peak' || t.natural === 'saddle') {
    out.push({ cat: 'viewpoint', name: name || 'Scenic Overlook', sub: t.ele ? `${t.ele}m • ${t.tourism || t.natural}` : (t.tourism || t.natural), lat, lon, prio: 1 });
  } else if (t.highway === 'trailhead' || t.information === 'trailhead' || t.tourism === 'camp_site') {
    out.push({ cat: 'trailhead', name: name || 'Trailhead / Camp', sub: t.tourism === 'camp_site' ? 'Campground' : 'Trailhead', lat, lon, prio: 2 });
  } else if (t.barrier === 'cattle_grid') {
    out.push({ cat: 'cattleguard', name: 'Cattleguard', sub: 'AdvOSM Open-Range Grid', lat, lon, prio: 2 });
  } else if (t.tourism === 'hotel' || t.tourism === 'motel' || t.tourism === 'guest_house' || t.tourism === 'museum' || t.tourism === 'attraction' || t.historic) {
    if (!name) return;
    out.push({ cat: 'landmark', name, sub: (t.tourism || t.historic || 'Landmark').replace('_', ' '), lat, lon, prio: 2 });
  } else if ((t.amenity === 'restaurant' || t.amenity === 'cafe' || t.amenity === 'fast_food' || t.amenity === 'bar' || t.amenity === 'pub') && name) {
    out.push({ cat: 'food', name, sub: t.cuisine ? `${t.amenity} • ${t.cuisine.split(';')[0]}` : t.amenity, lat, lon, prio: 3 });
  } else if ((t.shop === 'supermarket' || t.shop === 'convenience' || t.shop === 'car_repair' || t.shop === 'outdoor' || t.amenity === 'pharmacy') && name) {
    out.push({ cat: 'service', name, sub: (t.shop || t.amenity).replace('_', ' '), lat, lon, prio: 2 });
  } else if ((t.man_made === 'mineshaft' || t.man_made === 'adit' || t.man_made === 'tower' || t.man_made === 'water_tower' || t.man_made === 'works')) {
    out.push({ cat: 'landmark', name: name || t.man_made.replace('_', ' '), sub: `Structure • ${t.man_made.replace('_', ' ')}`, lat, lon, prio: 2 });
  } else if (t.amenity === 'parking' && name) {
    out.push({ cat: 'parking', name, sub: 'Parking', lat, lon, prio: 4 });
  }
}

const SECTORS = [
  {
    id: 'golden_i70',
    file: '/tmp/osm/golden_i70.json',
    name: 'Golden & I-70 Mountain Gateway, CO',
    subtitle: 'I-70 Exits 256–261 • US-6 • Lookout Mtn Switchbacks • Downtown Golden',
    opts: { maxBuildings: 900, maxPois: 150 },
  },
  {
    id: 'cripple_creek',
    file: '/tmp/osm/cripple_creek.json',
    name: 'Cripple Creek & Phantom Canyon, CO',
    subtitle: 'AdvOSM Flagship 38.7484,-105.0404 • CO-67 • Shelf & Gold Camp Unpaved',
    opts: { maxBuildings: 850, maxPois: 120 },
  },
  {
    id: 'houston_hd',
    file: '/tmp/osm/houston_hd.json',
    name: 'Houston I-45 / I-610 Automotive HD, TX',
    subtitle: 'AdvOSM Zumo HD Ref 29.6257,-95.2210 • Multi-Lane Flyovers & Exits',
    opts: { maxBuildings: 850, maxPois: 130 },
  },
  {
    id: 'sf_hd',
    file: '/tmp/osm/sf_hd.json',
    name: 'San Francisco I-280 / US-101 HD, CA',
    subtitle: 'AdvOSM California Ref 37.7444,-122.3907 • Cesar Chavez & Waterfront',
    opts: { maxBuildings: 900, maxPois: 140 },
  },
];

const compiled = SECTORS.map((s) => {
  const els = JSON.parse(fs.readFileSync(s.file, 'utf8'));
  const sec = compileSector(s, els, s.opts);
  console.log(`${s.id}: roads=${sec.roadMeta.length} bldgs=${sec.bldgMeta.length} water=${sec.waterMeta.length} pois=${sec.pois.length}`);
  return sec;
});

const outTs = `/* eslint-disable */
// AUTO-GENERATED from real OpenStreetMap 0.6 data using AdvOSM classification rules.
// Precision: 1e-5 deg (~1.1m) relative Int16 delta encoding.
export const ADVOSM_SECTOR_SCALE = ${SCALE};
export const ADVOSM_CLS_ORDER = 'ABCDE12345';

export interface EncodedAdvOsmSector {
  id: string;
  name: string;
  subtitle: string;
  cLat: number;
  cLon: number;
  bbox: [number, number, number, number];
  strings: string[];
  roadCoordsB64: string;
  /** [ptCount, clsIdx, warnStrIdx, nameStrIdx, refStrIdx, destStrIdx, exitStrIdx, lanes, turnLanesStrIdx, flags, speedKmh] */
  roadMeta: Array<[number, number, number, number, number, number, number, number, number, number, number]>;
  bldgCoordsB64: string;
  /** [ptCount, heightM, kindCode] */
  bldgMeta: Array<[number, number, number]>;
  waterCoordsB64: string;
  /** [ptCount, nameStrIdx] */
  waterMeta: Array<[number, number]>;
  /** [cat, name, sub, lat, lon] */
  pois: Array<[string, string, string, number, number]>;
}

export const BUILTIN_ADVOSM_SECTORS: EncodedAdvOsmSector[] = ${JSON.stringify(compiled)};
`;

fs.mkdirSync('src/reference/data/geo', { recursive: true });
fs.writeFileSync('src/reference/data/geo/advosmSectors.generated.ts', outTs);
console.log('Wrote src/reference/data/geo/advosmSectors.generated.ts:', (fs.statSync('src/reference/data/geo/advosmSectors.generated.ts').size / 1024).toFixed(1), 'KB');

// Also compile Moab UT into public/samples/moab-arches-advosm.json for 1-tap OTA Wireless Link Download testing!
if (fs.existsSync('/tmp/osm/moab_ota.json')) {
  const moabEls = JSON.parse(fs.readFileSync('/tmp/osm/moab_ota.json', 'utf8'));
  const moabSec = compileSector(
    {
      id: 'moab_ota_pack',
      name: 'Moab & Sand Flats 4x4 Sector, UT',
      subtitle: 'Wireless OTA AdvOSM Pack • US-191 • Slickrock & Downtown Moab',
    },
    moabEls,
    { maxBuildings: 950, maxPois: 150 }
  );
  fs.mkdirSync('public/samples', { recursive: true });
  fs.writeFileSync('public/samples/moab-arches-advosm.json', JSON.stringify({ format: 'ADVOSM_OTA_V1', sector: moabSec }));
  console.log('Wrote public/samples/moab-arches-advosm.json:', (fs.statSync('public/samples/moab-arches-advosm.json').size / 1024).toFixed(1), 'KB');
}
