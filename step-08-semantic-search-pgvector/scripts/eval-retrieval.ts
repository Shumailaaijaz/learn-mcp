/**
 * npm run eval:retrieval            asks the questions in evals/retrieval.json with the real model
 * EMBEDDINGS=test (as CI does)      the same with the test embedder: no account, no network
 *
 * It uses the server's own search and threshold (src/search.ts), so a change to the splitting,
 * the model, the query or the threshold that makes the search worse fails here, with exit
 * code 1. The policies are loaded for two throwaway companies in one transaction that is
 * never saved, so it changes nothing in the database.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { embedderFor, toVector } from "../src/embeddings.ts";
import { replacePolicy, splitPolicy } from "../src/policies.ts";
import { embedProducts, nearestPassages, nearestProducts, searchPolicies, searchProducts } from "../src/search.ts";
import { addressOf, migrate, withClient } from "./database.ts";
import { callWorkersAi } from "./workers-ai.ts";

interface Question {
  company: string;
  question: string;
  expect: { document: string; line: number } | "abstain";
}

const ROOT = join(import.meta.dirname, "..");
const { pass, questions, product_names: productNames } = JSON.parse(await readFile(join(ROOT, "evals/retrieval.json"), "utf8")) as {
  pass: { found_in_top_three: number; abstained: number; product_names: number };
  questions: Question[];
  product_names: string[]; // Names with a size, the nearest thing this catalog has to product codes.
};
const embedder = embedderFor(process.env.EMBEDDINGS || "workers-ai", callWorkersAi);

// CI gives an empty Postgres of its own. On your computer it is the dev branch.
const ownDatabase = process.env.EVAL_DATABASE_URL;
const failed = await withClient(ownDatabase || addressOf("dev"), async (client) => {
  if (ownDatabase) await migrate(client);
  const query = async (sql: string, params: unknown[]) => (await client.query(sql, params)).rows;
  const actAs = (company: string) => query("SELECT set_config('app.tenant_id', $1, true)", [`eval-${company}`]);
  await client.query("BEGIN");

  for (const company of new Set(questions.map((q) => q.company))) {
    await actAs(company);
    for (const file of (await readdir(join(ROOT, "policies", company))).filter((name) => name.endsWith(".md"))) {
      const document = splitPolicy(file.replace(/\.md$/, ""), await readFile(join(ROOT, "policies", company, file), "utf8"));
      const vectors = await embedder.embed(document.passages.map((passage) => passage.content));
      await replacePolicy(query, `eval-${company}`, document, vectors.map(toVector), embedder.model);
    }
  }

  const vectors = await embedder.embed(questions.map((q) => q.question));
  let [found, abstained, lowestRight, highestOffTopic] = [0, 0, 1, 0];
  for (const [at, { company, question, expect }] of questions.entries()) {
    await actAs(company);
    const embedded = { vector: vectors[at]!, model: embedder.model };
    const returned = await searchPolicies(query, `eval-${company}`, embedded);
    const nearest = await nearestPassages(query, `eval-${company}`, embedded); // Without the threshold, to see how close it was.
    const isRight = (p: { document: string; line: number }) => expect !== "abstain" && p.document === expect.document && p.line === expect.line;
    const good = expect === "abstain" ? returned.length === 0 : returned.some(isRight);
    if (expect === "abstain") {
      abstained += Number(good);
      highestOffTopic = Math.max(highestOffTopic, nearest[0]?.similarity ?? 0);
    } else {
      found += Number(good);
      lowestRight = Math.min(lowestRight, nearest.find(isRight)?.similarity ?? 0);
    }
    const wanted = expect === "abstain" ? "abstain" : `${expect.document}:${expect.line}`;
    console.log(`${good ? "ok  " : "FAIL"} ${company}: ${question}\n       expected ${wanted}, nearest ${nearest.map((p) => `${p.document}:${p.line} ${p.similarity}`).join(" | ")}`);
  }

  // Is search by words worth having beside search by meaning? The sample catalog answers.
  const shop = "demo-company";
  await query("SELECT set_config('app.tenant_id', $1, true)", [shop]);
  await embedProducts(query, shop, embedder);
  const nameVectors = await embedder.embed(productNames);
  let [byMeaning, byBoth] = [0, 0];
  for (const [at, name] of productNames.entries()) {
    const embedded = { vector: nameVectors[at]!, model: embedder.model };
    const meaning = await nearestProducts(query, shop, embedded);
    const both = await searchProducts(query, shop, name, embedded);
    byMeaning += Number(meaning.slice(0, 3).some((product) => product.product === name));
    byBoth += Number(both.slice(0, 3).some((product) => product.product === name));
  }
  await client.query("ROLLBACK");

  const answerable = questions.filter((q) => q.expect !== "abstain").length;
  console.log(`\nModel: ${embedder.model}`);
  console.log(`Found in the top three: ${found} of ${answerable} (pass mark ${pass.found_in_top_three})`);
  console.log(`Abstained when it should: ${abstained} of ${questions.length - answerable} (pass mark ${pass.abstained})`);
  console.log(`Product names in the top three: ${byMeaning} of ${productNames.length} by meaning alone, ${byBoth} with search by words (pass mark ${pass.product_names})`);
  console.log(`The threshold has to be above ${highestOffTopic} (off-topic) and at most ${lowestRight} (the weakest right rule).`);
  return found < pass.found_in_top_three || abstained < pass.abstained || byBoth < pass.product_names;
});
if (failed) {
  console.error("The search got worse: below the pass mark.");
  process.exitCode = 1;
}
