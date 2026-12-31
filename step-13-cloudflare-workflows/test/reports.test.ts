/**
 * The yearly report: a real Workflow in the local Workers runtime, on real Postgres. Only
 * waiting is made shorter, and failures are planted at a named step.
 */
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addUp, readPage, type PageSums } from "../src/report-workflow";
import type { Report } from "../src/reports";
import * as app from "./client";
import { copyDemoInto, inCompany, makeEnterprise, ownerSql, ownerSqlIn, type Place } from "./database";

const YEAR = 2026;
let nadia: app.SignedIn; // Admin of the company, on the shared tier.
let bilal: app.SignedIn; // Has his own company, and joins hers in some tests.
let bilalInside: app.Tokens; // His connection to her company.
beforeAll(async () => {
  [nadia, bilal] = await Promise.all([app.connect("Nadia"), app.connect("Bilal")]);
  await copyDemoInto(nadia.orgId);
  await app.addMember(nadia.orgId, bilal.userId, "member");
  bilalInside = await app.connectTo(bilal, nadia.orgId);
});
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  // Each test begins with no report, and with Nadia as admin and Bilal as member.
  await ownerSql(["DELETE FROM reports WHERE org_id = $1", [nadia.orgId]]);
  for (const [person, role] of [[nadia, "admin"], [bilal, "member"]] as const) {
    await app.removeMember(nadia.orgId, person.userId);
    await app.addMember(nadia.orgId, person.userId, role);
  }
});
afterEach(() => vi.restoreAllMocks());

interface Status {
  run_id: string;
  status: string;
  current_step: string;
  stopped_because: string | null;
  report: Report | null;
}
const start = (person: app.Tokens, year = YEAR) => app.callTool(person.access_token, "start_sales_report", { year });
const status = async (person: app.Tokens, run_id?: string) => (await app.callTool(person.access_token, "get_report_status", run_id ? { run_id } : {})).data as Status;
const approve = (person: app.Tokens, run_id: string) => app.callTool(person.access_token, "approve_report", { run_id });

type Modify = Parameters<Awaited<ReturnType<typeof introspectWorkflow>>["modifyAll"]>[0];
/** Starts a report with something planted in its run, and hands over the run. */
async function withRun(person: app.Tokens, plant: Modify, work: (id: string, run: Awaited<ReturnType<Awaited<ReturnType<typeof introspectWorkflow>>["get"]>>[number]) => Promise<void>) {
  await using runs = await introspectWorkflow(env.REPORTS);
  await runs.modifyAll(plant);
  const { data, text, isError } = await start(person);
  expect(isError, text).toBe(false);
  const [run] = await runs.get();
  await work((data as { run_id: string }).run_id, run!);
}
const nothing: Modify = async () => {};
/** The first try of this step fails, as when Neon is away, and the next comes ten seconds later. */
const failsOnce = (name: string): Modify => (m) => m.mockStepError({ name }, new Error("the database is away"), 1);

const rowOf = async (id: string, place: Place = "shared") => (await ownerSqlIn(place, ["SELECT status, reason, approved_by, user_id FROM reports WHERE report_id = $1", [id]]))[0];
const waiting = (id: string) => vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ status: "waiting" }), { timeout: 50_000, interval: 1000 });

/** The same totals, worked out by Postgres in one go. */
async function yearTotals(orgId: string, place: Place = "shared") {
  const [totals] = await ownerSqlIn(place, [
    `SELECT sum(i.quantity * i.unit_price)::float8 AS total_revenue, count(DISTINCT o.order_id)::int AS total_orders,
       count(DISTINCT i.product_id)::int AS products_sold, count(DISTINCT o.customer_id)::int AS customers_served
     FROM orders o JOIN order_items i USING (org_id, order_id) WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`,
    [orgId, YEAR],
  ]);
  return totals!;
}

