import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const paths=[];
async function walk(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())await walk(p);else paths.push('/'+path.relative('public',p));}}
await walk('public');
async function verified(file,bytes,hash){if(!file||!paths.includes(file)||!hash)return false;try{const b=await fs.readFile(path.join('public',file));return b.length===bytes&&createHash('sha256').update(b).digest('hex')===hash;}catch{return false;}}
const tiger=JSON.parse(await fs.readFile('public/tiger/index.json','utf8'));
for(const row of tiger.counties){row.referenceInstalled??=row.installed;row.installed=await verified(row.file,row.bytes,row.sha256);}
await fs.writeFile('public/tiger/index.json',JSON.stringify(tiger,null,2)+'\n');
// State graph catalogs contain historical/reference flags. A state is installed here only if
// its exact graph payload exists on this deployment and its size + SHA-256 match the catalog.
const routing=JSON.parse(await fs.readFile('public/routing/index.json','utf8'));
for(const row of routing.regions){
  if(row.scope==='neighborhood'||!row.file)continue;
  row.referenceInstalled??=row.installed;
  row.installed=await verified(`/routing/${row.file}`,row.bytes,row.sha256);
  row.addressInstalled=Boolean(row.addrFile&&await verified(`/routing/${row.addrFile}`,row.addrBytes,row.addrSha256));
}
await fs.writeFile('public/routing/index.json',JSON.stringify(routing,null,2)+'\n');
await fs.writeFile('public/hosted-assets.json',JSON.stringify({measuredAt:new Date().toISOString(),paths:paths.filter(p=>/\.(bin|prz2|png|jpgs|wnz|deflate)$/.test(p)).sort(),note:'Paths physically hosted on this deployment, not a browser cache receipt. Neighborhood parts are decoded from separately hash-verified containers.'},null,2)+'\n');
const verifiedUS = tiger.counties.filter(c => c.installed && /^\d{5}$/.test(c.fips));
await fs.writeFile('public/tiger/national-audit.json',JSON.stringify({status:'partial-deployment',measuredAt:new Date().toISOString(),hostedCounties:verifiedUS.length,countySourceDirectory:tiger.directoryCount,sourceLineFeatures:verifiedUS.reduce((n,c)=>n+(c.roads||0),0),note:'Only the listed county files are locally hosted. The upstream national audit in docs/REFERENCE_TIGER_AUDIT.json is historical and does not certify this deployment. See /api/coverage.'},null,2)+'\n');
const cityModule='src/reference/data/geo/cityMainStreets.generated.ts';
let citySource=await fs.readFile(cityModule,'utf8');
const match=citySource.match(/export const CITY_SECTOR_INDEX: CitySectorIndexEntry\[\] = (\[[\s\S]*?\]);/);
if(!match)throw Error('City source catalog format changed.');
const cities=JSON.parse(match[1]);
for(const row of cities)row.installed=await verified(row.asset?.path,row.asset?.bytes,row.asset?.sha256);
const installed=cities.filter(c=>c.installed);
citySource=citySource.replace(match[0],'export const CITY_SECTOR_INDEX: CitySectorIndexEntry[] = '+JSON.stringify(cities)+';');
citySource=citySource.replace(/export const CITY_STORE_TOTALS = [^\n]+;/,'export const CITY_STORE_TOTALS = '+JSON.stringify({sectors:cities.length,installed:installed.length,roads:installed.reduce((n,c)=>n+c.roads,0),bytes:installed.reduce((n,c)=>n+c.asset.bytes,0),rawJsonBytes:null,note:'Actual size/hash-verified local files only; source catalogs are not installed payloads.'})+';');
await fs.writeFile(cityModule,citySource);
console.log('Reconciled actual hosted assets; TIGER installed:',tiger.counties.filter(c=>c.installed).length,'city binaries:',installed.length);

await fs.writeFile('public/city/index.json', JSON.stringify({version:1,measuredAt:new Date().toISOString(),sectors:cities,files:cities.map(c=>c.asset.path),installedFiles:installed.map(c=>c.asset.path)},null,2)+'\n');
