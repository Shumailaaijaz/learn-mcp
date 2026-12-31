/**
 * The Workflow behind start_sales_report: one job in named steps. Cloudflare saves what each
 * step returns. After a crash or a new deploy the run starts again from the top, but a step
 * that has finished is not run again: its saved result comes back at once.
 *
 *   1. prepare             fixes which orders belong to the report
 *   2. read orders, page N one step for each page, so a failure repeats one page and not the year
 *   3. save the draft      adds the pages up and puts the report in Neon
 *   4. wait for approval   up to 3 days. The run sleeps and uses no computer time
 *   5. publish             after checking both people again
 *
 * A step can run twice, for example when its answer gets lost. Steps 1 and 2 only read orders,
 * inside limits that step 1 fixed. Steps 3 and 5 set a report to a fixed state, and only from
 * the state before. So a second time changes nothing.
 *
 * Code outside a step runs again after every pause. It may only work with what steps returned.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { z } from "zod";
import { findRole } from "./companies";
import { describeError, findHome, forTenant, type Home, type Query } from "./db";
import { APPROVAL, APPROVAL_DAYS, closeReport, mayApprove, noteStep, publishReport, readReport, saveDraft, type Report, type ReportParams, type Total } from "./reports";
import { getSettings } from "./settings";

/**
 * Orders in one step. The free plan gives a step 10 ms of computing, a run 1,024 steps and an
 * account 3,000 steps a day, so pages can be neither large nor tiny.
 */
export const ORDERS_ON_A_PAGE = 100;
const TOP = 10;

/** Five new tries, after 10, 20, 40, 80 and 160 seconds: long enough for a sleeping database to wake. */
const RETRY: WorkflowStepConfig = { retries: { limit: 5, delay: "10 seconds", backoff: "exponential" }, timeout: "2 minutes" };

const paramsShape = z.object({
  tenant: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string() }),
  reportId: z.uuid(),
  year: z.number().int(),
});
const approvalShape = z.object({ approverId: z.string().min(1) });

/** The run has to end, and the reason is already in Neon. */
type Stopped = { stopped: true };
type Plan = { stopped: false; lastOrder: number; pages: number; dataUntil: string };

/** Sums for one page or for the year. The key is the ID, because two customers can share a name. Money is in hundredths, so it adds up exactly. */
type Sums = Record<string, { name: string; hundredths: number; orders: number }>;
export interface PageSums {
  /** The last order on the page. The next page starts after it. */
  last: number;
  orders: number;
  months: Sums;
  products: Sums;
  customers: Sums;
}

export class SalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  override async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<string> {
    const { tenant, reportId, year } = paramsShape.parse(event.payload);
    const { orgId, userId, requestId } = tenant;
    const log = (message: string, more: object = {}) => console.log(message, JSON.stringify({ orgId, requestId, reportId, ...more }));

    /**
     * Runs one step in one transaction for this company, only while the person who started the
     * report still belongs to it. Which database it is gets looked up again too.
     */
    const asStarter = <T>(work: (query: Query, home: Home) => Promise<T>) => async (): Promise<T | Stopped> => {
      const home = await findHome(orgId);
      const role = await findRole(orgId, userId);
      return forTenant(
        { orgId, ...home },
        async (query) => {
          if (role) return work(query, home);
          await closeReport(query, orgId, reportId, "refused", "The person who started this report is no longer a member of the company.");
          return { stopped: true };
        },
        { write: true },
      );
    };
    const isStopped = (result: unknown): result is Stopped => (result as Partial<Stopped> | null)?.stopped === true;

    try {
      const plan = await step.do("prepare", RETRY, asStarter((query) => planReport(query, orgId, reportId, year)));
      if (isStopped(plan)) return "refused";

      const pages: PageSums[] = [];
      for (let page = 1; page <= plan.pages; page++) {
        // The name has the page number, so it is the same each time the run starts again.
        const sums = await step.do(
          `read orders, page ${page}`,
          RETRY,
          asStarter(async (query) => {
            const result = await readPage(query, orgId, year, pages.at(-1)?.last ?? 0, plan.lastOrder);
            await noteStep(query, orgId, reportId, page < plan.pages ? readingPage(page + 1, plan.pages) : "adding up the pages");
            return result;
          }),
        );
        if (isStopped(sums)) return "refused";
        pages.push(sums);
      }

      const draft = await step.do(
        "save the draft",
        RETRY,
        asStarter(async (query, home) => {
          const { currency } = await getSettings({ orgId, ...home });
          await saveDraft(query, orgId, reportId, addUp(pages, currency, plan.dataUntil));
          return { stopped: false as const };
        }),
      );
      if (isStopped(draft)) return "refused";
      log("Report waits for approval:");

      const approval = await step
        .waitForEvent("wait for approval", { type: APPROVAL, timeout: `${APPROVAL_DAYS} days` })
        .then(({ payload }) => approvalShape.parse(payload))
        // When the time is up, waitForEvent throws. That is an ordinary end here, not a failure.
        .catch((error: unknown) => (isTimeout(error) ? null : Promise.reject(error)));

      const outcome = await step.do(approval ? "publish" : "close as expired", RETRY, async () => {
        const home = await findHome(orgId);
        // Read last, right before the write: either of them may have lost the right during the wait.
        const [starter, approver] = await Promise.all([findRole(orgId, userId), approval ? findRole(orgId, approval.approverId) : null]);
        return forTenant(
          { orgId, ...home },
          async (query) => {
            const close = (status: "refused" | "expired", reason: string) => closeReport(query, orgId, reportId, status, reason);
            if (!approval) await close("expired", `No admin approved the report within ${APPROVAL_DAYS} days, so it was not published.`);
            else if (!mayApprove(approver)) await close("refused", "The person who approved this report was no longer an admin of the company when it was about to be published.");
            else if (!starter) await close("refused", "The person who started this report is no longer a member of the company.");
            else await publishReport(query, orgId, reportId, approval.approverId);
            // What is really there: after a second try it may have been published by the first.
            return (await readReport(query, orgId, reportId))?.status ?? "failed";
          },
          { write: true },
        );
      });
      log("Report ended:", { outcome });
      return outcome;
    } catch (error) {
      console.error("Report failed:", JSON.stringify({ orgId, requestId, reportId, error: describeError(error) }));
      await step.do("note the failure", RETRY, async () => {
        const home = await findHome(orgId);
        await forTenant({ orgId, ...home }, (query) => closeReport(query, orgId, reportId, "failed", "A step kept failing after several tries. Start the report again later."), { write: true });
      });
      throw error; // So the run also shows as errored in Cloudflare.
    }
  }
}

