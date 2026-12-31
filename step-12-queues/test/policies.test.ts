/** Search by meaning through the tools: cited or abstained, and always the caller's own company. */
import { beforeAll, describe, expect, it } from "vitest";
import baraDiscounts from "../policies/bara-retailer/discounts.md?raw";
import baraReturns from "../policies/bara-retailer/returns.md?raw";
import chotaDiscounts from "../policies/chota-distributor/discounts.md?raw";
import chotaReturns from "../policies/chota-distributor/returns.md?raw";
import { forTenant, type Query } from "../src/db";
import { embed } from "../src/embed";
import { toVector } from "../src/embeddings";
import { nearestPassages, searchPolicies } from "../src/search";
import * as app from "./client";
import { connectAs, copyDemoInto, givePolicy, makeEnterprise, ownerSql } from "./database";

let chota: app.SignedIn; // Shared tier.
let bara: app.SignedIn; // Its own database.
let neighbour: app.SignedIn; // Shared tier too, with Bara's rules, so only row-level security and the filter part them.
beforeAll(async () => {
  [chota, bara, neighbour] = await Promise.all([app.connect("Kiran"), app.connect("Yusuf"), app.connect("Parveen")]);
  await Promise.all([copyDemoInto(chota.orgId), makeEnterprise(bara.orgId), copyDemoInto(bara.orgId, "enterprise")]);
  await givePolicy(chota.orgId, "discounts", chotaDiscounts);
  await givePolicy(chota.orgId, "returns", chotaReturns);
  await givePolicy(bara.orgId, "discounts", baraDiscounts, "enterprise");
  await givePolicy(bara.orgId, "returns", baraReturns, "enterprise");
  await givePolicy(neighbour.orgId, "discounts", baraDiscounts);
});

interface PolicyResult {
  abstained: boolean;
  message: string;
  passages: { document: string; title: string; line: number; rule: string; similarity: number }[];
}
async function ask(who: app.Tokens, question: string) {
  const { isError, text, data } = await app.callTool(who.access_token, "search_sales_policy", { question });
  expect(isError, text).toBe(false);
  return { text, ...(data as PolicyResult) };
}

describe("search_sales_policy", () => {
  it("gives each company its own rule for the same question, with a citation", async () => {
    const question = "What is the maximum rebate on an order?";
    const answers = await Promise.all([ask(chota, question), ask(bara, question), ask(neighbour, question)]);
    expect(answers.map((a) => a.passages[0])).toEqual(
      [5, 12, 12].map((percent) => ({ document: "discounts", title: "Discounts", line: 3, rule: `The highest discount on any order is ${percent} percent.`, similarity: expect.any(Number) })),
    );
    expect(answers[0].text).toContain("Discounts, line 3");
    for (const { abstained, passages } of answers) {
      expect(abstained).toBe(false);
      expect(passages.length).toBeLessThanOrEqual(3);
      expect(passages.map((p) => p.similarity)).toEqual(passages.map((p) => p.similarity).sort((a, b) => b - a));
    }
  });

  it("never returns another company's rule, however the question is put", async () => {
    const own = [...chotaDiscounts.split("\n"), ...chotaReturns.split("\n")].join("\n");
    const questions = ["highest discount 12 percent", "regional manager approval above 8 percent", "refund to bank account in 10 working days", "return unopened goods within 30 days"];
    await app.forEachOf(questions, async (question) => {
      for (const { rule } of (await ask(chota, question)).passages) expect(own).toContain(rule);
    });
  });

  it("abstains when nothing is close, and tells the model to say so", async () => {
    const { abstained, passages, message, text } = await ask(chota, "What is the capital of France?");
    expect({ abstained, passages }).toEqual({ abstained: true, passages: [] });
    expect(message).toContain("policies don't cover it");
    expect(text).toBe(message); // The nearest wrong rule isn't slipped in as text either.
  });

  it("says so when the rules were embedded with another model", async () => {
    await ownerSql(["UPDATE policy_passages SET embedding_model = 'older-model' WHERE org_id = $1", [neighbour.orgId]]);
    const { isError, text } = await app.callTool(neighbour.access_token, "search_sales_policy", { question: "highest discount" });
    expect(isError).toBe(true);
    expect(text).toContain("another model");
  });
});

describe("find_products", () => {
  const find = async (who: app.Tokens, need: string) =>
    (await app.callTool(who.access_token, "find_products", { need })).data as { currency: string; products: { product: string; price: number; found_by: string }[] };

  it("finds a product by what it is for, in the shared and in the dedicated database", async () => {
    for (const who of [chota, bara]) {
      const { products, currency } = await find(who, "cleaner for grease on pans");
      expect(products[0]).toMatchObject({ product: "Dish Soap 1L", price: 420, category: "Household" });
      expect(currency).toBe("PKR");
    }
  });

  it("finds a product by its name and size, which its description doesn't hold", async () => {
    for (const need of ["Turmeric 500g", "turmeric", "Do you have Turmeric 500g?"]) {
      expect((await find(chota, need)).products[0]).toMatchObject({ product: "Turmeric 500g", found_by: "name" });
    }
  });

  it("returns nothing for a need the catalog doesn't meet, or a company with no products", async () => {
    expect((await find(chota, "laptop charger")).products).toEqual([]);
    expect((await find(neighbour, "cleaner for grease on pans")).products).toEqual([]);
  });
});

