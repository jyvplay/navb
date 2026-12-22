export type RoutingKind = 'roads' | 'route';
export interface RoutingRecord<T = unknown> { key: string; kind: RoutingKind; bytes: number; savedAt: number; data: T; bbox?: [number, number, number, number]; label?: string; }
export type RoutingMetadata = Omit<RoutingRecord<never>, 'data'>;
const DB_NAME = 'advosm_routing_v2', STORE_NAME = 'records';
const MAX_BYTES = 64 * 1024 * 1024, MAX_RECORDS = 512;
let databasePromise: Promise<IDBDatabase> | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();
function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable in this browser.'));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'key' }); };
    request.onsuccess = () => { const db=request.result; db.onversionchange=()=>{db.close();databasePromise=null;}; resolve(db); };
    request.onerror = () => reject(request.error ?? new Error('Could not open local routing storage.'));
    request.onblocked = () => reject(new Error('Routing storage upgrade is blocked by another open tab.'));
  });
  databasePromise.catch(() => { databasePromise = null; });
  return databasePromise;
}
function requestValue<T>(request: IDBRequest<T>): Promise<T> { return new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error??new Error('Local storage request failed.'));}); }
function transactionDone(tx: IDBTransaction): Promise<void> { return new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error??new Error('Local transaction aborted.'));tx.onerror=()=>reject(tx.error??new Error('Local transaction failed.'));}); }
async function allRecords(): Promise<RoutingRecord[]> { const db=await openDatabase(),tx=db.transaction(STORE_NAME,'readonly'),rows=await requestValue(tx.objectStore(STORE_NAME).getAll()) as RoutingRecord[];await transactionDone(tx);return rows; }
export async function getRoutingRecord<T = unknown>(key:string):Promise<RoutingRecord<T>|null>{if(!key||key.length>512)return null;const db=await openDatabase(),tx=db.transaction(STORE_NAME,'readonly'),row=await requestValue(tx.objectStore(STORE_NAME).get(key)) as RoutingRecord<T>|undefined;await transactionDone(tx);return row??null;}
export async function listRoutingRecords(kind?:RoutingKind):Promise<RoutingMetadata[]>{return (await allRecords()).filter(r=>!kind||r.kind===kind).map(({data:_data,...meta})=>meta).sort((a,b)=>b.savedAt-a.savedAt);}
export async function putRoutingRecord<T>(record:RoutingRecord<T>):Promise<void>{
  if(!record.key||record.key.length>512||!['roads','route'].includes(record.kind))throw new Error('Invalid local routing record.');
  const bytes=Number.isFinite(record.bytes)&&record.bytes>=0?record.bytes:new TextEncoder().encode(JSON.stringify(record.data)).byteLength;
  if(bytes>MAX_BYTES)throw new Error('This route pack exceeds the 64 MiB storage budget.');
  const safe={...record,bytes,savedAt:Number.isFinite(record.savedAt)?record.savedAt:Date.now()};
  const operation=writeQueue.then(async()=>{
    const records=await allRecords(),existing=records.find(r=>r.key===safe.key);let used=records.reduce((n,r)=>n+r.bytes,0)-(existing?.bytes??0);
    const oldest=records.filter(r=>r.key!==safe.key).sort((a,b)=>a.savedAt-b.savedAt),remove:string[]=[];
    while(used+bytes>MAX_BYTES||records.length-remove.length>=MAX_RECORDS){const row=oldest.shift();if(!row)throw new Error('Local routing storage is full; delete saved data first.');remove.push(row.key);used-=row.bytes;}
    const db=await openDatabase(),tx=db.transaction(STORE_NAME,'readwrite'),store=tx.objectStore(STORE_NAME);for(const key of remove)store.delete(key);store.put(safe);await transactionDone(tx);
  });writeQueue=operation.catch(()=>undefined);await operation;
}
export async function deleteRoutingRecord(key:string):Promise<void>{const db=await openDatabase(),tx=db.transaction(STORE_NAME,'readwrite');tx.objectStore(STORE_NAME).delete(key);await transactionDone(tx);}
export async function savePreparedRoute(key:string,route:unknown):Promise<void>{const json=JSON.stringify(route),value=route as {destLabel?:string};await putRoutingRecord({key,kind:'route',label:value?.destLabel,bytes:new TextEncoder().encode(json).byteLength,savedAt:Date.now(),data:route});}
export async function loadPreparedRoute<T = import('../types/navigation').ComputedRoute>(key:string):Promise<T|null>{const record=await getRoutingRecord<T>(key);return record?.kind==='route'?record.data:null;}
