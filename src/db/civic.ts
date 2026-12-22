import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { decodeCivicPack, type CivicManifest } from '@/reference/engine/civicPlaces';
import type { QueryClient } from './query';

async function verifiedPlaceManifest(
  key: 'cityhalls' | 'pharmacy24' | 'museums',
  pattern: RegExp,
): Promise<(CivicManifest & { verified: true }) | null> {
  try {
    const m: CivicManifest | undefined = JSON.parse(await fs.readFile('public/places/index.json', 'utf8'))[key];
    if (!m || !pattern.test(m.path) || m.bytes > 2 * 1048576) return null;
    const bytes = await fs.readFile('public' + m.path);
    if (bytes.length !== m.bytes || createHash('sha256').update(bytes).digest('hex') !== m.sha256) return null;
    const rows = decodeCivicPack(bytes, m.rawBytes);
    if (rows.length !== m.records || rows.filter(r => (r.number && r.street) || r.full).length !== m.withTaggedAddress) return null;
    return { ...m, verified: true };
  } catch { return null; }
}

export async function verifiedCivicManifest(): Promise<(CivicManifest & { verified: true }) | null> {
  return verifiedPlaceManifest('cityhalls', /^\/places\/us-cityhalls\.[a-f0-9]{12}\.bin$/);
}

export async function verifiedPharmacy24Manifest(): Promise<(CivicManifest & { verified: true }) | null> {
  return verifiedPlaceManifest('pharmacy24', /^\/places\/na-pharmacy24\.[a-f0-9]{12}\.bin$/);
}
export async function verifiedMuseumsManifest(): Promise<(CivicManifest & { verified: true }) | null> {
  return verifiedPlaceManifest('museums', /^\/places\/na-museums\.[a-f0-9]{12}\.bin$/);
}

/** Only checked local assets can seed this inventory. Part of the normal Drizzle import transaction. */
export async function seedCivicPlaces(client: QueryClient): Promise<number> {
  // Civic maps are optional. An omitted or invalid attachment must not roll back
  // the independently verified road/address import transaction.
  const m = await verifiedCivicManifest();
  if (!m) return 0;
  const bytes=await fs.readFile('public'+m.path);
  if(bytes.length!==m.bytes||createHash('sha256').update(bytes).digest('hex')!==m.sha256)throw Error('Civic checksum mismatch');
  const rows=decodeCivicPack(bytes,m.rawBytes);if(rows.length!==m.records)throw Error('Civic record count mismatch');
  const previous=await client.query<{source:string}>('SELECT source FROM road_stats WHERE key = $1',['civic:us-townhalls']);
  const hashKey=`OSM_CIVIC_US sha256:${m.sha256}`;
  if(previous.rows[0]?.source===hashKey)return rows.length;
  await client.query('DELETE FROM poi_places WHERE region = $1',['us-cityhalls']);
  for(let i=0;i<rows.length;i+=1000){
    const batch=rows.slice(i,i+1000).map(r=>({osm_type:r.type,osm_id:r.id,name:r.name||null,lat:r.lat,lon:r.lon,housenumber:r.number||null,street:r.street||null,city:r.city||null,postcode:r.postcode||null,full_address:r.full||null}));
    await client.query(`INSERT INTO poi_places (osm_type,osm_id,category,subtype,name,lat,lon,housenumber,street,city,postcode,full_address,region,source)
      SELECT osm_type,osm_id,'cityhall','townhall',name,lat,lon,housenumber,street,city,postcode,full_address,'us-cityhalls','OSM_CIVIC_US'
      FROM jsonb_to_recordset($1::jsonb) AS x(osm_type text,osm_id bigint,name text,lat float8,lon float8,housenumber text,street text,city text,postcode text,full_address text)
      ON CONFLICT (osm_type,osm_id) DO UPDATE SET category=excluded.category,subtype=excluded.subtype,name=excluded.name,lat=excluded.lat,lon=excluded.lon,housenumber=excluded.housenumber,street=excluded.street,city=excluded.city,postcode=excluded.postcode,full_address=excluded.full_address,region=excluded.region,source=excluded.source`,[JSON.stringify(batch)]);
  }
  await client.query(`INSERT INTO road_stats (key,label,source) VALUES ($1,$2,$3) ON CONFLICT(key) DO UPDATE SET label=excluded.label,source=excluded.source,updated_at=now()`,['civic:us-townhalls',`${rows.length} mapped townhall POIs, not road coverage`,hashKey]);
  return rows.length;
}

