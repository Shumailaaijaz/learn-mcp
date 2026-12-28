/**
 * npm run embed -- live shared <company ID> chota-distributor
 * npm run embed -- live enterprise <company ID> bara-retailer
 *
 * Loads one company's policies from policies/<folder>, one passage for each rule, and embeds
 * them and the company's product descriptions. Use the database that company is on. Running it
 * again replaces what was there, so run it for every company after a change of policy or model.
 *
 * It runs on your computer, so it calls Workers AI over the internet with a token from .env.
 * The token is not called CLOUDFLARE_API_TOKEN, because cf would find that one and use it for
 * deploys too, and this token may only use Workers AI.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { embedderFor, toVector, WORKERS_AI_MODEL } from "../src/embeddings.ts";
import { replacePolicy, splitPolicy } from "../src/policies.ts";
import { embedProducts } from "../src/search.ts";
import { databasesOf, withClient } from "./database.ts";
import { callWorkersAi } from "./workers-ai.ts";

const POLICIES = join(import.meta.dirname, "../policies");
const folders = (await readdir(POLICIES, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

const [target, tier, orgId, folder] = process.argv.slice(2);
if ((target !== "dev" && target !== "live") || (tier !== "shared" && tier !== "enterprise") || !orgId || !folder || !folders.includes(folder)) {
  throw new Error(`Use: npm run embed -- <dev or live> <shared or enterprise> <company ID> <${folders.join(" or ")}>`);
}
const address = Object.fromEntries(databasesOf(target))[tier]!;

const embedder = embedderFor(process.env.EMBEDDINGS || "workers-ai", callWorkersAi);
if (target === "live" && embedder.model !== WORKERS_AI_MODEL) throw new Error("The live databases only take embeddings from the real model");

// Everything is read, split and embedded first, so a mistake in a file changes nothing.
const files = (await readdir(join(POLICIES, folder))).filter((name) => name.endsWith(".md")).sort();
const documents = await Promise.all(
  files.map(async (name) => splitPolicy(name.replace(/\.md$/, ""), await readFile(join(POLICIES, folder, name), "utf8"))),
);
const vectors = await embedder.embed(documents.flatMap((document) => document.passages.map((passage) => passage.content)));

await withClient(address, async (client) => {
  const query = async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows;
  await client.query("BEGIN"); // If one statement fails, closing the connection undoes them all.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

  let at = 0;
  for (const document of documents) {
    const own = vectors.slice(at, (at += document.passages.length));
    await replacePolicy(query, orgId, document, own.map(toVector), embedder.model);
    console.log(`${document.title}: ${document.passages.length} passages`);
  }

  const products = await embedProducts(query, orgId, embedder);
  await client.query("COMMIT");
  console.log(`Product descriptions: ${products}. Embedded with ${embedder.model}.`);
  if (products === 0) console.log("This company has no products here yet. Run db:seed first, then this again.");
});
