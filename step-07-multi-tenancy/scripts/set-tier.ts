/**
 * npm run db:tier -- live <company ID> enterprise    gives a company its own database
 * npm run db:tier -- live <company ID> shared        puts it back on the shared one
 *
 * It only changes where the server looks, and moves no rows. So it stops if the company
 * already has customers or orders in the database it would leave: they would seem to vanish.
 */
import { databasesOf, withClient } from "./database.ts";

const [target, orgId, tier] = process.argv.slice(2);
if ((target !== "dev" && target !== "live") || !orgId || (tier !== "shared" && tier !== "enterprise")) {
  throw new Error("Use: npm run db:tier -- <dev or live> <company ID> <shared or enterprise>");
}
const { shared, enterprise } = Object.fromEntries(databasesOf(target)) as Record<"shared" | "enterprise", string>;

const rows = await withClient(tier === "enterprise" ? shared : enterprise, async (client) => {
  await client.query("BEGIN READ ONLY");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const { rows } = await client.query<{ n: number }>(
    "SELECT ((SELECT count(*) FROM customers WHERE org_id = $1) + (SELECT count(*) FROM orders WHERE org_id = $1))::int AS n",
    [orgId],
  );
  return rows[0]!.n;
});
if (rows > 0) throw new Error(`This company still has ${rows} customers and orders in the database it would leave. Move them first.`);

await withClient(shared, async (client) => {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, database_binding = excluded.database_binding`,
    [orgId, tier, tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : null],
  );
  await client.query("COMMIT");
});
console.log(`${orgId} is now on the ${tier} tier.`);
