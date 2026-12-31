/** Orders: listing them page by page, and recording a new one. */
import type { Query } from "./db";

/** A mistake the model can fix. The message is written for it, and names only the caller's own data. */
export class OrderError extends Error {}

export interface OrderFilters {
  from?: string | undefined;
  to?: string | undefined;
  customer?: string | undefined;
  product?: string | undefined;
}

export interface OrderRow {
  order_id: number;
  order_date: string;
  customer: string;
  items: string;
  total: number;
}

export interface OrderPage {
  orders: OrderRow[];
  nextCursor: string | null;
  /** All orders that match the filters, on every page together. */
  matchingOrders: number;
  matchingRevenue: number;
}

// position() and not LIKE, so a % or _ in what the user typed is an ordinary character.
const MATCHES = `o.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)
  AND ($4::text IS NULL OR position(lower($4) IN lower(c.name)) > 0 OR lower(c.email) = lower($4))
  AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM order_items x
    JOIN products xp ON xp.org_id = x.org_id AND xp.product_id = x.product_id
    WHERE x.org_id = o.org_id AND x.order_id = o.order_id AND position(lower($5) IN lower(xp.name)) > 0))`;
const FROM = "FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id";

/**
 * Newest first. The cursor remembers the last order shown, not a page number, so an order
 * added while someone is paging can't make another one appear twice or go missing.
 */
export async function listOrders(query: Query, orgId: string, filters: OrderFilters, limit: number, cursor?: string): Promise<OrderPage> {
  const after = cursor === undefined ? null : readCursor(cursor);
  const params = [orgId, filters.from ?? null, filters.to ?? null, filters.customer ?? null, filters.product ?? null];
  // One row more than asked for tells us whether there is another page.
  const rows = await query<OrderRow>(
    `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer, line.items, line.total
     ${FROM} CROSS JOIN LATERAL (
       SELECT string_agg(i.quantity || ' x ' || p.name, ', ' ORDER BY p.name) AS items, sum(i.quantity * i.unit_price)::float8 AS total
       FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE i.org_id = o.org_id AND i.order_id = o.order_id) AS line
     WHERE ${MATCHES} AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
     ORDER BY o.order_date DESC, o.order_id DESC LIMIT $8`,
    [...params, after?.date ?? null, after?.orderId ?? null, limit + 1],
  );
  const [all] = await query<{ orders: number; revenue: number }>(
    `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue
     ${FROM} JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id WHERE ${MATCHES}`,
    params,
  );
  const orders = rows.slice(0, limit);
  const last = orders.at(-1);
  return {
    orders,
    nextCursor: rows.length > limit && last ? writeCursor(last) : null,
    matchingOrders: all?.orders ?? 0,
    matchingRevenue: all?.revenue ?? 0,
  };
}

/**
 * A chat app cuts off a result of about 150,000 characters, and a widget can't read half of
 * one. The rows are sent twice, as text and as data. 50 ordinary orders are far below this,
 * so only a page of orders with dozens of products each loses the end of its product lists.
 */
const LARGEST_PAGE = 50_000;

export function shortenLongLines(orders: OrderRow[]): OrderRow[] {
  if (JSON.stringify(orders).length <= LARGEST_PAGE) return orders;
  return orders.map((order) => (order.items.length > 300 ? { ...order, items: `${order.items.slice(0, 300)}…` } : order));
}

/** The cursor holds only a place in the list. The company always comes from the token. */
const writeCursor = (last: OrderRow) => btoa(`${last.order_date}/${last.order_id}`);

function readCursor(cursor: string): { date: string; orderId: number } {
  let text = "";
  try {
    text = atob(cursor);
  } catch {
    // Not base64. The check below refuses it.
  }
  const [, date, id] = /^(\d{4}-\d{2}-\d{2})\/(\d{1,9})$/.exec(text) ?? [];
  if (!date || !id || new Date(date).toJSON()?.slice(0, 10) !== date) {
    throw new OrderError("This cursor is not valid. Use next_cursor exactly as list_orders returned it, or leave cursor out to start at the first page.");
  }
  return { date, orderId: Number(id) };
}

