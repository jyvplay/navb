/** Seeds the PostgreSQL cache from the hash-verified files in /public (same code path as server start). Usage: npx tsx scripts/seed-offline-db.ts */
import { ensureDatabase } from '../src/db/bootstrap';
ensureDatabase().then((r) => { console.log(JSON.stringify(r)); process.exit(0); }).catch((e) => { console.error(e); process.exit(1); });
