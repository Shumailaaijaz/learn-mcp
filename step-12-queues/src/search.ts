/**
 * Search by meaning, inside one company. The question is embedded first, by the same model as
 * the stored rows. Then Postgres orders this company's rows by cosine distance (<=>).
 *
 * Something is always nearest, also for a question the documents don't answer. So a result
 * counts only above a threshold. Below it the search abstains: it says it found nothing,
 * and never offers the closest wrong rule.
 */
import type { Query } from "./db";
import { TEST_MODEL, toVector, WORKERS_AI_MODEL, type Embedder } from "./embeddings.ts"; // With .ts, because the eval script runs this file in Node.

/** The lowest similarity that counts. Each model has its own scale, so each has its own numbers. */
const THRESHOLDS: Record<string, { policy: number; product: number }> = {
  // Policy: npm run eval:retrieval gives 0.57 for the closest off-topic question and 0.67 for the
  // weakest right rule. Shorter questions, tried by hand, gave right rules from 0.60.
  [WORKERS_AI_MODEL]: { policy: 0.59, product: 0.5 },
  [TEST_MODEL]: { policy: 0.25, product: 0.25 },
};

export const MOST_PASSAGES = 3;
export const MOST_PRODUCTS = 5;

/** What the question became, and which model did it. */
export interface Embedded {
  vector: number[];
  model: string;
}

export interface FoundPassage {
  document: string;
  title: string;
  line: number;
  rule: string;
  similarity: number;
}

export interface FoundProduct {
  product: string;
  description: string | null;
  category: string;
  price: number;
  /** null for a product found by its name that has no embedding of this model yet. */
  similarity: number | null;
  found_by: "name" | "meaning";
}

/** A problem that the person can pass on to whoever runs the server. */
export class SearchError extends Error {}

/** The policy passages that are close enough, nearest first. Empty means: abstain. */
export async function searchPolicies(query: Query, orgId: string, question: Embedded): Promise<FoundPassage[]> {
  // Once a table is big enough for the vector index (migration 011), the index picks its nearest
  // rows from every company first, and the company filter comes after. This setting makes it go
  // on until enough of this company's rows are found. It ends with the transaction.
  await query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)", []);
  const nearest = await nearestPassages(query, orgId, question);
  if (nearest.length === 0) await refuseOtherModel(query, "policy_passages", "embedding_model", orgId);
  return nearest.filter((passage) => passage.similarity >= thresholds(question.model).policy);
}

/**
 * The products whose name was used, then the ones whose description is close enough.
 *
 * Search by words is here because the questions showed it helps: a name with a size, such as
 * "Garam Masala 200g", means little to the model, and by meaning alone it was not found. The
 * policy search doesn't have it: its questions already find every right rule by meaning.
 */
export async function searchProducts(query: Query, orgId: string, need: string, embedded: Embedded): Promise<FoundProduct[]> {
  const named = await productsNamed(query, orgId, need, embedded);
  const nearest = await nearestProducts(query, orgId, embedded);
  if (named.length + nearest.length === 0) await refuseOtherModel(query, "products", "description_embedding_model", orgId);
  const names = new Set(named.map((product) => product.product));
  const close = nearest.filter((product) => product.similarity! >= thresholds(embedded.model).product && !names.has(product.product));
  return [...named, ...close].slice(0, MOST_PRODUCTS);
}

/** Before the threshold. The ORDER BY has to stay like this: only then can a vector index be used later. */
export function nearestPassages(query: Query, orgId: string, { vector, model }: Embedded): Promise<FoundPassage[]> {
  return query<FoundPassage>(
    `SELECT p.document_id AS document, d.title, p.line, p.content AS rule, round((1 - (p.embedding <=> $2::vector))::numeric, 3)::float8 AS similarity
     FROM policy_passages p JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector LIMIT $4`,
    [orgId, toVector(vector), model, MOST_PASSAGES],
  );
}

export function nearestProducts(query: Query, orgId: string, { vector, model }: Embedded): Promise<FoundProduct[]> {
  return query<FoundProduct>(
    `SELECT p.name AS product, p.description, c.name AS category, p.price::float8 AS price,
       round((1 - (p.description_embedding <=> $2::vector))::numeric, 3)::float8 AS similarity, 'meaning' AS found_by
     FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_embedding_model = $3
     ORDER BY p.description_embedding <=> $2::vector LIMIT $4`,
    [orgId, toVector(vector), model, MOST_PRODUCTS],
  );
}

/**
 * Products found by words: every word of the text is in the name ("ghee 1kg"), or the whole
 * name is in the text ("do you have Desi Ghee 1kg?"). 'simple' keeps words as they are.
 */
export function productsNamed(query: Query, orgId: string, text: string, { vector, model }: Embedded): Promise<FoundProduct[]> {
  return query<FoundProduct>(
    `SELECT p.name AS product, p.description, c.name AS category, p.price::float8 AS price,
       CASE WHEN p.description_embedding_model = $3 THEN round((1 - (p.description_embedding <=> $2::vector))::numeric, 3)::float8 END AS similarity,
       'name' AS found_by
     FROM products p JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1
       AND (to_tsvector('simple', p.name) @@ plainto_tsquery('simple', $5) OR to_tsvector('simple', $5) @@ plainto_tsquery('simple', p.name))
     ORDER BY p.name LIMIT $4`,
    [orgId, toVector(vector), model, MOST_PRODUCTS, text],
  );
}

/** Embeds the descriptions of all of a company's products again. Returns how many there are. */
export async function embedProducts(query: Query, orgId: string, embedder: Embedder): Promise<number> {
  const products = await query<{ product_id: number; description: string }>(
    "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
    [orgId],
  );
  const vectors = await embedder.embed(products.map((product) => product.description));
  await query(
    `UPDATE products AS p SET description_embedding = e.embedding::vector, description_embedding_model = $4
     FROM unnest($2::int[], $3::text[]) AS e (product_id, embedding) WHERE p.org_id = $1 AND p.product_id = e.product_id`,
    [orgId, products.map((product) => product.product_id), vectors.map(toVector), embedder.model],
  );
  return products.length;
}

/** Rows of another model can't be compared with this question. Saying so beats "nothing found". */
async function refuseOtherModel(query: Query, table: "policy_passages" | "products", column: string, orgId: string): Promise<void> {
  const rows = await query(`SELECT 1 FROM ${table} WHERE org_id = $1 AND ${column} IS NOT NULL LIMIT 1`, [orgId]);
  if (rows.length > 0) {
    throw new SearchError("This company's texts were embedded with another model than the server uses now, so they can't be searched. Stockroom has to run npm run embed for this company.");
  }
}

function thresholds(model: string) {
  const found = THRESHOLDS[model];
  if (!found) throw new Error(`No threshold is set for the model ${model}`);
  return found;
}
