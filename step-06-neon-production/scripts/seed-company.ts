/** npm run db:seed -- step06 <company ID>    Copies the demo sales into one company. */
import { addressFromArgs, readSql, withClient } from "./database.ts";

const orgId = process.argv[3];
if (!orgId) throw new Error("Give the company ID to copy the demo sales into");
const statements = (await readSql("copy-demo-company.sql")).split(/;\s*$/m).filter((sql) => sql.trim());

await withClient(addressFromArgs(), async (client) => {
  await client.query("BEGIN"); // If one statement fails, closing the connection undoes them all.
  for (const sql of statements) await client.query(sql, sql.includes("$1") ? [orgId] : []);
  const { rows } = await client.query<{ orders: number }>("SELECT count(*)::int AS orders FROM orders WHERE org_id = $1", [orgId]);
  await client.query("COMMIT");
  console.log(`The company now has ${rows[0]?.orders} orders.`);
});