export interface NewOrder {
  customer: string;
  items: { product: string; quantity: number }[];
  date?: string | undefined;
}

export interface SavedOrder {
  order_id: number;
  order_date: string;
  customer: string;
  items: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}

/** Another call saved an order from this draft a moment ago. */
class DraftTaken extends Error {}

/** Saves the order and its lines. Runs inside forTenant's transaction, so a failure anywhere saves nothing. */
export async function createOrder(query: Query, orgId: string, order: NewOrder, draftId: string | null = null): Promise<SavedOrder> {
  const { today, too_late } = (
    await query<{ today: string; too_late: boolean }>(
      // The company's own day: at 2 a.m. in Pakistan it is still yesterday in UTC.
      `SELECT to_char(d.today, 'YYYY-MM-DD') AS today, coalesce($1::date > d.today, false) AS too_late
       FROM (SELECT (now() AT TIME ZONE 'Asia/Karachi')::date AS today) AS d`,
      [order.date ?? null],
    )
  )[0]!;
  if (too_late) throw new OrderError(`order_date is in the future. Today is ${today}. Use today or an earlier date.`);

  const customer = await findCustomer(query, orgId, order.customer);
  const products = await findProducts(query, orgId, order.items.map((item) => item.product));

  const [saved] = await query<{ order_id: number; order_date: string }>(
    `INSERT INTO orders (org_id, customer_id, order_date, draft_id) VALUES ($1, $2, $3::date, $4::uuid)
     ON CONFLICT (org_id, draft_id) DO NOTHING RETURNING order_id, to_char(order_date, 'YYYY-MM-DD') AS order_date`,
    [orgId, customer.customer_id, order.date ?? today, draftId],
  );
  if (!saved) throw new DraftTaken();
  // The price comes from the products table and never from the caller. It is copied, so a
  // later change of price leaves this order as it was sold.
  const lines = await query<{ product_id: number; quantity: number; unit_price: number; line_total: number }>(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT p.org_id, $2, p.product_id, line.quantity, p.price
     FROM unnest($3::int[], $4::int[]) AS line(product_id, quantity)
     JOIN products p ON p.org_id = $1 AND p.product_id = line.product_id
     RETURNING product_id, quantity, unit_price::float8, (quantity * unit_price)::float8 AS line_total`,
    [orgId, saved.order_id, products.map((p) => p.product_id), order.items.map((item) => item.quantity)],
  );
  if (lines.length !== order.items.length) throw new Error("Some order lines were not saved"); // Undoes the whole order.

  const items = products.map(({ product_id, name }) => {
    const { quantity, unit_price, line_total } = lines.find((line) => line.product_id === product_id)!;
    return { product: name, quantity, unit_price, line_total };
  });
  return { ...saved, customer: customer.name, items, total: items.reduce((sum, item) => sum + item.line_total, 0) };
}

/** Saves the order of a draft once, however often it is called. A repeated call gets the order that is there. */
export async function createOrderOnce(query: Query, orgId: string, order: NewOrder, draftId: string): Promise<SavedOrder & { already_saved: boolean }> {
  const before = await orderOfDraft(query, orgId, draftId);
  if (before) return { ...before, already_saved: true };
  try {
    return { ...(await createOrder(query, orgId, order, draftId)), already_saved: false };
  } catch (error) {
    if (!(error instanceof DraftTaken)) throw error;
    // Two calls at the same moment. Postgres made this one wait until the other had saved.
    return { ...(await orderOfDraft(query, orgId, draftId))!, already_saved: true };
  }
}

/** The order that was saved from a draft, or null. */
export async function orderOfDraft(query: Query, orgId: string, draftId: string): Promise<SavedOrder | null> {
  const [order] = await query<SavedOrder>(
    `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer, line.items, line.total
     ${FROM} CROSS JOIN LATERAL (
       SELECT json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price, 'line_total', i.quantity * i.unit_price) ORDER BY p.name) AS items,
         sum(i.quantity * i.unit_price)::float8 AS total
       FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE i.org_id = o.org_id AND i.order_id = o.order_id) AS line
     WHERE o.org_id = $1 AND o.draft_id = $2::uuid`,
    [orgId, draftId],
  );
  return order ?? null;
}

/** Checks names before they go on a draft, so a mistake shows at once and not when it is submitted. */
export async function checkNames(query: Query, orgId: string, customer: string | undefined, products: string[]) {
  return {
    customer: customer === undefined ? undefined : await findCustomer(query, orgId, customer),
    products: products.length ? (await findProducts(query, orgId, products)).map((product) => product.name) : [],
  };
}

/** Today's catalog prices, by product name. */
export async function pricesOf(query: Query, orgId: string, products: string[]): Promise<Map<string, number>> {
  const rows = await query<{ name: string; price: number }>("SELECT name, price::float8 AS price FROM products WHERE org_id = $1 AND name = ANY($2)", [orgId, products]);
  return new Map(rows.map((row) => [row.name, row.price]));
}

export interface OrderChoices {
  /** Names that create_order accepts. A name that two customers share is their email here. */
  customers: string[];
  products: { product: string; unit_price: number }[];
  more_customers: boolean;
  more_products: boolean;
  today: string;
}

/** What the order form offers to pick from. Long lists are cut, to keep the result small. */
const MOST_CHOICES = 200;

export async function orderChoices(query: Query, orgId: string): Promise<OrderChoices> {
  const customers = await query<{ customer: string }>(
    `SELECT CASE WHEN count(*) OVER (PARTITION BY lower(name)) > 1 THEN email ELSE name END AS customer
     FROM customers WHERE org_id = $1 ORDER BY name, email LIMIT $2`,
    [orgId, MOST_CHOICES + 1],
  );
  const products = await query<{ product: string; unit_price: number }>(
    "SELECT name AS product, price::float8 AS unit_price FROM products WHERE org_id = $1 ORDER BY name LIMIT $2",
    [orgId, MOST_CHOICES + 1],
  );
  const [day] = await query<{ today: string }>("SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS today", []);
  return {
    customers: customers.slice(0, MOST_CHOICES).map((row) => row.customer),
    products: products.slice(0, MOST_CHOICES),
    more_customers: customers.length > MOST_CHOICES,
    more_products: products.length > MOST_CHOICES,
    today: day!.today,
  };
}

/** By email, or by name in any mix of capitals. */
async function findCustomer(query: Query, orgId: string, wanted: string): Promise<{ customer_id: number; name: string; email: string }> {
  const found = await query<{ customer_id: number; name: string; email: string }>(
    "SELECT customer_id, name, email FROM customers WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2)) ORDER BY email LIMIT 5",
    [orgId, wanted],
  );
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    throw new OrderError(`Several customers are called that. Ask the user which one, and use their email: ${found.map((c) => c.email).join(", ")}.`);
  }
  // The same words whether nobody has this customer or another company does. Saying "that is
  // not yours" would tell the caller that the row exists.
  const own = await query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 20", [orgId]);
  throw new OrderError(`Customer not found. ${known("customers", own)}`);
}

async function findProducts(query: Query, orgId: string, wanted: string[]): Promise<{ product_id: number; name: string }[]> {
  const found = await query<{ product_id: number; name: string }>(
    "SELECT product_id, name FROM products WHERE org_id = $1 AND lower(name) = ANY($2) ORDER BY name",
    [orgId, wanted.map((name) => name.toLowerCase())],
  );
  const result = wanted.map((name) => found.find((p) => p.name.toLowerCase() === name.toLowerCase()));
  const missing = result.flatMap((product, at) => (product ? [] : [at + 1]));
  if (missing.length > 0) {
    const own = await query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 30", [orgId]);
    throw new OrderError(`Product not found, item ${missing.join(" and ")}. ${known("products", own)}`);
  }
  return result as { product_id: number; name: string }[];
}

const known = (what: string, rows: { name: string }[]) =>
  rows.length > 0 ? `Your company's ${what} include: ${rows.map((row) => row.name).join(", ")}.` : `Your company has no ${what} yet.`;
