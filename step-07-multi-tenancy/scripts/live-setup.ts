/**
 * npm run live:setup    Run it once, in your own terminal, before the first real deploy. It:
 *   1. and 2. for the shared database and for the enterprise company's own one: gives the
 *      connector role a new random password there, and creates the Hyperdrive config that
 *      holds that password, with query caching off
 *   3. stores a new sign-in secret (BETTER_AUTH_SECRET) in Cloudflare
 * No password is printed or saved in a file.
 *
 * Caching is off because Hyperdrive's cache looks at the text and values of a query, and
 * not at the company set in the transaction. Two companies could send the same query, and
 * the second would get the first one's rows.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { databasesOf, newConnectorAddress } from "./database.ts";

const NAME = "learn-mcp-step-07";

/** Runs the Cloudflare CLI without a shell, so no quote or symbol in a value can go wrong. */
function cf(args: string[], options: { input?: string; quiet?: boolean } = {}): string {
  const { status, stdout } = spawnSync(process.execPath, ["node_modules/cf/bin/cf", ...args], {
    input: options.input ?? "",
    stdio: ["pipe", options.quiet ? "pipe" : "inherit", "inherit"],
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(`cf ${args[0]} ${args[1]} failed`);
  return stdout ?? "";
}

const CONFIGS = { shared: NAME, enterprise: `${NAME}-enterprise` } as const;

// A second config would leave the first one with an old password, so stop before changing anything.
const existing = cf(["hyperdrive", "list"], { quiet: true });
for (const name of Object.values(CONFIGS)) {
  if (existing.includes(`"${name}"`)) throw new Error(`A Hyperdrive config named ${name} already exists, so the setup has been run before.`);
}

for (const [at, [tier, ownerAddress]] of databasesOf("live").entries()) {
  console.log(`${at + 1} of 3: a new connector password and the Hyperdrive config, ${tier} database ...`);
  const url = new URL(await newConnectorAddress(ownerAddress));
  const body = {
    name: CONFIGS[tier],
    origin: {
      scheme: "postgres",
      host: url.hostname,
      port: Number(url.port || 5432),
      database: url.pathname.slice(1),
      user: url.username,
      password: url.password,
    },
    caching: { disabled: true },
  };
  cf(["hyperdrive", "create", "--body", JSON.stringify(body)], { quiet: true });
}

console.log("3 of 3: the sign-in secret ...");
cf(["workers", "secrets", "update", "BETTER_AUTH_SECRET", "--worker", NAME, "--type", "secret_text"], {
  input: randomBytes(32).toString("base64"),
});
console.log("Done. Hyperdrive and the sign-in secret are ready.");