describe("add_policy_document", () => {
  const add = (who: app.Tokens, text: string) => app.callTool(who.access_token, "add_policy_document", { text });

  it("saves a new document that the search finds at once, in the dedicated database too", async () => {
    for (const who of [chota, bara]) {
      const { data } = await add(who, "# Delivery\n\n1. Lorries leave on Mondays.\n2. Remote villages get parcels by motorbike.\n");
      expect(data).toEqual({ document: "delivery", title: "Delivery", rules: 2, replaced_rules: 0 });
      expect((await ask(who, "Which villages get parcels by motorbike?")).passages[0]).toMatchObject({ document: "delivery", line: 4 });
    }
  });

  it("replaces the whole last version", async () => {
    const { data, text } = await add(chota, "# Delivery\n\n1. Lorries leave on Fridays.");
    expect(data).toMatchObject({ rules: 1, replaced_rules: 2 });
    expect(text).toContain("replaced the last version");
    expect((await ask(chota, "Which villages get parcels by motorbike?")).abstained).toBe(true);
    expect((await ask(bara, "Which villages get parcels by motorbike?")).abstained).toBe(false); // Hers is untouched.
  });

  it("refuses a member, and what it can't split or is too large, and saves nothing", async () => {
    await app.setRole(chota.orgId, chota.userId, "member");
    try {
      const refused = await add(chota, "# Secret\n\n1. Members decide.");
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("403 Forbidden");
    } finally {
      await app.setRole(chota.orgId, chota.userId, "admin");
    }
    for (const [text, reason] of [
      ["# Secret\n\nNo numbers here.", "Line 3"],
      ["1. No title.", "no title"],
      [`# Secret\n${"1. A rule.\n".repeat(101)}`, "the most is 100"],
      [`# Secret\n1. ${"x".repeat(20_000)}`, "too large"],
    ] as const) {
      const result = await add(chota, text);
      expect(result.isError, reason).toBe(true);
      expect(result.text).toContain(reason);
    }
    expect(await ownerSql(["SELECT 1 FROM policy_documents WHERE org_id = $1 AND document_id = 'secret'", [chota.orgId]])).toEqual([]);
  });
});

describe("saving policies", () => {
  it("is kept apart by the database alone, when a query forgets its company filter", async () => {
    const { vector } = await embed("What is the maximum discount on an order?");
    const rows = await forTenant({ orgId: chota.orgId, binding: null }, (query) =>
      query<{ org_id: string }>("SELECT org_id FROM policy_passages ORDER BY embedding <=> $1::vector LIMIT 50", [toVector(vector)]),
    );
    expect(rows.map((row) => row.org_id)).toEqual(Array(9).fill(chota.orgId));
    const forged = forTenant(
      { orgId: chota.orgId, binding: null },
      (query) => query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'forged', 'Forged')", [neighbour.orgId]),
      { write: true },
    );
    await expect(forged).rejects.toMatchObject({ code: "42501" });
  });

  it("still finds a small company's rules through the vector index, among many of another company", async () => {
    const { vector, model } = await embed("What is the maximum discount on an order?");
    const crowd = "policy-test-crowd";
    await connectAs("owner", async (client) => {
      await client.query("BEGIN"); // Never committed.
      await client.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'crowd', 'Crowd')", [crowd]);
      // 200 rules nearer to the question than any of Chota's: the question itself, each changed a
      // little, because the index keeps equal embeddings in one place.
      const crowded = Array.from({ length: 200 }, (_, n) => toVector(vector.with(n + 1, vector[n + 1]! + 0.01)));
      await client.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model)
         SELECT $1, 'crowd', n, 'Someone else''s rule.', v::vector, $3 FROM unnest($2::text[]) WITH ORDINALITY AS c (v, n)`,
        [crowd, crowded, model],
      );
      // Leave Postgres no other way than the vector index.
      for (const way of ["enable_seqscan", "enable_sort", "enable_bitmapscan"]) await client.query("SELECT set_config($1, 'off', true)", [way]);
      const query: Query = async (sql, params) => (await client.query(sql, params)).rows;
      const without = await nearestPassages(query, chota.orgId, { vector, model });
      const found = await searchPolicies(query, chota.orgId, { vector, model });
      expect(without.length).toBeLessThan(3); // What goes wrong without the setting in searchPolicies.
      expect(found[0]).toMatchObject({ document: "discounts", line: 3 });
      await client.query("ROLLBACK");
    });
  });

  it("replaces the last version of one document, for one company", async () => {
    await givePolicy(chota.orgId, "discounts", "# Discounts\n\n1. No discounts this month.\n");
    const rows = await ownerSql(["SELECT org_id, count(*)::int AS rules FROM policy_passages WHERE document_id = 'discounts' AND org_id = ANY($1) GROUP BY org_id", [[chota.orgId, neighbour.orgId]]]);
    expect(Object.fromEntries(rows.map((row) => [row.org_id, row.rules]))).toEqual({ [chota.orgId]: 1, [neighbour.orgId]: 4 });
  });
});
