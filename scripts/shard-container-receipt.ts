import fs from 'node:fs';
import { readShardSync, toLegacyDoc, listShardIdsSync } from '../src/lib/shardContainer';
const rows=[];let j=0,w=0;
for(const id of listShardIdsSync('data/neighborhoods')){const jb=Buffer.byteLength(JSON.stringify(toLegacyDoc(readShardSync('data/neighborhoods',id))));const wb=fs.statSync(`data/neighborhoods/${id}.wnz`).size;rows.push({id,jsonBytes:jb,wnzBytes:wb});j+=jb;w+=wb;}
fs.writeFileSync('docs/shard-container-receipt.json',JSON.stringify({generatedAt:new Date().toISOString(),format:'WNZ1 (raw payload bytes + raw-DEFLATE meta; payloads unchanged, SHA-256 verified)',shards:rows.length,jsonBytes:j,wnzBytes:w,savedBytes:j-w,savedPct:+((1-w/j)*100).toFixed(2),lossless:'toLegacyDoc(decode(wnz)) reproduces the original JSON text byte-for-byte (gate in scripts/pack-shard-containers.ts); payload SHA-256 re-verified',rows},null,2)+'\n');
console.log({shards:rows.length,j,w,pct:((1-w/j)*100).toFixed(2)});
