/** What the database scripts and the test setup share. Runs in Node, never in the Worker. */
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

const DB_FOLDER = join(import.meta.dirname, "../db");

/** Which line of .env holds the connection string of each Neon branch. */
const BRANCHES = { dev: "DEV_DATABASE_URL", step06: "STEP06_DATABASE_URL" } as const;

/** Reads the branch named on the command line. Never prints the address: it has a password. */
export function addressFromArgs(): string {
  const branch = process.argv[2];
  if (branch !== "dev" && branch !== "step06") throw new Error("Say which Neon branch to use: dev or step06");
  return addressOf(branch);
}

export function addressOf(branch: keyof typeof BRANCHES): string {
  const address = process.env[BRANCHES[branch]];
  if (!address) throw new Error(`${BRANCHES[branch]} is empty in .env`);
  return directAddress(address);
}

/**
 * Neon's "-pooler" address shares connections between clients, and may hand each
 * statement to a different one. Migrations hold a lock, so they need a direct connection.
 */
export function directAddress(address: string): string {
  const url = new URL(address);
  url.hostname = url.hostname.replace("-pooler.", ".");
  // What "require" already means in this version of pg. Saying it avoids a warning.
  url.searchParams.set("sslmode", "verify-full");
  return url.href;
}

export async function withClient<T>(address: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: address });
  client.on("error", (error) => console.error("Postgres connection dropped:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The role the Worker connects as. Migration 006 makes it, without a password. */
export const CONNECTOR = "stockroom_connector";

/**
 * Gives the connector role a new random password on one branch, and returns its address.
 * The password is never printed. Whoever used the old password has to get the new one.
 */
export async function newConnectorAddress(ownerAddress: string): Promise<string> {
  const password = randomBytes(24).toString("base64url"); // Only letters, digits, - and _, so it is safe inside the quotes below.
  await withClient(ownerAddress, (client) => client.query(`ALTER ROLE ${CONNECTOR} WITH LOGIN PASSWORD '${password}'`));
  const url = new URL(ownerAddress);
  url.username = CONNECTOR;
  url.password = password;
  return url.href;
}

/** Applies the numbered files that haven't run yet, in order. Returns the names it ran. */
export async function migrate(client: pg.Client): Promise<string[]> {
  // Two runs at the same moment would both apply the same file. The lock makes one wait.
  await client.query("SELECT pg_advisory_lock(505)");
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const { rows } = await client.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migrations");
    const applied = new Map(rows.map((row) => [row.name, row.checksum]));
    const names = (await readdir(join(DB_FOLDER, "migrations"))).filter((name) => /^\d{3}_.+\.sql$/.test(name)).sort();

    const ran: string[] = [];
    for (const name of names) {
      const sql = await readSql(`migrations/${name}`);
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (applied.has(name)) {
        if (applied.get(name) !== checksum) throw new Error(`${name} was edited after it ran. Put the change in a new migration.`);
        continue;
      }
      // All of a file or none of it, together with the record that it ran.
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${name} failed, and nothing in it was kept`, { cause: error });
      }
      ran.push(name);
    }
    return ran;
  } finally {
    await client.query("SELECT pg_advisory_unlock(505)");
  }
}

/** Git on Windows may change line endings. Without this, the checksum would change too. */
export async function readSql(path: string): Promise<string> {
  return (await readFile(join(DB_FOLDER, path), "utf8")).replaceAll("\r\n", "\n");
}
