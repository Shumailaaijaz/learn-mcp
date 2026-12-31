/** The embedder and the policy splitter. No database, no network. */
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import baraCredit from "../policies/bara-retailer/credit-terms.md?raw";
import baraDiscounts from "../policies/bara-retailer/discounts.md?raw";
import baraReturns from "../policies/bara-retailer/returns.md?raw";
import chotaCredit from "../policies/chota-distributor/credit-terms.md?raw";
import chotaDiscounts from "../policies/chota-distributor/discounts.md?raw";
import chotaReturns from "../policies/chota-distributor/returns.md?raw";
import { embed, embedder } from "../src/embed";
import { DIMENSIONS, embedderFor, TEST_MODEL, WORKERS_AI_MODEL } from "../src/embeddings";
import { splitPolicy } from "../src/policies";

const good = () => new Array<number>(DIMENSIONS).fill(0.1);
/** The real embedder, with a stand-in for the network that gives this answer. */
const answering = (answer: unknown) => embedderFor("workers-ai", async () => answer).embed(["one text"]);
const vectorOf = async (text: string) => (await embed(text)).vector;
const similarity = (a: number[], b: number[]) => a.reduce((sum, n, at) => sum + n * b[at]!, 0); // Both have length 1.

describe("the embedder", () => {
  it("is the test one here, and gives the same numbers every time", async () => {
    expect(env.EMBEDDINGS).toBe("test");
    expect(embedder().model).toBe(TEST_MODEL);
    const [first, second] = [await vectorOf("What is the highest discount?"), await vectorOf("What is the highest discount?")];
    expect(first).toHaveLength(DIMENSIONS);
    expect(second).toEqual(first);
  });

  it("puts a question nearer to the rule it is about, also in other words", async () => {
    const question = await vectorOf("What is the maximum rebate?");
    const rule = await vectorOf("The highest discount on any order is 5 percent.");
    const other = await vectorOf("Damaged goods must be reported on the day of delivery, with a photo.");
    expect(similarity(question, rule)).toBeGreaterThan(similarity(question, other) + 0.3);
  });

  it("takes the real model's answer only if every vector has 1,024 numbers", async () => {
    expect(await answering({ shape: [1, 1024], data: [good()] })).toEqual([good()]);
    await expect(answering({ data: [good().slice(1)] })).rejects.toThrow("1023 numbers instead of 1024");
    await expect(answering({ data: [[...good(), 1]] })).rejects.toThrow("1025 numbers instead of 1024");
    await expect(answering({ data: [] })).rejects.toThrow("0 embeddings for 1 texts");
    await expect(answering({ data: [good().with(3, NaN)] })).rejects.toThrow("not a number");
    await expect(answering({ data: [good().fill(0)] })).rejects.toThrow("all zeros");
    await expect(answering(null)).rejects.toThrow("no embeddings");
  });

  it("sends many texts in batches and keeps their order", async () => {
    const sizes: number[] = [];
    const numbered = embedderFor("workers-ai", async (text) => {
      sizes.push(text.length);
      return { data: text.map((t) => good().with(0, Number(t))) };
    });
    const vectors = await numbered.embed(Array.from({ length: 120 }, (_, at) => String(at + 1)));
    expect(vectors.map((vector) => vector[0])).toEqual(Array.from({ length: 120 }, (_, at) => at + 1));
    expect(sizes).toEqual([50, 50, 20]);
  });

  it("refuses an unknown setting instead of picking one", () => {
    for (const kind of [undefined, "", "Test", "bge"]) expect(() => embedderFor(kind, async () => null)).toThrow("EMBEDDINGS must be");
    expect(embedderFor("workers-ai", async () => null).model).toBe(WORKERS_AI_MODEL);
  });
});

describe("splitting a policy", () => {
  it("makes one passage for each rule, with the line it starts on", () => {
    const text = "# Returns\r\n\r\n1. First rule.\r\n2. Second rule\r\n   goes on here.\r\n\r\n3) Third rule.\r\n";
    expect(splitPolicy("returns", text)).toEqual({
      id: "returns",
      title: "Returns",
      passages: [
        { line: 3, content: "First rule." },
        { line: 4, content: "Second rule goes on here." },
        { line: 7, content: "Third rule." },
      ],
    });
  });

  it("refuses a document it would lose part of", () => {
    expect(() => splitPolicy("returns", "# Returns\nNo returns on Friday.\n1. A rule.")).toThrow("Line 2");
    expect(() => splitPolicy("returns", "1. A rule.")).toThrow("no title");
    expect(() => splitPolicy("returns", "# Returns\n")).toThrow("no numbered rules");
    const rules = (count: number, text = "A rule.") => `# Returns\n${Array.from({ length: count }, (_, at) => `${at + 1}. ${text}`).join("\n")}`;
    expect(splitPolicy("returns", rules(100)).passages).toHaveLength(100);
    expect(() => splitPolicy("returns", rules(101))).toThrow("the most is 100");
    expect(() => splitPolicy("returns", rules(2, "x".repeat(1_001)))).toThrow("line 2");
  });

  it("names a document after its title when it gets no name", () => {
    expect(splitPolicy(null, "# Credit Terms (2027)\n1. A rule.").id).toBe("credit-terms-2027");
    expect(() => splitPolicy(null, "# !!!\n1. A rule.")).toThrow("title needs");
  });

  it("splits every sample policy into four rules, with a lower discount limit for Chota Distributor", () => {
    for (const text of [baraCredit, baraDiscounts, baraReturns, chotaCredit, chotaDiscounts, chotaReturns]) {
      expect(splitPolicy("sample", text).passages.map((passage) => passage.line)).toEqual([3, 4, 5, 6]);
    }
    const limit = (text: string) => Number(/(\d+) percent/.exec(splitPolicy("discounts", text).passages[0]!.content)![1]);
    expect([limit(chotaDiscounts), limit(baraDiscounts)]).toEqual([5, 12]);
  });
});
