import {readBounded} from './boundedFetch';
let retryAt=0,active=0;
export class SourcePause extends Error {readonly status=429;}
/** Shared, polite read budget across neighborhood footprints and on-demand city excerpts. */
export async function osmWindow(box:string,signal?:AbortSignal){if(Date.now()<retryAt||active>=4)throw new SourcePause('OSM source is cooling down. Saved maps remain available.');active++;
 try{const r=await fetch('https://api.openstreetmap.org/api/0.6/map.json?bbox='+box,{cache:'no-store',headers:{Accept:'application/json','User-Agent':'WatchNav/26 bounded map preview'},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000)});
 if(r.status===429||r.status===509){const h=r.headers.get('retry-after');const wait=h&&/^\d+$/.test(h)?Number(h)*1000:h?Date.parse(h)-Date.now():300000;retryAt=Date.now()+Math.max(60000,Number.isFinite(wait)?wait:300000);await r.body?.cancel();throw new SourcePause('OSM source rate-limited; try again later.');}
 return JSON.parse(new TextDecoder().decode(await readBounded(r,5*1048576)));
 }finally{active--;}}