/** Seeds the dedicated compact North America 24-hour pharmacy directory when SHA-256 verified. */
export async function seedPharmacy24Places(client: QueryClient): Promise<number> {
  const m = await verifiedPharmacy24Manifest();
  if (!m) return 0;
  const bytes = await fs.readFile('public' + m.path);
  const rows = decodeCivicPack(bytes, m.rawBytes);
  if (rows.length !== m.records) return 0;
  const previous = await client.query<{ source: string }>('SELECT source FROM road_stats WHERE key = $1', ['civic:na-pharmacy24']);
  const hashKey = `OSM_PHARMACY24_NA sha256:${m.sha256}`;
  if (previous.rows[0]?.source === hashKey) return rows.length;
  await client.query('DELETE FROM poi_places WHERE region = $1', ['na-pharmacy24']);
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = rows.slice(i, i + 1000).map(r => ({
      osm_type: r.type, osm_id: r.id, name: r.name || null, lat: r.lat, lon: r.lon,
      housenumber: r.number || null, street: r.street || null, city: r.city || null,
      postcode: r.postcode || null, full_address: r.full || null,
    }));
    await client.query(
      `INSERT INTO poi_places (osm_type,osm_id,category,subtype,name,lat,lon,housenumber,street,city,postcode,full_address,region,source)
       SELECT osm_type,osm_id,'pharmacy24','pharmacy_24h',name,lat,lon,housenumber,street,city,postcode,full_address,'na-pharmacy24','OSM_PHARMACY24_NA'
       FROM jsonb_to_recordset($1::jsonb) AS x(osm_type text,osm_id bigint,name text,lat float8,lon float8,housenumber text,street text,city text,postcode text,full_address text)
       ON CONFLICT (osm_type,osm_id) DO UPDATE SET category=excluded.category,subtype=excluded.subtype,name=excluded.name,lat=excluded.lat,lon=excluded.lon,housenumber=excluded.housenumber,street=excluded.street,city=excluded.city,postcode=excluded.postcode,full_address=excluded.full_address,region=excluded.region,source=excluded.source`,
      [JSON.stringify(batch)],
    );
  }
  await client.query(
    `INSERT INTO road_stats (key,label,source) VALUES ($1,$2,$3) ON CONFLICT(key) DO UPDATE SET label=excluded.label,source=excluded.source,updated_at=now()`,
    ['civic:na-pharmacy24', `${rows.length} mapped 24-hour pharmacies across North America, not road coverage`, hashKey],
  );
  return rows.length;
}

/** Seeds museum records as POIs without merging address records into the residential address table. */
export async function seedMuseums(client: QueryClient): Promise<number> {
  const m = await verifiedMuseumsManifest();
  if (!m) return 0;
  const bytes = await fs.readFile('public' + m.path);
  const rows = decodeCivicPack(bytes, m.rawBytes);
  if (rows.length !== m.records) return 0;
  const previous = await client.query<{source:string}>('SELECT source FROM road_stats WHERE key=$1',['civic:na-museums']);
  const hashKey = `OSM_NA_MUSEUMS sha256:${m.sha256}`;
  if (previous.rows[0]?.source === hashKey) return rows.length;
  await client.query('DELETE FROM poi_places WHERE region=$1',['na-museums']);
  for (let i=0;i<rows.length;i+=1000) {
    const batch=rows.slice(i,i+1000).map(r=>({osm_type:r.type,osm_id:r.id,name:r.name||null,lat:r.lat,lon:r.lon,subtype:r.category||'museum',housenumber:r.number||null,street:r.street||null,city:r.city||null,postcode:r.postcode||null,full_address:r.full||null}));
    await client.query(
      `INSERT INTO poi_places (osm_type,osm_id,category,subtype,name,lat,lon,housenumber,street,city,postcode,full_address,region,source)
       SELECT osm_type,osm_id,'landmark',subtype,name,lat,lon,housenumber,street,city,postcode,full_address,'na-museums','OSM_NA_MUSEUMS'
       FROM jsonb_to_recordset($1::jsonb) AS x(osm_type text,osm_id bigint,name text,lat float8,lon float8,subtype text,housenumber text,street text,city text,postcode text,full_address text)
       ON CONFLICT (osm_type,osm_id) DO UPDATE SET category=excluded.category,subtype=excluded.subtype,name=excluded.name,lat=excluded.lat,lon=excluded.lon,housenumber=excluded.housenumber,street=excluded.street,city=excluded.city,postcode=excluded.postcode,full_address=excluded.full_address,region=excluded.region,source=excluded.source`,
      [JSON.stringify(batch)],
    );
  }
  await client.query(`INSERT INTO road_stats(key,label,source) VALUES($1,$2,$3) ON CONFLICT(key) DO UPDATE SET label=excluded.label,source=excluded.source,updated_at=now()`,['civic:na-museums',`${rows.length} OSM museum and gallery POIs; not completeness`,hashKey]);
  return rows.length;
}
