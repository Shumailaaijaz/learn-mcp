/**
 * The ten business questions. Each is SQL we wrote and reviewed. The model picks a name
 * and a few values, and never writes SQL.
 *
 * Every query takes the same four parameters:
 *   $1 the company, from the verified token   $2 first day, or null for no limit
 *   $3 last day, or null for no limit         $4 how many rows to return
 */
import type { Query } from "./db";

export type Cell = string | number | null;
export type ResultRow = Record<string, Cell>;

// Reused below. Postgres returns numeric as text, to keep every digit, so amounts are
// turned into plain numbers for the model only at the very end.
const REVENUE = "sum(i.quantity * i.unit_price)::float8";
const IN_PERIOD = "($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)";
const SALES = `FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;
const WITH_CUSTOMER = "JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id";
const WITH_PRODUCT = "JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id";
const WITH_CATEGORY = "JOIN categories g ON g.org_id = p.org_id AND g.category_id = p.category_id";

// Where the customer was on the day of the order: the first city they left after that day,
// or, if they never moved since, the city they are in now.
const CITY_THEN = `coalesce((SELECT past.city FROM customer_past_cities past
    WHERE past.org_id = o.org_id AND past.customer_id = o.customer_id AND past.moved_on > o.order_date
    ORDER BY past.moved_on LIMIT 1), c.city)`;

export const QUESTIONS = {
  monthly_revenue: {
    meaning: "revenue and number of orders in each month",
    sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, ${REVENUE} AS revenue, count(DISTINCT o.order_id)::int AS orders
      ${SALES} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY 1 ORDER BY 1 DESC LIMIT $4`,
  },
  average_order_value: {
    meaning: "the average value of an order in each month",
    sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month,
        round(sum(i.quantity * i.unit_price) / count(DISTINCT o.order_id), 2)::float8 AS average_order_value
      ${SALES} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY 1 ORDER BY 1 DESC LIMIT $4`,
  },
  top_products: {
    meaning: "products with the most revenue",
    sql: `SELECT p.name AS product, ${REVENUE} AS revenue, sum(i.quantity)::int AS units
      ${SALES} ${WITH_PRODUCT} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY p.product_id, p.name ORDER BY revenue DESC, p.name LIMIT $4`,
  },
  best_customers: {
    meaning: "customers who spent the most",
    sql: `SELECT c.name AS customer, c.city, ${REVENUE} AS revenue, count(DISTINCT o.order_id)::int AS orders
      ${SALES} ${WITH_CUSTOMER} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, c.name LIMIT $4`,
  },
  revenue_by_category: {
    meaning: "revenue for each product category",
    sql: `SELECT g.name AS category, ${REVENUE} AS revenue
      ${SALES} ${WITH_PRODUCT} ${WITH_CATEGORY} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY g.category_id, g.name ORDER BY revenue DESC, g.name LIMIT $4`,
  },
  revenue_by_city: {
    meaning: "revenue by the city each customer was in on the day of the order, so a move doesn't change old reports",
    sql: `SELECT ${CITY_THEN} AS city, ${REVENUE} AS revenue, count(DISTINCT c.customer_id)::int AS customers
      ${SALES} ${WITH_CUSTOMER} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY 1 ORDER BY revenue DESC, 1 LIMIT $4`,
  },
  largest_orders: {
    meaning: "the single orders with the highest value",
    sql: `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer, ${REVENUE} AS order_value
      ${SALES} ${WITH_CUSTOMER} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY o.order_id, o.order_date, c.name ORDER BY order_value DESC, o.order_id LIMIT $4`,
  },
  repeat_customers: {
    meaning: "customers with more than one order, most orders first",
    sql: `SELECT c.name AS customer, count(*)::int AS orders, to_char(max(o.order_date), 'YYYY-MM-DD') AS latest_order
      FROM orders o ${WITH_CUSTOMER} WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY c.customer_id, c.name HAVING count(*) > 1 ORDER BY orders DESC, c.name LIMIT $4`,
  },
  quiet_customers: {
    meaning: "customers who ordered before from_date but not in the period, so from_date is required",
    sql: `SELECT c.name AS customer, c.email, to_char(max(o.order_date), 'YYYY-MM-DD') AS latest_order_before_period
      FROM orders o ${WITH_CUSTOMER} WHERE o.org_id = $1 AND o.order_date < $2::date
        AND NOT EXISTS (SELECT 1 FROM orders later WHERE later.org_id = o.org_id AND later.customer_id = o.customer_id
          AND later.order_date >= $2::date AND ($3::date IS NULL OR later.order_date <= $3::date))
      GROUP BY c.customer_id, c.name, c.email ORDER BY max(o.order_date), c.name LIMIT $4`,
  },
  unsold_products: {
    meaning: "products in the catalog with no sale in the period",
    sql: `SELECT p.name AS product, g.name AS category, p.price::float8 AS catalog_price
      FROM products p ${WITH_CATEGORY}
      WHERE p.org_id = $1 AND NOT EXISTS (SELECT 1 ${SALES}
        WHERE i.org_id = p.org_id AND i.product_id = p.product_id AND ${IN_PERIOD})
      ORDER BY p.name LIMIT $4`,
  },
} as const satisfies Record<string, { meaning: string; sql: string }>;

/** What get_sales_summary groups by, and the question that already answers it. */
export const SUMMARIES = { month: "monthly_revenue", product: "top_products", customer: "best_customers" } as const;
export type SummaryGroup = keyof typeof SUMMARIES;
export const SUMMARY_GROUPS = Object.keys(SUMMARIES) as [SummaryGroup, ...SummaryGroup[]];

export type Question = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [Question, ...Question[]];

// These read the newest month first, so the limit drops the oldest months and never the latest one.
const BY_MONTH: readonly Question[] = ["monthly_revenue", "average_order_value"];

export interface Answer {
  rows: ResultRow[];
  /** True if there are more rows than the limit let through. */
  moreRows: boolean;
  /** The first and last order dates the company has, so the model knows what "last month" can mean. */
  dataFrom: string | null;
  dataTo: string | null;
}

export async function answerQuestion(
  query: Query,
  orgId: string,
  question: Question,
  { from, to, limit }: { from?: string | undefined; to?: string | undefined; limit: number },
): Promise<Answer> {
  // One row more than asked for tells us whether anything was left out.
  const rows = await query<ResultRow>(QUESTIONS[question].sql, [orgId, from ?? null, to ?? null, limit + 1]);
  const [range] = await query<{ first: string | null; last: string | null }>(
    "SELECT to_char(min(order_date), 'YYYY-MM-DD') AS first, to_char(max(order_date), 'YYYY-MM-DD') AS last FROM orders WHERE org_id = $1",
    [orgId],
  );
  const kept = rows.slice(0, limit);
  return {
    rows: BY_MONTH.includes(question) ? kept.reverse() : kept, // Months are shown oldest to newest.
    moreRows: rows.length > limit,
    dataFrom: range?.first ?? null,
    dataTo: range?.last ?? null,
  };
}

/** Totals for the whole period, so they are right even when the limit leaves rows out. */
export async function periodTotals(query: Query, orgId: string, from?: string, to?: string): Promise<{ revenue: number; orders: number }> {
  const [totals] = await query<{ revenue: number; orders: number }>(
    `SELECT coalesce(${REVENUE}, 0) AS revenue, count(DISTINCT o.order_id)::int AS orders ${SALES} WHERE o.org_id = $1 AND ${IN_PERIOD}`,
    [orgId, from ?? null, to ?? null],
  );
  return totals ?? { revenue: 0, orders: 0 };
}
