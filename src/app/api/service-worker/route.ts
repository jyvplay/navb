import fs from 'node:fs/promises';
import path from 'node:path';
export const dynamic='force-dynamic';
export async function GET(request:Request){
  const wrist=new URL(request.url).searchParams.get('entry')==='wrist';
  const [id,script]=await Promise.all([fs.readFile(path.join(process.cwd(),'.next/BUILD_ID'),'utf8'),fs.readFile(path.join(process.cwd(),'public/sw.js'),'utf8')]);
  return new Response(`self.__watchnavBuild=${JSON.stringify(id.trim()+(wrist?'-wrist':'-studio'))};\nself.__watchnavWrist=${wrist};\n${script}`,{headers:{'Content-Type':'application/javascript; charset=utf-8','Cache-Control':'no-cache,no-store','Service-Worker-Allowed':'/'}});
}