const isTimeout = (error: unknown) => error instanceof Error && /timed? ?out/i.test(`${error.name} ${error.message}`);
const readingPage = (page: number, pages: number) => `reading orders, page ${page} of ${pages}`;

/** Fixes the last order that counts, so an order saved while the run is busy can't be in one total and not in another. */
export async function planReport(query: Query, orgId: string, reportId: string, year: number): Promise<Plan> {
  const [found] = await query<{ last: number; orders: number; data_until: string }>(
    `SELECT coalesce(max(order_id), 0) AS last, count(*)::int AS orders, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS data_until
     FROM orders WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1)`,
    [orgId, year],
  );
  const pages = Math.ceil(found!.orders / ORDERS_ON_A_PAGE);
  await noteStep(query, orgId, reportId, readingPage(1, pages));
  return { stopped: false, lastOrder: found!.last, pages, dataUntil: found!.data_until };
}

/** Reads the next orders of the year, and adds them up by month, product and customer. */
export async function readPage(query: Query, orgId: string, year: number, after: number, last: number, size = ORDERS_ON_A_PAGE): Promise<PageSums> {
  const lines = await query<{ order_id: number; month: string; customer_id: number; customer: string; product_id: number; product: string; hundredths: number }>(
    `WITH page AS (
       SELECT order_id, customer_id, order_date FROM orders
       WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1) AND order_id > $3 AND order_id <= $4
       ORDER BY order_id LIMIT $5)
     SELECT page.order_id, to_char(page.order_date, 'YYYY-MM') AS month, c.customer_id, c.name AS customer, p.product_id, p.name AS product,
       round(i.quantity * i.unit_price * 100)::float8 AS hundredths
     FROM page
     JOIN customers c ON c.org_id = $1 AND c.customer_id = page.customer_id
     JOIN order_items i ON i.org_id = $1 AND i.order_id = page.order_id
     JOIN products p ON p.org_id = $1 AND p.product_id = i.product_id
     ORDER BY page.order_id, p.product_id`,
    [orgId, year, after, last, size],
  );
  const sums: PageSums = { last: lines.at(-1)?.order_id ?? after, orders: 0, months: {}, products: {}, customers: {} };
  let order = 0;
  for (const line of lines) {
    const isNew = line.order_id !== order; // The lines of one order follow each other, and each has another product.
    order = line.order_id;
    if (isNew) sums.orders++;
    add(sums.months, line.month, line.month, line.hundredths, isNew ? 1 : 0);
    add(sums.customers, String(line.customer_id), line.customer, line.hundredths, isNew ? 1 : 0);
    add(sums.products, String(line.product_id), line.product, line.hundredths, 1);
  }
  return sums;
}

function add(sums: Sums, key: string, name: string, hundredths: number, orders: number): void {
  const sum = (sums[key] ??= { name, hundredths: 0, orders: 0 });
  sum.hundredths += hundredths;
  sum.orders += orders;
}

export function addUp(pages: PageSums[], currency: string, dataUntil: string): Report {
  const together = (part: "months" | "products" | "customers"): Total[] => {
    const all: Sums = {};
    for (const page of pages) for (const [key, sum] of Object.entries(page[part])) add(all, key, sum.name, sum.hundredths, sum.orders);
    return Object.values(all).map(({ name, hundredths, orders }) => ({ name, revenue: hundredths / 100, orders }));
  };
  const best = (totals: Total[]) => [...totals].sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name)).slice(0, TOP);
  const [products, customers] = [together("products"), together("customers")];
  const hundredths = pages.flatMap((page) => Object.values(page.months)).reduce((sum, month) => sum + month.hundredths, 0);
  return {
    currency,
    total_revenue: hundredths / 100,
    total_orders: pages.reduce((sum, page) => sum + page.orders, 0),
    months: together("months").sort((a, b) => a.name.localeCompare(b.name)),
    top_products: best(products),
    top_customers: best(customers),
    products_sold: products.length,
    customers_served: customers.length,
    data_until: dataUntil,
  };
}
