/**
 * Turns text into embeddings: lists of 1,024 numbers, placed so that texts with a similar
 * meaning get similar numbers.
 *
 * The question and the passages must be embedded by the same model. Each model has its own
 * way of placing meanings, so two models' numbers can't be compared, even when both lists are
 * 1,024 long: the search would run without an error and return nonsense. So every stored
 * embedding keeps its model's name, and an Embedder always says which model it is.
 *
 * This file imports nothing, so the Worker, the scripts (Node) and the tests share it.
 */
export const DIMENSIONS = 1024;
export const WORKERS_AI_MODEL = "@cf/baai/bge-m3";
export const TEST_MODEL = "test-words-v1";

export interface Embedder {
  /** Saved beside every embedding this embedder makes. */
  readonly model: string;
  /** One embedding for each text, in the same order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** Sends texts to bge-m3 and returns its answer: { data: number[][] }. */
export type RunModel = (text: string[]) => Promise<unknown>;

const BATCH = 50;

/**
 * kind is the EMBEDDINGS variable. An unknown value is an error, never a silent choice:
 * test embeddings in a real database would look fine and find the wrong rules.
 */
export function embedderFor(kind: string | undefined, run: RunModel): Embedder {
  if (kind === "test") return { model: TEST_MODEL, embed: async (texts) => checked(texts.map(testEmbedding), texts.length) };
  if (kind !== "workers-ai") throw new Error('EMBEDDINGS must be "workers-ai" or "test"');
  return {
    model: WORKERS_AI_MODEL,
    async embed(texts) {
      const vectors: number[][] = [];
      for (let at = 0; at < texts.length; at += BATCH) {
        const batch = texts.slice(at, at + BATCH);
        const answer = (await run(batch)) as { data?: unknown } | null;
        vectors.push(...checked(answer?.data, batch.length));
      }
      return vectors;
    },
  };
}

/** Fails loudly on anything but one full list of real numbers for each text. */
export function checked(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} embeddings for ${expected} texts`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(`An embedding has ${Array.isArray(vector) ? vector.length : "no"} numbers instead of ${DIMENSIONS}`);
    }
    if (!vector.every(Number.isFinite)) throw new Error("An embedding holds something that is not a number");
    // Cosine distance to a list of zeros is undefined, so such a passage could never be found.
    if (vector.every((n) => n === 0)) throw new Error("An embedding is all zeros");
  }
  return vectors as number[][];
}

/** The way pgvector reads an embedding: [0.12,-0.03,...]. Use it as $1::vector. */
export const toVector = (embedding: number[]): string => `[${embedding.join(",")}]`;

/*
 * The test embedder is not a model. It gives each word its own places in the list, and puts the
 * few synonyms below in the same places. The same text always gets the same numbers, with no
 * network and no account. It can show that the search is wired correctly (the right company,
 * the citation, the threshold), and not how well the real model understands people.
 */
const SAME_MEANING = [
  ["discount", "rebate", "reduction", "offer"],
  ["return", "refund", "exchange"],
  ["customer", "client", "buyer", "shop"],
  ["bill", "invoice"],
  ["pay", "payment", "paid"],
  ["damaged", "broken", "spoiled"],
  ["highest", "maximum", "most", "biggest", "max"],
  ["day", "week", "month"],
  ["approval", "approve", "agree", "permission"],
  ["credit", "owe", "loan"],
  ["late", "overdue"],
  ["percent", "%"],
];
const SYNONYMS = new Map(SAME_MEANING.flatMap((words) => words.map((word) => [stem(word), stem(words[0]!)] as const)));
const COMMON = new Set("a an and any are at be can do does for from get give given gives has have how i if in is it its may more my no not of on or our than that the their them they this to up us we what when which who will with you your".split(" "));

function testEmbedding(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  vector[0] = 0.01; // So a text with no known word is still not all zeros.
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+|%/gu) ?? []) {
    if (COMMON.has(word)) continue;
    const root = stem(word);
    const meaning = SYNONYMS.get(root) ?? root;
    // Four places, because two unrelated words can share one by chance. Sharing all four is very unlikely.
    for (let copy = 0; copy < 4; copy++) vector[1 + (hash(`${copy}:${meaning}`) % (DIMENSIONS - 1))]! += 1;
  }
  const length = Math.hypot(...vector);
  return vector.map((n) => n / length);
}

/** "returned" and "returns" become "return". Rough, and good enough for the tests. */
function stem(word: string): string {
  return word.length > 4 ? word.replace(/(ing|ed|es|s)$/, "") : word;
}

/** FNV-1a: a small, well-known way to turn a word into a number, the same one every time. */
function hash(word: string): number {
  let value = 0x811c9dc5;
  for (const char of word) value = Math.imul(value ^ char.codePointAt(0)!, 0x01000193) >>> 0;
  return value;
}
