#!/usr/bin/env npx tsx
/** Rebuild the Drizzle/PostgreSQL cache from physically present, checksum-verified map files. */
import 'dotenv/config';
import { ensureDatabase } from '../src/db/bootstrap';
import { pool } from '../src/db';

async function main() {
  const result = await ensureDatabase();
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== 'done' || result.regionErrors.length) throw new Error(result.error || 'Verified import incomplete; inspect regionErrors.');
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => pool.end());
