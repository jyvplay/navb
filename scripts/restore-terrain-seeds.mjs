import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const sha=b=>createHash('sha256').update(b).digest('hex');
const index=JSON.parse(await fs.readFile('public/terrain/index.json','utf8'));
if(index.tiles.length>48)throw Error('Terrain seed count exceeds the explicit budget.');
let total=0;const restored=[],unavailable=[];
for(const tile of index.tiles){
  if(!/^\/terrain\/\d{1,2}\/\d{1,6}\/\d{1,6}\.png$/.test(tile.path)||tile.bytes>400000)throw Error('Unexpected terrain seed.');
  const expected='https://s3.amazonaws.com/elevation-tiles-prod/terrarium/'+tile.path.slice('/terrain/'.length);
  if(tile.sourceUrl!==expected)throw Error('Unexpected terrain origin.');
  try {
    let bytes;try{bytes=await fs.readFile(path.join('public',tile.path));}catch{}
    if(!bytes||sha(bytes)!==tile.sha256){
      const r=await fetch(expected,{signal:AbortSignal.timeout(15000),redirect:'error'});
      if(!r.ok)throw Error('HTTP '+r.status);
      if(Number(r.headers.get('content-length'))>400000)throw Error('Oversize seed');
      bytes=Buffer.from(await r.arrayBuffer());
    }
    if(bytes.length!==tile.bytes||sha(bytes)!==tile.sha256||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Source checksum/PNG verification failed.');
    total+=bytes.length;if(total>8*1024*1024)throw Error('Total terrain seed budget exceeded.');
    const target=path.join('public',tile.path);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes);
    restored.push({path:tile.path,bytes:bytes.length,sha256:tile.sha256});
  }catch(e){unavailable.push({path:tile.path,reason:String(e)});}
}
await fs.writeFile('docs/terrain-restoration.json',JSON.stringify({checkedAt:new Date().toISOString(),source:index.source,bytes:total,restored,unavailable,note:'Bounded source DEM seeds, not a survey, full-resolution continent, or offline road graph.'},null,2)+'\n');
console.log(JSON.stringify({verified:restored.length,bytes:total,unavailable}));
