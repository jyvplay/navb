import fs from 'node:fs/promises';
import path from 'node:path';
export const dynamic='force-dynamic';
/** Use Next's own route/dependency manifests. The wrist must not cache desktop-only
 * studio or QR chunks just to relaunch. Fall back to the known-complete bundle on
 * unrecognized build layouts rather than silently shipping a partial offline shell. */
export async function GET(req:Request) {
  const root=path.join(process.cwd(),'.next');
  const entry=new URL(req.url).searchParams.get('entry')==='wrist'?'wrist':'studio';
  const set=new Set<string>();let minimal=false;
  if(entry==='wrist')try {
    const [html,dynamicText]=await Promise.all([
      fs.readFile(path.join(root,'server/app/wrist.html'),'utf8'),
      fs.readFile(path.join(root,'server/app/wrist/page/react-loadable-manifest.json'),'utf8')]);
    const manifest=JSON.parse(dynamicText) as Record<string,{files:string[]}>;
    for(const m of html.matchAll(/\/_next\/static\/[\w.\/~%-]+\.(js|css|woff2)/g))set.add(m[0]);
    const chunks=Object.values(manifest).flatMap(m=>m.files);
    for(const f of chunks)if(/^static\/chunks\/[\w.~%-]+\.(js|css)$/.test(f))set.add('/_next/'+f);
    minimal=chunks.length>0&&set.size>chunks.length;
  }catch{/* Compatible fallback for a different Next build layout. */}
  if(!minimal){
    set.clear();const staticRoot=path.join(root,'static');
    async function walk(dir:string){for(const f of await fs.readdir(dir,{withFileTypes:true})){
      const p=path.join(dir,f.name);if(f.isDirectory())await walk(p);else if(/\.(js|css|woff2)$/.test(p))set.add('/_next/static/'+path.relative(staticRoot,p));
    }}await walk(staticRoot);
  }
  const files=[...set].sort();
  return Response.json({entry,routeScoped:minimal,files,build:(await fs.readFile(path.join(root,'BUILD_ID'),'utf8')).trim()},{headers:{'Cache-Control':'no-store'}});
}
