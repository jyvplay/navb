import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

// Optional live Esri/USGS probe. Third-party availability is not a release healthcheck.
await (async()=>{
 const browser=await chromium.launch({headless:true});
 try {
 const ctx=await browser.newContext({viewport:{width:308,height:376},deviceScaleFactor:2,ignoreHTTPSErrors:true});
 const p=await ctx.newPage(); const failures=[]; const requested=new Set(),decoded=new Set();
 p.on('pageerror',e=>failures.push(e.message));
 p.on('request',r=>{ if(r.url().includes('World_Imagery')) requested.add(r.url()); });
 p.on('response',r=>{ if(r.url().includes('World_Imagery')&&r.ok()) decoded.add(r.url()); });
 await p.goto(process.env.APP_URL || 'http://localhost:3000/');
 await p.locator('[data-watch-viewport=compact]').waitFor();
 await p.getByRole('button',{name:'MAPS',exact:true}).click();
 await p.getByRole('button',{name:'Satellite',exact:true}).click();
 await p.getByRole('button',{name:'Topo',exact:true}).click();
 await p.getByLabel('Terrain relief multiplier').selectOption('1.25');
 await p.getByRole('button',{name:'Close',exact:true}).click();
 await p.getByRole('button',{name:'NAV',exact:true}).click();
 await p.locator('.watch-sheet').getByRole('button',{name:'DEMO',exact:true}).click();
 await p.getByRole('button',{name:/Green Level Church · Route controls/}).click();
 await p.getByRole('button',{name:'Pause demo',exact:true}).click();
 for(let i=0;i<5;i++) await p.getByRole('button',{name:/zoom in/i}).first().click();
 await p.waitForTimeout(4800);
 const near=await p.evaluate(()=>window.__advosm3d);
 await mkdir('test-results',{recursive:true});
 await p.screenshot({path:'test-results/watchnav-live-close.png'});
 await p.getByRole('button',{name:'NAV',exact:true}).click();
 await p.locator('.watch-sheet').getByRole('button',{name:'DEMO',exact:true}).click();
 await p.locator('[data-demo-controls]').getByRole('button',{name:'8×',exact:true}).click();
 await p.getByRole('button',{name:'Close',exact:true}).click();
 await p.getByRole('button',{name:'Resume demo',exact:true}).click();
 const stats=[];
 for(let i=0;i<14;i++){await p.waitForTimeout(210);stats.push(await p.evaluate(()=>({...window.__advosm3d})));}
 const times=stats.map(x=>x.frameMs).sort((a,b)=>a-b);
 const metrics = {zoom:near?.targetImageryZoom,relief:near?.terrainExag,pixelsNativeZ19:[...decoded].filter(url=>url.includes('/tile/19/')).length,requestedZ19:[...requested].filter(url=>url.includes('/tile/19/')).length,closeDetailFaces:near.closeDetailFaces,textureRows:near.imageryRowsPainted,nearRouteSigns:Math.max(...stats.map(x=>x.routeSigns??0)),frameMedian:times[Math.floor(times.length/2)],frameMax:times.at(-1),horizonDistinct:[...new Set(stats.map(x=>x.cameraHorizonY))],moving:stats[0].cameraLat!==stats.at(-1).cameraLat,errors:failures};
 console.log(JSON.stringify(metrics));
 await writeFile('test-results/closeup-render-metrics.json',JSON.stringify(metrics,null,2)+'\n');
 if (failures.length || metrics.zoom !== 19 || !metrics.moving) process.exitCode = 1;
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
