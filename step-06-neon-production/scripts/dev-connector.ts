/**
 * npm run db:connector    Lets the limited connector role sign in on the dev branch, and
 * saves its address in .env for `npm run dev`. Prints neither the address nor the password.
 */
import { readFile, writeFile } from "node:fs/promises";
import { addressOf, newConnectorAddress } from "./database.ts";

const NAME = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";

const url = new URL(await newConnectorAddress(addressOf("dev")));
// The local stand-in for Hyperdrive knows "require", and not every other sslmode.
url.search = "?sslmode=require";
const lines = (await readFile(".env", "utf8")).split(/\r?\n/).filter((line) => !line.startsWith(`${NAME}=`));
while (lines.at(-1) === "") lines.pop();
await writeFile(".env", [...lines, `${NAME}=${url.href}`, ""].join("\n"));
console.log(`Done. ${NAME} is saved in .env.`);
