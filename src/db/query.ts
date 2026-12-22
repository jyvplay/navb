import {db} from '@/db';import {sql} from 'drizzle-orm';
/** Adapter for the restored parameterized bulk imports. All values remain bound parameters;
 * only trusted SQL fragments from the application are passed to sql.raw. */
export function databaseQueries(executor:Pick<typeof db,'execute'>=db){return {async query<T=Record<string,unknown>>(statement:string,values:unknown[]=[]):Promise<{rows:T[]}>{const parts=statement.split(/(\$\d+)/g).filter(Boolean).map(t=>/^\$\d+$/.test(t)?sql`${sql.param(values[Number(t.slice(1))-1])}`:sql.raw(t));const result=await executor.execute(sql.join(parts,sql.raw('')));return {rows:(result.rows??[]) as T[]};}};}
export type QueryClient=ReturnType<typeof databaseQueries>;
