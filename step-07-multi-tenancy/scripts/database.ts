/** What the database scripts and the test setup share. Runs in Node, never in the Worker. */
import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

const DB_FOLDER = join(import.meta.dirname, "../db");

/** Which line of .env holds the owner's connection string of each Neon branch or project. */
const ADDRESSES = { dev: "DEV_DATABASE_URL", step07: "STEP07_DATABASE_URL", enterprise: "ENTERPRISE_DATABASE_URL" } as const;

/** Never print what this returns: it has a password. */
export function addressOf(name: keyof typeof ADDRESSES): string {
  const address = process.env[ADDRESSES[name]];
  if (!address || address.includes("user:password@host")) throw new Error(`${ADDRESSES[name]} is not filled in in .env`);
  return directAddress(address);
}

/** On your computer, the enterprise company's own database is a second one on the dev branch. */
const DEV_ENTERPRISE = "enterprise_dev";

/** Every database that holds companies' data. A new dedicated one gets a line here. */
export function databasesOf(target: "dev" | "live"): [name: "shared" | "enterprise", address: string][] {
  if (target === "live") return [["shared", addressOf("step07")], ["enterprise", addressOf("enterprise")]];
  const enterprise = new URL(addressOf("dev"));
  enterprise.pathname = `/${DEV_ENTERPRISE}`;
  return [["shared", addressOf("dev")], ["enterprise", enterprise.href]];
}

export async function createDevEnterprise(): Promise<void> {
  await withClient(addressOf("dev"), async (client) => {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [DEV_ENTERPRISE]);
    if (!rowCount) await client.query(`CREATE DATABASE ${DEV_ENTERPRISE}`);
  });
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
