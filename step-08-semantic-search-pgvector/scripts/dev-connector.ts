/**
 * npm run db:connector    Lets the limited connector role sign in on the dev branch, and saves
 * the addresses of both dev databases in .env for `npm run dev`. Prints no address or password.
 */
import { readFile, writeFile } from "node:fs/promises";
import { databasesOf, newConnectorAddress } from "./database.ts";

const NAME = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
const { shared, enterprise } = Object.fromEntries(databasesOf("dev")) as Record<"shared" | "enterprise", string>;

const url = new URL(await newConnectorAddress(shared));
// The local stand-in for Hyperdrive knows "require", and not every other sslmode.
url.search = "?sslmode=require";
const saved = [`${NAME}=${url.href}`];
// The same role and password, because both dev databases are on one branch.
url.pathname = new URL(enterprise).pathname;
saved.push(`${NAME}_ENTERPRISE=${url.href}`);

const lines = (await readFile(".env", "utf8")).split(/\r?\n/).filter((line) => !line.startsWith(NAME));
while (lines.at(-1) === "") lines.pop();
await writeFile(".env", [...lines, ...saved, ""].join("\n"));
console.log("Done. Both local connection strings are saved in .env.");
