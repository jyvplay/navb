import { measureInventory } from '../src/lib/inventory';
import fs from 'node:fs/promises';
async function main(){
 const d=await measureInventory();
 if(d.database.status!=='ok')throw Error('Database unavailable: refusing to publish a zero-row snapshot.');
 const current={...d.ledger,measurement:{schemaVersion:1,databaseStatus:d.database.status,measuredAt:d.measuredAt,source:'PostgreSQL via Drizzle and local asset SHA-256 verification'}};
 const text=JSON.stringify(current,null,2)+'\n';
 for(const name of ['public/coverage.json','test-results/ledger-snapshot.json']){
  await fs.writeFile(name+'.tmp',text);await fs.rename(name+'.tmp',name);
 }
 console.log(JSON.stringify({measuredAt:d.measuredAt,database:d.database,files:d.files,share:d.realWorldShare},null,2));
}
main().then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1)});
