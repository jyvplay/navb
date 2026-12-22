/* Permanent policy: no full state/continent map downloads on install. Saved user maps survive shell upgrades. */
const wristOnly=self.__watchnavWrist===true;
const SHELL='advosm-watchnav-shell-r39-'+(self.__watchnavBuild||'static'),SAVED='watchnav-explicit-maps-v1',RUNTIME='watchnav-viewed-v3';
const catalogs=['/network-status.json','/places/index.json','/hosted-assets.json','/demo-tiles/index.json','/neighborhoods.json','/neighborhood-demos.json','/coverage.json','/master-map.json','/continental-connectivity.json','/routing/index.json','/routing/seams.json','/tiger/index.json','/city/index.json','/packs/index.json','/scenes/index.json','/terrain/index.json','/structure-cells/index.json','/prisec/index.json','/prisec/connectivity.json'];
const starterAreas=new Set(['golden-center','golden-approach-center','golden-sixth-center','golden-south-table-center']);
const starterImagery=new Set(['region','approach','destination','corridor']);
self.addEventListener('install',e=>e.waitUntil((async()=>{const c=await caches.open(SHELL);const index=await fetch('/api/offline-shell'+(wristOnly?'?entry=wrist':''),{cache:'no-store'});if(!index.ok)throw Error('Shell manifest unavailable');const {files}=await index.json();
 const all=[...new Set([...(wristOnly?['/wrist']:['/','/wrist','/studio/golden-relief.webp']),...files,...catalogs,'/offline.html','/manifest.webmanifest','/icon.svg','/icon-192.png','/icon-512.png','/apple-touch-icon.png',...(wristOnly?[]:['/studio-contours.svg','/fonts/manrope.ttf']),'/raster-refine.worker.js','/raster-gl-refine.js','/raster-edge-model.js','/samples/moab-arches-advosm.json'])];
 for(let i=0;i<all.length;i+=3)await Promise.all(all.slice(i,i+3).map(async u=>{const r=await fetch(u,{cache:'reload'});if(!r.ok)throw Error('Missing shell resource: '+u);await c.put(u,r);}));
 // Optional, checksum-gated starter data capped at 2 MiB. Kept separate from user-saved maps.
 let starterBudget=2*1024*1024;
 async function starter(url, bytes, sha, contentType){
   if(!/^\/(?:demo-tiles|terrain|routing|scenes)\/[a-z0-9_./?=&-]+$/i.test(url)||!Number.isInteger(bytes)||bytes<1||bytes>Math.min(starterBudget,450000)||!/^[a-f0-9]{64}$/.test(sha))return;
   try {
     const r=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(5000)});
     if(!r.ok||!r.body||Number(r.headers.get('content-length'))>bytes){await r.body?.cancel();return;}
     const reader=r.body.getReader(), data=new Uint8Array(bytes);let o=0;
     try{for(;;){const {value,done}=await reader.read();if(done)break;if(o+value.byteLength>bytes){await reader.cancel();return;}data.set(value,o);o+=value.byteLength;}}finally{reader.releaseLock();}
     if(o!==bytes)return;
     const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
     if(actual!==sha)return;
     await c.put(url,new Response(data,{headers:{'Content-Type':contentType,'Content-Length':String(bytes),'X-WatchNav-SHA256':sha}}));
     starterBudget-=bytes;
   }catch{/* optional seed unavailable; cache must never claim partial bytes */}
 }
 try {
   const areas=await(await c.match('/neighborhoods.json')).json();
   for(const a of areas.filter(v=>starterAreas.has(v.id))) {
     for(const [dir,f,b,h] of [['routing',a.file,a.bytes,a.sha256],['routing',a.addrFile,a.addrBytes,a.addrSha256],['scenes',a.sceneFile,a.sceneBytes,a.sceneSha256]]) {
       if(f){const path=`/${dir}/${f}`, versioned=`${path}?sha256=${h}`;await starter(versioned,b,h,'application/octet-stream');const hit=await c.match(versioned);if(hit)await c.put(path,hit);}
     }
   }
   const demo=await(await c.match('/demo-tiles/index.json')).json();
   for(const a of demo.filter(v=>starterImagery.has(v.id)))await starter(a.url,a.bytes,a.sha256,'application/octet-stream');
   const terrain=await(await c.match('/terrain/index.json')).json();
   for(const a of (terrain.tiles||[]).filter(v=>/^\/terrain\/12\/(850|851)\/(1554|1555)\.png$/.test(v.path)))await starter(a.path,a.bytes,a.sha256,'image/png');
 }catch{/* optional starter data */}
 // Tiny bounded metro snapshots, not regional map packs. Check SHA-256 before
 // precaching under the existing footprint API URL; failure is non-fatal.
 try { const doc=await(await c.match('/structure-cells/index.json')).json();
   const hosted=new Set((await(await c.match('/hosted-assets.json')).json()).paths||[]);
   for(const v of (doc.cells||[]).filter(v=>hosted.has(v.path)).slice(0,32)) { try {
     if(!/^\d{1,5},\d{1,5}$/.test(v.cell)||!/^\/structure-cells\/[a-z0-9.-]+\.bin$/.test(v.path)||v.bytes>250000||!/^[a-f0-9]{64}$/.test(v.sha256))continue;
     const r=await fetch(v.path),b=await r.arrayBuffer();if(!r.ok||b.byteLength!==v.bytes)continue;
     const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('');if(sha!==v.sha256)continue;
     const headers={'Content-Type':'application/octet-stream','Content-Length':String(b.byteLength),'X-WatchNav-SHA256':sha,'X-Source':`Bundled snapshot - ${v.source||'mapped footprints'}`,'X-Result-Limited':String(!!v.limited),'X-Feature-Count':String(v.buildings||0),'X-Fetched-At':v.fetchedAt||''};
     await c.put(`/api/footprints?grid=10&cell=${v.cell}`,new Response(b,{headers}));
   } catch { /* optional cell unavailable */ } }
 } catch { /* optional starter library */ }
 await self.skipWaiting();})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const name of await caches.keys())if(name.startsWith('advosm-watchnav-shell-')&&name!==SHELL)await caches.delete(name);await self.clients.claim();})()));
