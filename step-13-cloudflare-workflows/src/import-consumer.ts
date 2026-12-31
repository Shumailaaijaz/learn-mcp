/**
 * The other half of a bulk import: saves the rows that wait on the queue.
 *
 * A queue can deliver a message twice, and it can deliver it long after it was sent. So:
 *   - a row's result and its order are saved in one transaction, under the import ID and row
 *     number. A second delivery finds the row there and does nothing.
 *   - the message says who asked, but not what they may do. That is looked up again right
 *     before every write, because they may have been removed or demoted since.
 *
 * What is tried again: only what may go better later, such as a database that doesn't answer.
 * What is not: a bad row (it gets a reason), a person who may no longer import (the import is
 * refused), and a message that fits no import (it is dropped).
 */
import { z } from "zod";
import { findRole } from "./companies";
import { describeError, findHome, forTenant, type Query } from "./db";
import { closeImport, COLUMNS, mayImport, type ImportMessage, type ImportRow } from "./imports";
import { MOST_UNITS } from "./user-state";

/** Rows saved in one transaction, after one look at the person's role. Few, so a removal counts almost at once. */
export const ROWS_IN_A_WRITE = 10;

const message = z.object({
  tenant: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string() }),
  importId: z.uuid(),
  rows: z.array(z.object({ row: z.number().int().min(2), cells: z.array(z.string()) })).min(1),
});

/** The Worker's queue() handler. Both queues come here. */
export async function consumeImports(batch: MessageBatch): Promise<void> {
  const handle = batch.queue.endsWith("-dlq") ? giveUp : saveRows;
  for (const delivery of batch.messages) {
    const read = message.safeParse(delivery.body);
    if (!read.success) {
      console.error("Dropped a queue message that is not an import:", JSON.stringify({ queue: batch.queue, id: delivery.id }));
      delivery.ack(); // It would be just as wrong the next time.
      continue;
    }
    const { importId, tenant } = read.data;
    const about = { orgId: tenant.orgId, requestId: tenant.requestId, importId, attempt: delivery.attempts };
    try {
      const outcome = await handle(read.data);
      console.log("Import message handled:", JSON.stringify({ ...about, outcome }));
      delivery.ack();
    } catch (error) {
      // Each message is answered by itself, so one that fails doesn't bring its neighbour back.
      console.error("Import message failed, and will be tried again:", JSON.stringify({ ...about, error: describeError(error) }));
      delivery.retry();
    }
  }
}

type Outcome = "saved" | "refused" | "closed" | "gave up";

async function saveRows({ tenant, importId, rows }: ImportMessage): Promise<Outcome> {
  const { orgId, userId } = tenant;
  const home = { orgId, ...(await findHome(orgId)) };
  for (let at = 0; at < rows.length; at += ROWS_IN_A_WRITE) {
    const role = await findRole(orgId, userId);
    if (!mayImport(role)) {
      const reason = role ? "The person who started this import is no longer an admin of the company." : "The person who started this import is no longer a member of the company.";
      await forTenant(home, (query) => closeImport(query, orgId, importId, "refused", `${reason} Rows saved before that stay.`, userId), { write: true });
      return "refused";
    }
    const open = await forTenant(home, (query) => importRows(query, orgId, userId, importId, rows.slice(at, at + ROWS_IN_A_WRITE)), { write: true });
    if (!open) return "closed";
  }
  return "saved";
}

/**
 * The dead-letter queue: every try failed. The rows that have no result yet get one, so the
 * import can finish. It saves no order, so it needs no role.
 */
async function giveUp({ tenant, importId, rows }: ImportMessage): Promise<Outcome> {
  const { orgId, userId } = tenant;
  const home = { orgId, ...(await findHome(orgId)) };
  const reason = "The row could not be saved after several tries. Send it again in a new file.";
  const open = await forTenant(home, (query) => failRows(query, orgId, userId, importId, rows.map(({ row }) => row), reason), { write: true });
  return open ? "gave up" : "closed";
}

/** Today in the company's own time zone, or null when this company and person have no such import running. */
async function openImport(query: Query, orgId: string, userId: string, importId: string): Promise<string | null> {
  // FOR SHARE: nobody can close the import while these rows are being saved.
  const [found] = await query<{ today: string }>(
    `SELECT to_char(now() AT TIME ZONE 'Asia/Karachi', 'YYYY-MM-DD') AS today FROM imports
     WHERE org_id = $1 AND import_id = $2 AND user_id = $3 AND status = 'running' FOR SHARE`,
    [orgId, importId, userId],
  );
  return found?.today ?? null;
}

