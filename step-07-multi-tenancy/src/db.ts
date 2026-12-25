/**
 * The business database: Neon Postgres, reached through Hyperdrive. Sign-in data stays in D1.
 *
 * Hyperdrive keeps a pool of open connections near the database. A Worker can't share a
 * socket between requests, so each request opens its own short connection to Hyperdrive,
 * which is quick, and Hyperdrive lends it a pooled one for the length of a transaction.
 *
 * forTenant is the only door to the business tables. It is also the router: most companies
 * share one database, and an enterprise company has its own. Nothing else opens a connection.
 */
import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";
import type { TenantContext } from "./tenant";

export type Tier = "shared" | "enterprise";

/** Where one company's data is. binding is set only for a company with its own database. */
export interface Home {
  tier: Tier;
  binding: DedicatedBinding | null;
}

/** The databases that belong to one company each. A new one gets a line here and in cloudflare.config.ts. */
const DEDICATED = { HYPERDRIVE_ENTERPRISE: () => env.HYPERDRIVE_ENTERPRISE } as const;
export type DedicatedBinding = keyof typeof DEDICATED;

/** Runs one fixed SQL statement. Values go in params, never into the SQL text. */
export type Query = <Row extends QueryResultRow>(sql: string, params: unknown[]) => Promise<Row[]>;

/**
 * Runs work in one transaction that can only touch one company's rows: all of it is saved,
 * or none of it. Reading only, unless write is asked for.
 *
 * orgId must come from the verified token (tenant.ts). The third argument of set_config,
 * true, makes the setting end with the transaction. A plain SET could stay on the pooled
 * connection and show this company's rows to whoever gets that connection next.
 */
export function forTenant<T>(
  { orgId, binding }: Pick<TenantContext, "orgId" | "binding">,
  work: (query: Query) => Promise<T>,
  { write = false } = {},
): Promise<T> {
  const database = binding ? DEDICATED[binding]() : env.HYPERDRIVE;
  return inTransaction(database, orgId, work, write);
}

/**
 * Looks up where a company's data is, in the shared database's tenants table. A company with
 * no row there is on the shared tier. An unknown binding is an error, never "use the shared
 * database": that would show an enterprise company an empty one, and save its orders there.
 */
export async function findHome(orgId: string): Promise<Home> {
  const [row] = await inTransaction(
    env.HYPERDRIVE,
    orgId,
    (query) => query<{ tier: Tier; database_binding: string | null }>("SELECT tier, database_binding FROM tenants WHERE org_id = $1", [orgId]),
    false,
  );
  if (!row || row.tier === "shared") return { tier: "shared", binding: null };
  if (!row.database_binding || !Object.hasOwn(DEDICATED, row.database_binding)) throw new Error("This company's own database is not connected");
  return { tier: row.tier, binding: row.database_binding as DedicatedBinding };
}

async function inTransaction<T>(database: Hyperdrive, orgId: string, work: (query: Query) => Promise<T>, write: boolean): Promise<T> {
  const client = new Client({
    connectionString: database.connectionString,
    connectionTimeoutMillis: 10_000, // A Neon branch that was asleep needs a moment to wake.
    query_timeout: 10_000,
  });
  // A dropped connection is an "error" event. With no listener it would crash the request.
  // Closing the connection ourselves also raises one, and that is not worth a log line.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Postgres connection dropped:", describeError(error));
  });
  await client.connect();
  try {
    await client.query(write ? "BEGIN" : "BEGIN READ ONLY");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(async <Row extends QueryResultRow>(sql: string, params: unknown[]) => {
      const { rows } = await client.query<Row>(sql, params);
      return rows;
    });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    // Give the pooled connection back clean. If it is broken, this fails too, and Postgres
    // undoes the transaction by itself.
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    closing = true;
    // A failure to close must not hide the result, or the error that brought us here.
    await client.end().catch((error: unknown) => console.error("Postgres did not close cleanly:", describeError(error)));
  }
}

/**
 * What our logs may say about an error. An error from Postgres can quote the row it refused,
 * so only its code and the names of the table and rule are kept, never the values.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";
  const { code, table, constraint, severity } = error as Error & Record<"code" | "table" | "constraint" | "severity", string | undefined>;
  if (severity) return ["Postgres error", code, table, constraint].filter(Boolean).join(" ");
  return `${error.name}: ${error.message}`;
}