// Session 9: artificial offline mode (flag persisted in its own cache; never rotated) + auto-downloaded USGS tiles.
const SETTINGS='watchnav-settings-v1',OFFKEY='/__watchnav/offline-mode',AUTO='watchnav-auto-tiles-v1';let OFFLINE=null;
async function loadOffline(){try{const r=await(await caches.open(SETTINGS)).match(OFFKEY);OFFLINE=r?(await r.text())==='1':false;}catch{OFFLINE=false;}return OFFLINE;}
loadOffline();
self.addEventListener('message',e=>{if(e.data&&e.data.type==='watchnav-offline'){OFFLINE=!!e.data.on;e.waitUntil(caches.open(SETTINGS).then(c=>c.put(OFFKEY,new Response(OFFLINE?'1':'0'))));}});
async function offlineResponse(req){try{const hit=await caches.match(req,{ignoreVary:true});if(hit)return hit;if(req.mode==='navigate'){const pathname=new URL(req.url).pathname;const r=await(await caches.open(SHELL)).match(pathname==='/wrist'?'/wrist':'/');if(r)return r;}}catch{}return new Response('WatchNav offline mode: network blocked',{status:503,statusText:'Offline mode',headers:{'X-WatchNav-Offline':'1','Content-Type':'text/plain'}});}
self.addEventListener('fetch',e=>{const req=e.request,u=new URL(req.url);
 if(OFFLINE===true){e.respondWith(offlineResponse(req));return;}
 if(req.method==='GET'&&u.hostname==='basemap.nationalmap.gov'&&!req.headers.has('Range')){e.respondWith(caches.open(AUTO).then(c=>c.match(req)).then(h=>h||fetch(req)));return;}
 if(req.method!=='GET'||u.origin!==self.location.origin||req.headers.has('Range'))return;
 const nav=req.mode==='navigate'&&['/','/wrist'].includes(u.pathname),shell=catalogs.includes(u.pathname)||u.pathname.startsWith('/_next/static/')||['/manifest.webmanifest','/icon.svg','/icon-192.png','/icon-512.png','/apple-touch-icon.png','/studio-contours.svg','/studio/golden-relief.webp','/fonts/manrope.ttf','/accelerometer-probe.html'].includes(u.pathname);
  const map=/^\/(?:api\/map-asset\/)?(?:routing|city|tiger|terrain|scenes|packs|demo-tiles|prisec|places)\//.test(u.pathname)||u.pathname.startsWith('/api/map-asset/')||u.pathname==='/api/footprints';if(!nav&&!shell&&!map)return;
 e.respondWith((async()=>{const sc=await caches.open(SHELL);if(nav){try{const r=await fetch(req,{signal:AbortSignal.timeout(2200)});if(r.ok)return r;}catch{}return await sc.match(u.pathname==='/wrist'?'/wrist':'/')||await sc.match('/wrist')||await sc.match('/offline.html')||Response.error();}
 if(catalogs.includes(u.pathname)){try{const fresh=await fetch(req,{cache:'no-store',signal:AbortSignal.timeout(3500)});if(fresh.ok){await sc.put(req,fresh.clone());return fresh;}}catch{}const cachedCat=await sc.match(req,{ignoreSearch:true});if(cachedCat)return cachedCat;}
 if(map){const pinned=await(await caches.open(SAVED)).match(req);if(pinned){const sha=u.searchParams.get('sha256');if(!sha||pinned.headers.get('X-WatchNav-SHA256')===sha)return pinned;}}
 if(map){const seed=await sc.match(req);if(seed)return seed;}
 if(shell){const hit=await sc.match(req,{ignoreSearch:true});if(hit)return hit;}
 const c=await caches.open(RUNTIME);const hit=await c.match(req);if(hit)return hit;
 try{const r=await fetch(req);if(!r.ok)return r;if(shell){await sc.put(req,r.clone());return r;}
 // Only small viewed tiles get transient cache entries. Large map storage is explicit and checksum verified.
 const size=Number(r.headers.get('content-length'));if(size>0&&size<=600000){await c.put(req,r.clone()).catch(()=>{});const keys=await c.keys();for(const k of keys.slice(0,Math.max(0,keys.length-42)))await c.delete(k);}return r;
 }catch{return new Response('Not saved on this device',{status:503});}})());});
