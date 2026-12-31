/** Direct access to the test database, to prepare data and to look behind the server. */
import { env } from "cloudflare:workers";
import { Client } from "pg";
import copyDemo from "../db/copy-demo-company.sql?raw";
import type { Query } from "../src/db";
import { embedder } from "../src/embed";
import { TEST_MODEL, toVector } from "../src/embeddings";
import { replacePolicy, splitPolicy } from "../src/policies";
import { embedProducts } from "../src/search";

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

/** What scripts/embed.ts does, with the test embedder: one policy document, and the product descriptions. */
export async function givePolicy(orgId: string, id: string, text: string, place: Place = "shared"): Promise<void> {
  const document = splitPolicy(id, text);
  const { model, embed } = embedder();
  const embeddings = (await embed(document.passages.map((passage) => passage.content))).map(toVector);
  await connectAs("owner", async (client) => {
    const query: Query = async (sql, params) => (await client.query(sql, params)).rows;
    await client.query("BEGIN");
    await replacePolicy(query, orgId, document, embeddings, model);
    await embedProducts(query, orgId, embedder());
    await client.query("COMMIT");
  }, place);
}

export const ONE_IMPORT = "00000000-0000-4000-8000-000000000012";
export const ONE_REPORT = "00000000-0000-4000-8000-000000000013";

/** One row in each table. The IDs are also used in the demo sales, so a join that forgets the company shows. */
export function giveOneOrder(orgId: string): Promise<unknown> {
  return ownerSql(
    ["INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared')", [orgId]],
    ["INSERT INTO company_settings (org_id, currency, fiscal_year_start_month) VALUES ($1, 'PKR', 7)", [orgId]],
    ["INSERT INTO company_playbook (org_id, product_terms) VALUES ($1, ARRAY['Hamza sells single items.'])", [orgId]],
    ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Hamza Only Shop', 'b@shop.example', 'Murree')", [orgId]],
    ["INSERT INTO customer_past_cities (org_id, customer_id, moved_on, city) VALUES ($1, 1, '2025-01-01', 'Swat')", [orgId]],
    ["INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'Hamza Category')", [orgId]],
    ["INSERT INTO products (org_id, product_id, category_id, name, price, description) VALUES ($1, 1, 1, 'Hamza Product', 10, 'Hamza sells one thing.')", [orgId]],
    ["UPDATE products SET description_embedding = array_fill(0.1::real, ARRAY[1024])::vector, description_embedding_model = $2 WHERE org_id = $1", [orgId, TEST_MODEL]],
    ["INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 1001, 1, '2026-11-15')", [orgId]],
    ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 1001, 1, 3, 10)", [orgId]],
    ["INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, 'hamza', 1)", [orgId, ONE_IMPORT]],
    ["INSERT INTO import_rows (org_id, import_id, row_number, order_id) VALUES ($1, $2, 2, 1001)", [orgId, ONE_IMPORT]],
    ["INSERT INTO reports (org_id, report_id, user_id, year, status, step, reason) VALUES ($1, $2, 'hamza', 2025, 'failed', 'stopped', 'Test.')", [orgId, ONE_REPORT]],
    ["INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', 'Hamza Discounts')", [orgId]],
    [
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       VALUES ($1, 'discounts', 3, 'Hamza gives no discounts.', array_fill(0.1::real, ARRAY[1024])::vector, $2)`,
      [orgId, TEST_MODEL],
    ],
  );
}
