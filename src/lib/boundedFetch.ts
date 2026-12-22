export async function readBounded(res:Response,limit:number):Promise<Uint8Array<ArrayBuffer>> {
  if (!res.ok || !res.body) throw new Error(`Source HTTP ${res.status}`);
  if(Number(res.headers.get('content-length'))>limit){await res.body.cancel();throw new Error('Source exceeds memory budget');}
  const rd=res.body.getReader();const chunks:Uint8Array[]=[];let n=0;
  try{for(;;){const {done,value}=await rd.read();if(done)break;n+=value.byteLength;if(n>limit){await rd.cancel();throw new Error('Source exceeds memory budget');}chunks.push(value);}}finally{rd.releaseLock();}
  const out=new Uint8Array(n);let o=0;for(const c of chunks){out.set(c,o);o+=c.length;}return out;
}