describe("a report from start to end", () => {
  it("is made, waits for an admin, and is then open to everyone, with the right figures", async () => {
    await withRun(bilalInside, nothing, async (id, run) => {
      await waiting(id);
      const draft = await status(nadia, id); // An admin who didn't start it sees the draft.
      expect(draft).toMatchObject({ status: "waiting", stopped_because: null, report: await yearTotals(nadia.orgId) });
      const { months, top_customers, total_revenue } = draft.report!;
      expect(months.map((month) => month.name)).toEqual(months.map((month) => month.name).sort());
      expect(months.reduce((sum, month) => sum + month.revenue, 0)).toBeCloseTo(total_revenue, 2);
      const [best] = await ownerSql([
        `SELECT c.name, sum(i.quantity * i.unit_price)::float8 AS revenue, count(DISTINCT o.order_id)::int AS orders FROM orders o JOIN order_items i USING (org_id, order_id) JOIN customers c USING (org_id, customer_id)
         WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2 GROUP BY c.customer_id, c.name ORDER BY revenue DESC, c.name LIMIT 1`,
        [nadia.orgId, YEAR],
      ]);
      expect(top_customers[0]).toEqual(best);

      expect(await approve(nadia, id)).toMatchObject({ isError: false, data: { result: "approval_sent" } });
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toBe("published");
      expect(await rowOf(id)).toMatchObject({ status: "published", approved_by: nadia.userId });
      expect(await status(bilalInside)).toMatchObject({ run_id: id, status: "published", report: { total_revenue } });
      expect((await approve(nadia, id)).data).toMatchObject({ result: "already_published" });

    });
  });

  it("returns the report that is on its way, and makes a new one with the later orders after it was published", async () => {
    const orders = (await yearTotals(nadia.orgId)).total_orders as number;
    let first = "";
    await withRun(nadia, nothing, async (id, run) => {
      first = id;
      await waiting(id);
      expect((await start(nadia)).data).toMatchObject({ run_id: id, status: "waiting", already_there: true });
      await approve(nadia, id);
      await run.waitForStatus("complete");
    });
    await ownerSql(
      ["INSERT INTO orders (org_id, order_id, customer_id, order_date) SELECT org_id, 900001, customer_id, '2026-02-02' FROM customers WHERE org_id = $1 LIMIT 1", [nadia.orgId]],
      ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT org_id, 900001, product_id, 1, 5 FROM products WHERE org_id = $1 LIMIT 1", [nadia.orgId]],
    );
    await withRun(nadia, nothing, async (next) => {
      expect(next).not.toBe(first);
      await waiting(next);
      expect((await status(nadia, next)).report!.total_orders).toBe(orders + 1);
      expect(await status(nadia, first)).toMatchObject({ status: "published", report: { total_orders: orders } }); // It stays as it was.
    });
  });

  it("shows a draft only to the person who started it and to admins, and an admin may approve their own", async () => {
    await withRun(nadia, nothing, async (id, run) => {
      await waiting(id);
      const colleague = await app.callTool(bilalInside.access_token, "get_report_status", { run_id: id });
      expect(colleague.data).toMatchObject({ status: "waiting", report: null });
      expect(colleague.text).not.toMatch(/Total|PKR/);
      expect((await status(nadia, id)).report).not.toBeNull();
      expect((await approve(bilalInside, id)).text).toContain("403 Forbidden");
      expect(await rowOf(id)).toMatchObject({ status: "waiting" });
      await approve(nadia, id);
      await run.waitForStatus("complete");
      expect(await rowOf(id)).toMatchObject({ status: "published", approved_by: nadia.userId, user_id: nadia.userId });
    });
  });

  it("makes one run when two people ask for the same year at the same moment", async () => {
    await using runs = await introspectWorkflow(env.REPORTS);
    const answers = await Promise.all([start(nadia), start(bilalInside)]);
    const ids = answers.map(({ data }) => (data as { run_id: string }).run_id);
    expect(ids[0]).toBe(ids[1]);
    expect(await runs.get()).toHaveLength(1);
    await waiting(ids[0]!);
  });

  it("refuses a year in the future or without orders", async () => {
    expect((await start(nadia, 2099)).text).toContain("in the future");
    expect((await start(nadia, 2001)).text).toContain("no orders in 2001");
    expect(await ownerSql(["SELECT 1 FROM reports WHERE org_id = $1", [nadia.orgId]])).toEqual([]);
  });

  it("runs in the company's own database when it has one", async () => {
    const chain = await app.connect("Rukhsana");
    await makeEnterprise(chain.orgId);
    await copyDemoInto(chain.orgId, "enterprise");
    await withRun(chain, nothing, async (id, run) => {
      await vi.waitFor(async () => expect(await rowOf(id, "enterprise")).toMatchObject({ status: "waiting" }), { timeout: 50_000, interval: 1000 });
      await approve(chain, id);
      await run.waitForStatus("complete");
      expect((await status(chain, id)).report).toMatchObject(await yearTotals(chain.orgId, "enterprise"));
      expect(await rowOf(id)).toBeUndefined();
    });
  });
});

describe("a step that fails", () => {
  it("is tried again, and the steps before it are not repeated", async () => {
    await withRun(nadia, async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read orders, page 1" }, new Error("the database is away"), 2);
    }, async (id, run) => {
      const plan = await run.waitForStepResult({ name: "prepare" });
      await waiting(id);
      expect(await run.waitForStepResult({ name: "prepare" })).toEqual(plan); // With the same data_until.
      expect((await status(nadia, id)).report).toMatchObject(await yearTotals(nadia.orgId));
    });
  });

  it("ends the report as failed when it never works, and leaves the year free for a new one", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await withRun(nadia, async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "save the draft" }, new Error("the database is away"));
    }, async (id, run) => {
      await run.waitForStatus("errored");
      expect(await status(nadia, id)).toMatchObject({ status: "failed", stopped_because: expect.stringContaining("kept failing"), report: null });
      expect((await approve(nadia, id)).text).toContain("can't be approved");
    });
    await withRun(nadia, nothing, async (id) => waiting(id));
  });

  it("closes a report whose run was lost, and starts a new one", async () => {
    const lost = crypto.randomUUID();
    await ownerSql(["INSERT INTO reports (org_id, report_id, user_id, year, step, started_at) VALUES ($1, $2, $3, $4, 'waiting to start', now() - interval '5 minutes')", [nadia.orgId, lost, nadia.userId, YEAR]]);
    await withRun(nadia, nothing, async (id) => {
      expect(id).not.toBe(lost);
      expect(await rowOf(lost)).toMatchObject({ status: "failed", reason: expect.stringContaining("stopped before") });
      await waiting(id);
    });
  });
});

