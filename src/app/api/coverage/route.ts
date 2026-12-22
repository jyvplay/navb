import { measureInventory } from '@/lib/inventory';
export const dynamic='force-dynamic';
type Inventory=Awaited<ReturnType<typeof measureInventory>>;
let snapshot:Inventory|null=null,expires=0,pending:Promise<Inventory>|null=null;
/** Coalesce concurrent SHA/inventory reads. The measurement timestamp always travels
 * with the data, and database errors are never cached as a successful empty ledger. */
export async function GET(){
  try{
    if(!snapshot||Date.now()>=expires){
      pending??=measureInventory().then(value=>{if(value.database.status==='ok'){snapshot=value;expires=Date.now()+60000;}return value;}).finally(()=>{pending=null;});
      const measured=await pending;
      return Response.json(measured,{headers:{'Cache-Control':'no-store','X-Inventory-Measured-At':measured.measuredAt}});
    }
    return Response.json(snapshot,{headers:{'Cache-Control':'no-store','X-Inventory-Measured-At':snapshot.measuredAt}});
  }catch{return Response.json({error:'The measured inventory is temporarily unavailable.'},{status:503,headers:{'Cache-Control':'no-store','Retry-After':'3'}});}
}
