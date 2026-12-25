/** The database design itself: describing the tables, and comparing them with the spreadsheet. */
import type { Query } from "./db";
import { answerQuestion, type ResultRow } from "./questions";

export interface TableInfo {
  table: string;
  your_rows: number;
  columns: { name: string; type: string; required: boolean }[];
  primary_key: string[];
  foreign_keys: { columns: string[]; references: string }[];
}

/** The clean tables, parents first. The only names that ever reach the SQL below. */
const TABLES = ["customers", "customer_past_cities", "categories", "products", "orders", "order_items"];

/** Columns, keys and links, with no sample rows, so the answer stays small. */
export async function describeSchema(query: Query, orgId: string): Promise<TableInfo[]> {
  const columns = await query<{ table: string; name: string; type: string; required: boolean }>(
    `SELECT t.relname AS "table", a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required
     FROM pg_class t JOIN pg_attribute a ON a.attrelid = t.oid
     WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1) AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY t.relname, a.attnum`,
    [TABLES],
  );
  // conkey lists the key's columns by number. The subquery turns them into names, in order.
  const keys = await query<{ table: string; kind: "p" | "f"; columns: string[]; parent: string | null }>(
    `SELECT t.relname AS "table", k.contype AS kind, parent.relname AS parent,
       ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY AS part(attnum, place)
         JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = part.attnum ORDER BY part.place) AS columns
     FROM pg_constraint k JOIN pg_class t ON t.oid = k.conrelid LEFT JOIN pg_class parent ON parent.oid = k.confrelid
     WHERE t.relnamespace = 'public'::regnamespace AND t.relname = ANY($1) AND k.contype IN ('p', 'f')
     ORDER BY t.relname, k.conname`,
    [TABLES],
  );
  const [counts] = await query<Record<string, number>>(
    `SELECT ${TABLES.map((t) => `(SELECT count(*)::int FROM ${t} WHERE org_id = $1) AS ${t}`).join(", ")}`,
    [orgId],
  );
  return TABLES.map((table) => ({
    table,
    your_rows: counts?.[table] ?? 0,
    columns: columns.filter((c) => c.table === table).map(({ name, type, required }) => ({ name, type, required })),
    primary_key: keys.find((k) => k.table === table && k.kind === "p")?.columns ?? [],
    foreign_keys: keys
      .filter((k) => k.table === table && k.kind === "f")
      .map((k) => ({ columns: k.columns, references: k.parent ?? "" })),
  }));
}

/** Questions both designs can try to answer, and the spreadsheet column each one groups by. */
export const COMPARED = {
  revenue_by_city: { flatColumn: "customer_city", label: "city" },
  revenue_by_category: { flatColumn: "category_name", label: "category" },
  best_customers: { flatColumn: "customer_name", label: "customer" },
} as const;
export type ComparedQuestion = keyof typeof COMPARED;
export const COMPARED_NAMES = Object.keys(COMPARED) as [ComparedQuestion, ...ComparedQuestion[]];

export interface Comparison {
  differences: { name: string; spreadsheet: number | null; normalized: number | null }[];
  same: number;
  anomalies: {
    rows_with_several_products: number;
    customers_with_two_cities: { customer: string; cities: string[]; correct_city: string }[];
    products_with_two_categories: { product: string; categories: string[]; correct_category: string }[];
    products_missing_from_spreadsheet: string[];
    customers_lost_if_one_order_is_deleted: string[];
  };
}

export async function compareDesigns(query: Query, orgId: string, question: ComparedQuestion): Promise<Comparison> {
  const { flatColumn, label } = COMPARED[question];
  // The query most people would write on the spreadsheet. A cell like "320, 480" is not a
  // number, so rows that hold several products have to be left out, and the total is short.
  const flat = await query<{ name: string; revenue: number }>(
    `SELECT ${flatColumn} AS name, sum(quantity::int * unit_price::numeric)::float8 AS revenue
     FROM (SELECT * FROM staging.flat_sales WHERE org_id = $1 AND position(',' IN product_name) = 0 OFFSET 0) AS one_product
     GROUP BY 1`,
    [orgId],
  );
  const { rows } = await answerQuestion(query, orgId, question, { limit: 100 });
  const spreadsheet = new Map(flat.map((row) => [row.name, row.revenue]));
  const normalized = new Map(rows.map((row: ResultRow) => [String(row[label]), Number(row.revenue)]));
  const names = [...new Set([...normalized.keys(), ...spreadsheet.keys()])];
  const pairs = names.map((name) => ({
    name,
    spreadsheet: spreadsheet.get(name) ?? null,
    normalized: normalized.get(name) ?? null,
  }));
  const differences = pairs.filter((pair) => pair.spreadsheet !== pair.normalized);

  const [packed] = await query<{ rows: number }>(
    "SELECT count(*)::int AS rows FROM staging.flat_sales WHERE org_id = $1 AND position(',' IN product_name) > 0",
    [orgId],
  );
  // Update anomaly: the customer moved, and only some of their rows were changed.
  const cities = await query<{ customer: string; cities: string[]; correct_city: string }>(
    `SELECT c.name AS customer, array_agg(DISTINCT f.customer_city) AS cities, c.city AS correct_city
     FROM staging.flat_sales f JOIN customers c ON c.org_id = f.org_id AND c.email = f.customer_email
     WHERE f.org_id = $1 GROUP BY c.customer_id, c.name, c.city HAVING count(DISTINCT f.customer_city) > 1 ORDER BY c.name`,
    [orgId],
  );
  const categories = await query<{ product: string; categories: string[]; correct_category: string }>(
    `SELECT p.name AS product, array_agg(DISTINCT f.category_name) AS categories, g.name AS correct_category
     FROM staging.flat_sales f JOIN products p ON p.org_id = f.org_id AND p.name = f.product_name
       JOIN categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
     WHERE f.org_id = $1 GROUP BY p.product_id, p.name, g.name HAVING count(DISTINCT f.category_name) > 1 ORDER BY p.name`,
    [orgId],
  );
  // Insert anomaly: a product nobody has bought has no row to live in.
  const missing = await query<{ name: string }>(
    `SELECT p.name FROM products p WHERE p.org_id = $1
       AND NOT EXISTS (SELECT 1 FROM order_items i WHERE i.org_id = p.org_id AND i.product_id = p.product_id) ORDER BY p.name`,
    [orgId],
  );
  // Delete anomaly: delete this customer's only order, and the customer is gone too.
  const single = await query<{ name: string }>(
    `SELECT min(customer_name) AS name FROM staging.flat_sales WHERE org_id = $1
     GROUP BY customer_email HAVING count(DISTINCT order_id) = 1 ORDER BY 1`,
    [orgId],
  );
  return {
    differences,
    same: pairs.length - differences.length,
    anomalies: {
      rows_with_several_products: packed?.rows ?? 0,
      customers_with_two_cities: cities,
      products_with_two_categories: categories,
      products_missing_from_spreadsheet: missing.map((row) => row.name),
      customers_lost_if_one_order_is_deleted: single.map((row) => row.name),
    },
  };
}
