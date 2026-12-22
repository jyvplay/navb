#!/usr/bin/env node
/** Start an opt-in temporary Cloudflare link and VERIFY the public response. No fake success on registration.
 * Prerequisite: a production server is already running. `node scripts/hardware-link.mjs --port=3000`
 * Anyone with the URL can access the app. Use a named tunnel/access policy for sensitive deployments.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
const port=Number((process.argv.find(x=>x.startsWith('--port='))||'--port=3000').split('=')[1]);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid local port');
const base=`http://127.0.0.1:${port}`;
const health=await fetch(base+'/api/health',{signal:AbortSignal.timeout(10000)}).then(r=>r.json());
if(health.service!=='watchnav-studio'||health.ok!==true)throw Error('Local WatchNav production server is not ready');
const bin=process.env.CLOUDFLARED_BIN||'cloudflared';
if(spawnSync(bin,['--version']).status!==0)throw Error('Install cloudflared first: https://developers.cloudflare.com/tunnel/downloads/');
fs.mkdirSync('.runtime',{recursive:true});
const log=path.resolve('.runtime/cloudflared.log'),fd=fs.openSync(log,'w');
const child=spawn(bin,['tunnel','--no-autoupdate','--protocol','http2','--http-host-header',`localhost:${port}`,'--url',base],{detached:true,stdio:['ignore',fd,fd]});
child.unref();fs.closeSync(fd);
let url;
for(let i=0;i<80;i++){
 await new Promise(r=>setTimeout(r,1000));
 const logs=fs.readFileSync(log,'utf8');
 url=logs.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)?.at(-1);
 if(url)break;
 if(/provisioning failed|Tunnelstore request failed/.test(logs))break;
}
if(!url){try{process.kill(child.pid);}catch{}throw Error('Cloudflare did not provision a URL. Inspect .runtime/cloudflared.log. No public link published.');}
const receipt={url:url+'/wrist?wearable=1&entry=complication',origin:url,pid:child.pid,createdAt:new Date().toISOString(),verified:false,reason:'not checked'};
for(let i=0;i<8;i++){
 try{
   const h=await fetch(url+'/api/health',{signal:AbortSignal.timeout(15000)});const data=await h.json();
   const wrist=await fetch(receipt.url,{signal:AbortSignal.timeout(15000)});const html=await wrist.text();
   if(data.ok!==true||data.service!=='watchnav-studio'||!wrist.ok||!html.includes('WatchNav Studio')||/preview unavailable|only available on arena|only available on arean/i.test(html))throw Error('Public origin returned a preview gate or wrong app');
   receipt.verified=true;receipt.reason='Public health JSON and wrist HTML checked';break;
 }catch(e){receipt.reason=String(e.message);await new Promise(r=>setTimeout(r,2000));}
}
fs.writeFileSync('.runtime/device-link.json',JSON.stringify(receipt,null,2));
console.log(JSON.stringify(receipt,null,2));
if(!receipt.verified){console.error('NOT VERIFIED: do not present this URL as a working hardware link. Use the portable Docker export on your own machine if the preview platform blocks external access.');process.exitCode=1;}
