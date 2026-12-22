// An attributed decorative terrain plate, derived from the actual Golden-area elevation raster.
// It is not a navigable map or a replacement for the on-watch georeferenced renderer.
import fs from 'node:fs';
import sharp from 'sharp';
import crypto from 'node:crypto';
const tiles=[];
for (let y=1554;y<=1555;y++) for(let x=849;x<=850;x++) {
 const path=`public/terrain/12/${x}/${y}.png`, url=`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/${x}/${y}.png`;
 let raw;
 if(fs.existsSync(path))raw=fs.readFileSync(path);
 else {const r=await fetch(url,{signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error(`DEM ${r.status}`); raw=Buffer.from(await r.arrayBuffer());if(raw.length>400000)throw Error('Unexpected DEM size');}
 const data=await sharp(raw).removeAlpha().raw().toBuffer({resolveWithObject:true});
 if(data.info.width!==256||data.info.height!==256||data.info.channels!==3)throw Error('Unexpected source raster');
 tiles.push({x,y,raw:data.data,url,sha256:crypto.createHash('sha256').update(raw).digest('hex')});
}
const dem=new Float64Array(512*512);
for (const t of tiles)for(let j=0;j<256;j++)for(let i=0;i<256;i++){
 const k=(j*256+i)*3; dem[((t.y-1554)*256+j)*512+(t.x-849)*256+i]=t.raw[k]*256+t.raw[k+1]+t.raw[k+2]/256-32768;
}
function sample(x,y){x=Math.max(0,Math.min(510,x));y=Math.max(0,Math.min(510,y));const i=Math.floor(x),j=Math.floor(y),a=x-i,b=y-j;return (1-b)*((1-a)*dem[j*512+i]+a*dem[j*512+i+1])+b*((1-a)*dem[(j+1)*512+i]+a*dem[(j+1)*512+i+1]);}
const w=1440,h=960,image=Buffer.alloc(w*h*3);const at=(x,y)=>sample(20+x*.315,36+y*.315);
for(let y=0;y<h;y++)for(let x=0;x<w;x++){
 const z=at(x,y),sx=(at(x+1,y)-at(x-1,y))/2,sy=(at(x,y+1)-at(x,y-1))/2;
 const slope=Math.max(.15,Math.hypot(sx,sy));const dist=Math.abs(z/25-Math.round(z/25))*25/slope;
 const major=Math.round(z/25)%4===0,ink=Math.max(0,1-dist/(major?1.65:1.0));
 const shade=Math.max(-12,Math.min(12,(-sx-sy)*1.9));
 const noise=(((x*3457+y*9719)^((x*y)%1249))%21)/21-0.5;
 const tone=shade+noise*2.5+ink*(major?41:25);
 const v=(y*w+x)*3;image[v]=35+tone*1.02;image[v+1]=43+tone;image[v+2]=33+tone*.75;
}
const labels=[];
for(const [x,y] of [[137,195],[210,484],[77,764],[1201,172],[1284,449],[1226,769],[480,86],[860,893]]){
 let px=x,py=y,best=Infinity;for(let i=-20;i<20;i++)for(let j=-20;j<20;j++){const v=at(x+i,y+j),d=Math.abs(v-Math.round(v/100)*100);if(d<best){best=d;px=x+i;py=y+j;}}
 const z=100*Math.round(at(px,py)/100);let a=Math.atan2(-(at(px+2,py)-at(px-2,py)),at(px,py+2)-at(px,py-2))*180/Math.PI;if(a>90)a-=180;if(a< -90)a+=180;
 labels.push(`<text x="${px}" y="${py}" transform="rotate(${a.toFixed(1)} ${px} ${py})" fill="#a9b297" stroke="#303b2d" stroke-width="4" paint-order="stroke" font-size="12" font-family="monospace" letter-spacing="1.2">${z}</text>`);
}
const svg=Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">${labels.join('')}</svg>`);
fs.mkdirSync('public/studio',{recursive:true});await sharp(image,{raw:{width:w,height:h,channels:3}}).composite([{input:svg}]).webp({quality:88,effort:6}).toFile('public/studio/golden-relief.webp');
fs.writeFileSync('docs/studio-terrain-source.json',JSON.stringify({type:'Decorative topographic plate, not used for routing',intervalMetres:25,source:'Mapzen / Tilezen Terrarium, AWS Open Data; USGS 3DEP and other sources as covered.',tiles:tiles.map(({x,y,url,sha256})=>({x,y,url,sha256}))},null,2));
console.log('Terrain plate rendered from four real DEM tiles.');