describe("the wait", () => {
  it("ends after three days without an approval, and publishes nothing", async () => {
    await withRun(nadia, (m) => m.forceEventTimeout({ name: "wait for approval" }), async (id, run) => {
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toBe("expired");
      expect(await status(nadia, id)).toMatchObject({ status: "expired", stopped_because: expect.stringContaining("within 3 days") });
      expect((await approve(nadia, id)).text).toContain("can't be approved");
    });
  });
});

describe("a person who loses the right while the run is going", () => {
  /** The first try to publish fails, so there are ten seconds between the approval and the publishing. */
  async function publishAfter(change: () => Promise<unknown>, reason: string) {
    await app.setRole(nadia.orgId, bilal.userId, "admin");
    await withRun(nadia, failsOnce("publish"), async (id, run) => {
      await waiting(id);
      expect((await approve(bilalInside, id)).isError).toBe(false); // He is an admin now.
      await change();
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toBe("refused");
      expect(await rowOf(id)).toEqual({ status: "refused", reason: expect.stringContaining(reason), approved_by: null, user_id: nadia.userId });
    });
  }

  it("does not publish when the approver was demoted between the approval and the publishing", () =>
    publishAfter(() => app.setRole(nadia.orgId, bilal.userId, "member"), "no longer an admin"));

  it("does not publish when the approver was removed", () => publishAfter(() => app.removeMember(nadia.orgId, bilal.userId), "no longer an admin"));

  it("does not publish when the person who started it was removed", () => publishAfter(() => app.removeMember(nadia.orgId, nadia.userId), "no longer a member"));

  it("stops before it reads another page when the person who started it was removed", async () => {
    await withRun(bilalInside, failsOnce("read orders, page 1"), async (id, run) => {
      await app.removeMember(nadia.orgId, bilal.userId);
      await run.waitForStatus("complete");
      expect(await run.getOutput()).toBe("refused");
      expect(await rowOf(id)).toMatchObject({ status: "refused", reason: expect.stringContaining("started this report") });
    });
  });
});

describe("between companies", () => {
  it("answers about another company's run as if it did not exist, also to its admin", async () => {
    await withRun(nadia, nothing, async (id) => {
      await waiting(id);
      const guess = crypto.randomUUID();
      for (const tool of ["get_report_status", "approve_report"]) {
        const [hers, none] = await Promise.all([id, guess].map((run_id) => app.callTool(bilal.access_token, tool, { run_id, org_id: nadia.orgId })));
        expect(hers).toEqual({ isError: true, text: expect.stringContaining("no report with this ID"), data: undefined });
        expect(hers!.text).toBe(none!.text);
      }
      expect(await rowOf(id)).toMatchObject({ status: "waiting" });
    });
  });

  it("refuses a run whose envelope names a company that the person is not in", async () => {
    const id = crypto.randomUUID();
    await ownerSql(["INSERT INTO reports (org_id, report_id, user_id, year, step) VALUES ($1, $2, $3, $4, 'waiting to start')", [nadia.orgId, id, nadia.userId, YEAR]]);
    await app.removeMember(nadia.orgId, bilal.userId);
    await using runs = await introspectWorkflow(env.REPORTS);
    await env.REPORTS.create({ id, params: { tenant: { orgId: nadia.orgId, userId: bilal.userId, requestId: "test" }, reportId: id, year: YEAR } });
    const [run] = await runs.get();
    await run!.waitForStatus("complete");
    expect(await run!.getOutput()).toBe("refused");
  });
});

it("gets the same totals from small pages as from one large page", async () => {
  await inCompany("connector", nadia.orgId, async (query) => {
    const whole = await readPage(query, nadia.orgId, YEAR, 0, 1_000_000, 1000);
    const pages: PageSums[] = [];
    do pages.push(await readPage(query, nadia.orgId, YEAR, pages.at(-1)?.last ?? 0, 1_000_000, 40));
    while (pages.at(-1)!.orders === 40);
    expect(pages.length).toBeGreaterThan(2);
    expect(addUp(pages, "PKR", "")).toEqual(addUp([whole], "PKR", ""));
  });
});