export async function failRows(query: Query, orgId: string, userId: string, importId: string, rows: number[], reason: string): Promise<boolean> {
  if (!(await openImport(query, orgId, userId, importId))) return false;
  await query(
    `INSERT INTO import_rows (org_id, import_id, row_number, reason) SELECT $1, $2::uuid, row_number, $4 FROM unnest($3::int[]) AS row_number
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [orgId, importId, rows, reason],
  );
  return true;
}

interface Sale {
  row: number;
  ref: string;
  date: string;
  customer: string;
  product: string;
  quantity: number;
  /** Text, not a number, so Postgres gets the very digits of the file. */
  price: string;
}
type Result = { orderId: number } | { reason: string };

/** Saves one group of rows in the caller's transaction. False when the import is not open. */
export async function importRows(query: Query, orgId: string, userId: string, importId: string, rows: ImportRow[]): Promise<boolean> {
  const today = await openImport(query, orgId, userId, importId);
  if (!today) return false;

  // Claim the rows first. One that is already there was saved by an earlier delivery.
  const claimed = await query<{ row_number: number }>(
    `INSERT INTO import_rows (org_id, import_id, row_number) SELECT $1, $2::uuid, row_number FROM unnest($3::int[]) AS row_number
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING RETURNING row_number`,
    [orgId, importId, rows.map(({ row }) => row)],
  );
  const mine = new Set(claimed.map((row) => row.row_number));
  if (mine.size === 0) return true;

  const results = new Map<number, Result>();
  const sales: Sale[] = [];
  for (const row of rows.filter(({ row }) => mine.has(row))) {
    const sale = readSale(row, today);
    if (typeof sale === "string") results.set(row.row, { reason: sale });
    else sales.push(sale);
  }
  if (sales.length > 0) await saveSales(query, orgId, sales, results);

  const done = [...results];
  await query(
    `UPDATE import_rows AS r SET order_id = result.order_id, reason = result.reason
     FROM unnest($3::int[], $4::int[], $5::text[]) AS result(row_number, order_id, reason)
     WHERE r.org_id = $1 AND r.import_id = $2 AND r.row_number = result.row_number`,
    [
      orgId,
      importId,
      done.map(([row]) => row),
      done.map(([, result]) => ("orderId" in result ? result.orderId : null)),
      done.map(([, result]) => ("reason" in result ? result.reason : null)),
    ],
  );
  return true;
}

/** Checks everything that needs no database. Returns the reason when the row can't be saved. */
export function readSale({ row, cells }: ImportRow, today: string): Sale | string {
  if (cells.length !== COLUMNS.length) return `The row has ${cells.length} cells, and the header has ${COLUMNS.length}. A comma inside a cell needs quotes around the cell.`;
  const [ref, date, customer, product, quantity, price] = cells as [string, string, string, string, string, string];
  const empty = COLUMNS.filter((_, at) => cells[at] === "");
  if (empty.length > 0) return `Empty: ${empty.join(", ")}.`;
  if (cells.some((cell) => cell.length > 200)) return "A cell is longer than 200 characters.";
  // Postgres can't store some of these, and the whole group would fail with them.
  if (cells.some((cell) => /\p{Cc}/u.test(cell))) return "A cell has a line break or another invisible character.";
  if (!z.iso.date().safeParse(date).success || date < "1900-01-01") return `order_date must be a real date like 2026-11-30, not ${quote(date)}.`;
  if (date > today) return `order_date ${quote(date)} is in the future.`;
  if (!/^\d{1,6}$/.test(quantity) || Number(quantity) < 1 || Number(quantity) > MOST_UNITS) return `quantity must be a whole number from 1 to ${MOST_UNITS}, not ${quote(quantity)}.`;
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(price)) return `unit_price must be a plain number like 1500 or 1500.50, not ${quote(price)}.`;
  return { row, ref, date, customer, product, quantity: Number(quantity), price };
}

/** Three questions for the whole group, and not three for each row: every question is a trip to the database. */
async function saveSales(query: Query, orgId: string, sales: Sale[], results: Map<number, Result>): Promise<void> {
  const lower = (texts: string[]) => [...new Set(texts.map((text) => text.toLowerCase()))];
  const customers = await query<{ customer_id: number; name: string; email: string }>(
    "SELECT customer_id, lower(name) AS name, lower(email) AS email FROM customers WHERE org_id = $1 AND (lower(name) = ANY($2) OR lower(email) = ANY($2))",
    [orgId, lower(sales.map((sale) => sale.customer))],
  );
  const products = await query<{ product_id: number; name: string }>(
    "SELECT product_id, lower(name) AS name FROM products WHERE org_id = $1 AND lower(name) = ANY($2) ORDER BY product_id",
    [orgId, lower(sales.map((sale) => sale.product))],
  );

  const known: (Sale & { customerId: number; productId: number })[] = [];
  for (const sale of sales) {
    const wanted = sale.customer.toLowerCase();
    const buyers = customers.filter(({ name, email }) => name === wanted || email === wanted);
    const product = products.find(({ name }) => name === sale.product.toLowerCase());
    if (buyers.length > 1) results.set(sale.row, { reason: `Several customers are called ${quote(sale.customer)}. Use the customer's email.` });
    else if (!buyers[0]) results.set(sale.row, { reason: `Customer ${quote(sale.customer)} not found.` });
    else if (!product) results.set(sale.row, { reason: `Product ${quote(sale.product)} not found.` });
    else known.push({ ...sale, customerId: buyers[0].customer_id, productId: product.product_id });
  }
  if (known.length === 0) return;

  // One order for each order_ref, from the first row that has it. An order_ref that is
  // already in the database is skipped here, and looked at below.
  const first = [...new Map([...known].reverse().map((sale) => [sale.ref, sale])).values()];
  const added = await query<{ order_id: number; order_ref: string }>(
    `INSERT INTO orders (org_id, order_ref, customer_id, order_date)
     SELECT $1, ref, customer_id, order_date FROM unnest($2::text[], $3::int[], $4::date[]) AS sale(ref, customer_id, order_date) ORDER BY ref
     ON CONFLICT (org_id, order_ref) DO NOTHING RETURNING order_id, order_ref`,
    [orgId, first.map((sale) => sale.ref), first.map((sale) => sale.customerId), first.map((sale) => sale.date)],
  );
  const idOf = new Map(added.map((order) => [order.order_ref, order.order_id]));
  const saved = first.filter((sale) => idOf.has(sale.ref));
  // The price is the file's, because these are past sales. Today's catalog price would change old revenue.
  if (saved.length > 0) {
    await query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, * FROM unnest($2::int[], $3::int[], $4::int[], $5::numeric[])`,
      [orgId, saved.map((sale) => idOf.get(sale.ref)), saved.map((sale) => sale.productId), saved.map((sale) => sale.quantity), saved.map((sale) => sale.price)],
    );
    for (const sale of saved) results.set(sale.row, { orderId: idOf.get(sale.ref)! });
  }

  const rest = known.filter((sale) => !results.has(sale.row));
  if (rest.length === 0) return;
  const there = await query<{ order_id: number; order_ref: string; customer_id: number; order_date: string; lines: string[] }>(
    `SELECT o.order_id, o.order_ref, o.customer_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
       array_agg(concat_ws('/', i.product_id, i.quantity, i.unit_price::float8)) AS lines
     FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1 AND o.order_ref = ANY($2) GROUP BY o.org_id, o.order_id`,
    [orgId, rest.map((sale) => sale.ref)],
  );
  for (const sale of rest) {
    const order = there.find(({ order_ref }) => order_ref === sale.ref);
    const line = [sale.productId, sale.quantity, Number(sale.price)].join("/");
    // The same sale sent again is done. Another sale under the same number must not vanish quietly.
    const same = order && order.customer_id === sale.customerId && order.order_date === sale.date && order.lines.length === 1 && order.lines[0] === line;
    results.set(sale.row, same ? { orderId: order.order_id } : { reason: `order_ref ${quote(sale.ref)} already belongs to another order with different details. Each row needs its own order_ref.` });
  }
}

/** What the file said, cut short, because reasons travel through the model's context. importStatus groups reasons by what is outside the quotes. */
const quote = (text: string) => `"${text.length > 60 ? `${text.slice(0, 60)}…` : text}"`;
