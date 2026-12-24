/**
 * The business database: Neon Postgres. Sign-in data stays in D1.
 * Every connection is opened for one request and closed after it, because a Worker
 * can't share a socket between requests. Step 6 adds Hyperdrive, which keeps
 * connections open close to the database.
 */
import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";

/** Runs one fixed SQL statement. Values go in params, never into the SQL text. */
export type Query = <Row extends QueryResultRow>(sql: string, params: unknown[]) => Promise<Row[]>;

/** Opens a connection for reading only. Postgres itself refuses any write inside it. */
export async function readDatabase<T>(work: (query: Query) => Promise<T>): Promise<T> {
  const client = new Client({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 10_000, // A Neon branch that was asleep needs a moment to wake.
    query_timeout: 10_000,
  });
  // A dropped connection is an "error" event. With no listener it would crash the request.
  // Closing the connection ourselves also raises one, and that is not worth a log line.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Postgres connection dropped", error.message);
  });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const result = await work(async <Row extends QueryResultRow>(sql: string, params: unknown[]) => {
      const { rows } = await client.query<Row>(sql, params);
      return rows;
    });
    await client.query("COMMIT");
    return result;
  } finally {
    closing = true;
    // Closing also undoes a transaction that failed halfway. A failure to close must not
    // hide the result, or the error that brought us here.
    await client.end().catch((error: unknown) => console.error("Postgres did not close cleanly", error));
  }
}
