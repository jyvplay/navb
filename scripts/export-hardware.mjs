#!/usr/bin/env node
/** Portable source + published map payloads; deliberately excludes credentials, DB, runtime links, and caches. */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
fs.mkdirSync('public/exports',{recursive:true});
const file='public/exports/watchnav-hardware.tar.gz';
const include=['tools','test-fixtures','.gitignore','src','public','data','scripts','docs','README.md','Dockerfile','.dockerignore','compose.hardware.yml','next.config.ts','tsconfig.json','package.json','package-lock.json','postcss.config.mjs','eslint.config.mjs','drizzle.config.json'];
const exclude=['*/__pycache__','*.pyc','data/civic/*-tiles','public/exports','data/geofabrik/*.osm.pbf*','data/geofabrik/*/ways.jsonl.gz','data/geofabrik/*/addresses.jsonl.gz','data/geofabrik/*/restrictions.jsonl.gz','.env','.env.*','.runtime','node_modules','.next','.git','test-results'];
const result=spawnSync('tar',['-czf',file,...exclude.map(s=>'--exclude='+s),...include],{stdio:'inherit'});
if(result.status!==0)process.exit(result.status||1);
const inspect=spawnSync('tar',['-tzf',file],{encoding:'utf8',maxBuffer:8*1048576});
if(inspect.status!==0||inspect.stdout.split('\n').some(p=>/(^|\/)(\.env(?:\..*)?|\.runtime|node_modules|\.git)(\/|$)/.test(p)))throw Error('Unsafe export content');
const hash=crypto.createHash('sha256');for await(const b of fs.createReadStream(file))hash.update(b);
const manifest={generatedAt:new Date().toISOString(),path:'/exports/watchnav-hardware.tar.gz',bytes:fs.statSync(file).size,sha256:hash.digest('hex'),start:'bash scripts/hardware-test.sh',requires:'Docker Desktop / Docker Compose on your computer',includes:'Production source and verified public map payloads; no user database or secrets',excludes:exclude,note:'Docker orchestration is supplied but not executed in this sandbox; type checking and the Node production build are tested separately.'};
fs.writeFileSync('public/exports/index.json',JSON.stringify(manifest,null,2));
console.log(JSON.stringify(manifest));
