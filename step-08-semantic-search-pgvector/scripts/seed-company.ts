/**
 * npm run db:seed -- live shared <company ID>        Copies the demo sales into one company,
 * npm run db:seed -- live enterprise <company ID>    in the database that company uses.
 */
import { databasesOf, readSql, withClient } from "./database.ts";

const [target, tier, orgId] = process.argv.slice(2);
if ((target !== "dev" && target !== "live") || (tier !== "shared" && tier !== "enterprise") || !orgId) {
  throw new Error("Use: npm run db:seed -- <dev or live> <shared or enterprise> <company ID>");
}
const address = Object.fromEntries(databasesOf(target))[tier]!;
const statements = (await readSql("copy-demo-company.sql")).split(/;\s*$/m).filter((sql) => sql.trim());

await withClient(address, async (client) => {
  await client.query("BEGIN"); // If one statement fails, closing the connection undoes them all.
  for (const sql of statements) await client.query(sql, sql.includes("$1") ? [orgId] : []);
  const { rows } = await client.query<{ orders: number }>("SELECT count(*)::int AS orders FROM orders WHERE org_id = $1", [orgId]);
  await client.query("COMMIT");
  console.log(`The company now has ${rows[0]?.orders} orders.`);
});
