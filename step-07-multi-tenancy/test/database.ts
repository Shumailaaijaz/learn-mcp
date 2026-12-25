/** Direct access to the test database, to prepare data and to look behind the server. */
import { env } from "cloudflare:workers";
import { Client } from "pg";
import copyDemo from "../db/copy-demo-company.sql?raw";
import type { Query } from "../src/db";

/** The owner can skip row-level security on Neon. Only tests and scripts ever use it. */
const urls = env as unknown as { OWNER_URL: string; ENTERPRISE_OWNER_URL: string };
/** Which of the two databases: the shared one, or the enterprise company's own. */
export type Place = "shared" | "enterprise";

/** One connection. Whatever is not committed is undone when it closes. */
export async function connectAs<T>(who: "owner" | "connector", work: (client: Client) => Promise<T>, place: Place = "shared"): Promise<T> {
  const connector = place === "shared" ? env.HYPERDRIVE : env.HYPERDRIVE_ENTERPRISE;
  const owner = place === "shared" ? urls.OWNER_URL : urls.ENTERPRISE_OWNER_URL;
  const client = new Client({ connectionString: who === "owner" ? owner : connector.connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export const ownerSql = (...statements: Statement[]) => ownerSqlIn("shared", ...statements);

type Statement = [text: string, params?: unknown[]];
export function ownerSqlIn(place: Place, ...statements: Statement[]): Promise<Record<string, unknown>[]> {
  return connectAs("owner", async (client) => {
    let rows: Record<string, unknown>[] = [];
    for (const [text, params] of statements) ({ rows } = await client.query(text, params));
    return rows;
  }, place);
}

/** Moves a company to its own database, as scripts/set-tier.ts does. */
export const makeEnterprise = (orgId: string, binding = "HYPERDRIVE_ENTERPRISE") =>
  ownerSql(["INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'enterprise', $2)", [orgId, binding]]);

/** A transaction for one company (or for none), undone at the end. */
export function inCompany<T>(who: "owner" | "connector", orgId: string | null, work: (query: Query, client: Client) => Promise<T>): Promise<T> {
  return connectAs(who, async (client) => {
    await client.query("BEGIN");
    if (orgId) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return work(async (sql, params) => (await client.query(sql, params)).rows, client);
  });
}

export async function copyDemoInto(orgId: string, place: Place = "shared"): Promise<void> {
  const statements = copyDemo.split(/;\s*$/m).filter((sql) => sql.trim());
  await connectAs("owner", async (client) => {
    await client.query("BEGIN");
    for (const sql of statements) await client.query(sql, sql.includes("$1") ? [orgId] : []);
    await client.query("COMMIT");
  }, place);
}

/** One row in each table. The IDs are also used in the demo sales, so a join that forgets the company shows. */
export function giveOneOrder(orgId: string): Promise<unknown> {
  return ownerSql(
    ["INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared')", [orgId]],
    ["INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ($1, 'PKR', 7)", [orgId]],
    ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Hamza Only Shop', 'b@shop.example', 'Murree')", [orgId]],
    ["INSERT INTO customer_past_cities (org_id, customer_id, moved_on, city) VALUES ($1, 1, '2025-01-01', 'Swat')", [orgId]],
    ["INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Hamza Category')", [orgId]],
    ["INSERT INTO products (org_id, product_id, category_id, name, price) VALUES ($1, 1, 1, 'Hamza Product', 10)", [orgId]],
    ["INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 1001, 1, '2026-11-15')", [orgId]],
    ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1001, 1, 3, 10)", [orgId]],
  );
}
