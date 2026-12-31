/** The queue consumer: what it saves, what it refuses, and what happens when a message comes twice. */
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { consumeImports, importRows, readSale } from "../src/import-consumer";
import { COLUMNS, type ImportMessage } from "../src/imports";
import * as app from "./client";
import { copyDemoInto, makeEnterprise, ownerSql, ownerSqlIn, type Place } from "./database";

const QUEUE = "learn-mcp-step-12-order-imports";
const FILE = [COLUMNS.join(",")];
const good = (ref: string, price = "1200") => [ref, "2025-12-05", "Karachi Foods", "Basmati Rice 5kg", "2", price];

let imran: app.SignedIn; // Starts the imports.
let jamila: app.SignedIn; // Another company.
beforeAll(async () => {
  [imran, jamila] = await Promise.all([app.connect("Imran"), app.connect("Jamila")]);
  await Promise.all([copyDemoInto(imran.orgId), copyDemoInto(jamila.orgId)]);
});
beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

/** Notes an import, as the tool does, and returns the message that would be on the queue. */
async function newImport(person: app.SignedIn, cells: string[][], place: Place = "shared"): Promise<ImportMessage> {
  const importId = crypto.randomUUID();
  await ownerSqlIn(place, ["INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, $4)", [person.orgId, importId, person.userId, cells.length]]);
  return { tenant: { orgId: person.orgId, userId: person.userId, requestId: "test" }, importId, rows: cells.map((row, at) => ({ row: at + 2, cells: row })) };
}

/** Hands messages to the consumer, as Cloudflare does. Says which were done with, and which come back. */
async function deliver(messages: unknown[], queue = QUEUE) {
  const batch = createMessageBatch(queue, messages.map((body, at) => ({ id: String(at), timestamp: new Date(), attempts: 1, body })));
  await consumeImports(batch);
  const { explicitAcks, retryMessages } = await getQueueResult(batch, createExecutionContext());
  return { done: explicitAcks, again: retryMessages.map(({ msgId }) => msgId) };
}

const rowsOf = ({ importId }: ImportMessage, place: Place = "shared") =>
  ownerSqlIn(place, ["SELECT row_number, order_id, reason FROM import_rows WHERE import_id = $1 ORDER BY row_number", [importId]]);
const statusOf = async ({ importId }: ImportMessage) => (await ownerSql(["SELECT status, reason FROM imports WHERE import_id = $1", [importId]]))[0];
const ordersOf = (orgId: string, prefix: string, place: Place = "shared") =>
  ownerSqlIn(place, [
    `SELECT o.order_ref, to_char(o.order_date, 'YYYY-MM-DD') AS date, i.quantity, i.unit_price::float8 AS price
     FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id WHERE o.org_id = $1 AND o.order_ref LIKE $2 || '%' ORDER BY 1`,
    [orgId, prefix],
  ]);

describe("a row on its own", () => {
  const check = (change: Record<number, string>) => readSale({ row: 2, cells: good("A-1").map((cell, at) => change[at] ?? cell) }, "2026-01-10");
  it("is read when it is right", () => {
    expect(check({})).toEqual({ row: 2, ref: "A-1", date: "2025-12-05", customer: "Karachi Foods", product: "Basmati Rice 5kg", quantity: 2, price: "1200" });
  });
  it.each([
    [{ 0: "" }, "Empty: order_ref"],
    [{ 1: "05/12/2025" }, "real date"],
    [{ 1: "2025-02-30" }, "real date"],
    [{ 1: "0000-01-01" }, "real date"],
    [{ 1: "2026-01-11" }, "in the future"],
    [{ 2: "a\u0000b" }, "invisible character"],
    [{ 4: "0" }, "whole number"],
    [{ 4: "2.5" }, "whole number"],
    [{ 4: "10001" }, "whole number"],
    [{ 5: "-5" }, "plain number"],
    [{ 5: "1.234" }, "plain number"],
    [{ 5: "x".repeat(150) }, "…"],
    [{ 3: "x".repeat(201) }, "longer than 200"],
  ])("gets a reason when it is wrong: %j", (change, reason) => {
    expect(check(change as Record<number, string>)).toContain(reason);
  });
  it("gets a reason when it has too few cells", () => {
    expect(readSale({ row: 2, cells: ["A-1"] }, "2026-01-10")).toContain("1 cells");
  });
});

describe("the consumer", () => {
  it("saves the good rows at the file's price, and gives each bad row a reason", async () => {
    const work = await newImport(imran, [good("GOOD-1", "999.50"), good("GOOD-2").with(2, "Nobody"), good("GOOD-3").with(3, "Nothing"), good("GOOD-4").with(4, "none"), good("GOOD-5")]);
    expect(await deliver([work])).toEqual({ done: ["0"], again: [] });
    expect(await rowsOf(work)).toEqual([
      { row_number: 2, order_id: expect.any(Number), reason: null },
      { row_number: 3, order_id: null, reason: 'Customer "Nobody" not found.' },
      { row_number: 4, order_id: null, reason: 'Product "Nothing" not found.' },
      { row_number: 5, order_id: null, reason: expect.stringContaining("quantity must be") },
      { row_number: 6, order_id: expect.any(Number), reason: null },
    ]);
    expect(await ordersOf(imran.orgId, "GOOD-")).toEqual([
      { order_ref: "GOOD-1", date: "2025-12-05", quantity: 2, price: 999.5 },
      { order_ref: "GOOD-5", date: "2025-12-05", quantity: 2, price: 1200 },
    ]);
  });

  it("makes no second order when a message comes twice, one after the other or at the same moment", async () => {
    const work = await newImport(imran, Array.from({ length: 12 }, (_, at) => good(`TWICE-${at + 10}`)));
    await Promise.all([deliver([work]), deliver([work])]);
    const after = await rowsOf(work);
    expect(after.filter((row) => row.order_id !== null)).toHaveLength(12);
    expect(await deliver([work])).toEqual({ done: ["0"], again: [] });
    expect(await rowsOf(work)).toEqual(after);
    expect(await ordersOf(imran.orgId, "TWICE-")).toHaveLength(12);
  });

  it("makes no second order when the whole file is sent again, and says so when an order_ref is reused for another sale", async () => {
    const first = await newImport(imran, [good("AGAIN-1"), good("AGAIN-2")]);
    await deliver([first]);
    const second = await newImport(imran, [good("AGAIN-1"), good("AGAIN-2", "1300"), good("AGAIN-3"), good("AGAIN-3", "5")]);
    await deliver([second]);
    const reused = { order_id: null, reason: expect.stringContaining("already belongs to another order") };
    expect(await rowsOf(second)).toEqual([
      { row_number: 2, order_id: (await rowsOf(first))[0]!.order_id, reason: null },
      { row_number: 3, ...reused },
      { row_number: 4, order_id: expect.any(Number), reason: null },
      { row_number: 5, ...reused },
    ]);
    expect((await ordersOf(imran.orgId, "AGAIN-")).map((order) => order.price)).toEqual([1200, 1200, 1200]);
  });

  it("works from the real queue: the tool sends, and Cloudflare calls the consumer", async () => {
    const { data } = await app.callTool(imran.access_token, "bulk_import_orders", { csv: [...FILE, good("QUEUE-1").join(",")].join("\n") });
    const work = { importId: (data as { import_id: string }).import_id } as ImportMessage;
    expect((await app.callTool(imran.access_token, "get_import_status")).data).toMatchObject({ import_id: work.importId, total_rows: 1 });
    await vi.waitFor(async () => expect(await rowsOf(work)).toMatchObject([{ order_id: expect.any(Number) }]), { timeout: 40_000, interval: 2000 });
  });
});

describe("get_import_status", () => {
  const status = (person: app.Tokens, import_id?: string) => app.callTool(person.access_token, "get_import_status", import_id ? { import_id } : {});

  it("groups many failures by problem, with a few example rows, and stays small", async () => {
    const wrong = [
      ...Array.from({ length: 280 }, (_, at) => good(`BIG-${at}`).with(2, "Karachi Fods")),
      ...Array.from({ length: 20 }, (_, at) => good(`BIG-D${at}`).with(1, `${at + 10}/12/2025`)),
    ];
    const work = await newImport(imran, [good("BIG-OK"), ...wrong, good("BIG-LATE")]);
    // All in one group: the consumer's 30 groups of ten would take a minute from this far away.
    await forTenant({ orgId: imran.orgId, binding: null }, (query) => importRows(query, imran.orgId, imran.userId, work.importId, work.rows.slice(0, -1)), { write: true });
    const { isError, text, data } = await status(imran, work.importId);
    expect(isError, text).toBe(false);
    const customer = 'Customer "Karachi Fods" not found.';
    const date = (day: number) => `order_date must be a real date like 2026-11-30, not "${day}/12/2025".`;
    expect(data).toEqual({
      import_id: work.importId, status: "running", stopped_because: null, total_rows: 302, rows_done: 1, rows_failed: 300, rows_left: 1, other_failed_rows: 0,
      failures: [
        { problem: "Customer … not found.", rows: 280, examples: [3, 4, 5].map((row) => ({ row, reason: customer })) },
        { problem: "order_date must be a real date like 2026-11-30, not ….", rows: 20, examples: [283, 284, 285].map((row, at) => ({ row, reason: date(at + 10) })) },
      ],
    });
    expect(text).toContain("280 rows");
    expect(text.length + JSON.stringify(data).length).toBeLessThan(2500);

    await deliver([{ ...work, rows: work.rows.slice(-3) }]); // The last row is new. The others are skipped.
    expect((await status(imran, work.importId)).data).toMatchObject({ status: "finished", rows_done: 2, rows_failed: 300, rows_left: 0 });
  });

  it("shows a person only their own imports, also inside one company", async () => {
    const work = await newImport(imran, [good("MINE-1")]);
    await app.addMember(imran.orgId, jamila.userId, "admin");
    const colleague = await app.connectTo(jamila, imran.orgId);
    const refusals = await Promise.all([status(jamila, work.importId), status(colleague, work.importId), status(colleague, crypto.randomUUID())]);
    await app.removeMember(imran.orgId, jamila.userId);
    for (const refusal of refusals) expect(refusal).toEqual({ isError: true, text: expect.stringContaining("no import with this ID"), data: undefined });
    expect((await status(jamila)).text).toContain("not started an import yet");
  });

  it("says why an import was refused, and how many rows were not tried", async () => {
    const work = await newImport(imran, [good("STOP-1"), good("STOP-2")]);
    await app.setRole(imran.orgId, imran.userId, "member");
    await deliver([work]);
    const { text, data } = await status(imran, work.importId);
    await app.setRole(imran.orgId, imran.userId, "admin");
    expect(data).toMatchObject({ status: "refused", stopped_because: expect.stringContaining("no longer an admin"), rows_done: 0, rows_left: 2, failures: [] });
    expect(text).toContain("2 were not tried");
  });
});

describe("a person who loses the right while the import runs", () => {
  it.each([
    ["removed", "no longer a member", (orgId: string, userId: string) => app.removeMember(orgId, userId)],
    ["made a member", "no longer an admin", (orgId: string, userId: string) => app.setRole(orgId, userId, "member")],
  ])("%s: the rows saved before stay, and the rest are refused", async (name, reason, lose) => {
    const ref = name.toUpperCase().slice(0, 4);
    const work = await newImport(imran, Array.from({ length: 25 }, (_, at) => good(`${ref}-${at + 10}`)));
    // It happens after the first ten rows: just before the consumer's second look at the role.
    const prepare = env.AUTH_DB.prepare.bind(env.AUTH_DB);
    let looks = 0;
    vi.spyOn(env.AUTH_DB, "prepare").mockImplementation((sql) => {
      const statement = prepare(sql);
      if (!sql.startsWith("SELECT role") || ++looks !== 2) return statement;
      return { bind: (...values: unknown[]) => ({ first: async (column: string) => (await lose(imran.orgId, imran.userId), statement.bind(...values).first(column)) }) } as unknown as D1PreparedStatement;
    });
    try {
      expect(await deliver([work])).toEqual({ done: ["0"], again: [] }); // Trying again would not help.
      expect(await statusOf(work)).toEqual({ status: "refused", reason: expect.stringContaining(reason) });
      expect(await rowsOf(work)).toHaveLength(10);
      expect(await ordersOf(imran.orgId, `${ref}-`)).toHaveLength(10);
    } finally {
      vi.restoreAllMocks();
      await app.removeMember(imran.orgId, imran.userId);
      await app.addMember(imran.orgId, imran.userId, "admin");
    }
    // Refused is final: an old message must not go on when the person gets the right back.
    await deliver([work]);
    expect(await rowsOf(work)).toHaveLength(10);
  });
});

describe("between companies", () => {
  it("does nothing when the envelope and the import don't belong together", async () => {
    const work = await newImport(imran, [good("CROSS-1")]);
    const hers = { ...work, tenant: { ...work.tenant, orgId: jamila.orgId, userId: jamila.userId } };
    await app.addMember(imran.orgId, jamila.userId, "admin");
    const notStarter = { ...work, tenant: { ...work.tenant, userId: jamila.userId } };
    expect(await deliver([hers, notStarter])).toEqual({ done: ["0", "1"], again: [] });
    expect(await deliver([hers, notStarter], `${QUEUE}-dlq`)).toEqual({ done: ["0", "1"], again: [] });
    await app.setRole(imran.orgId, jamila.userId, "member"); // Her own lost right must not close his import.
    await deliver([notStarter]);
    await app.removeMember(imran.orgId, jamila.userId);
    expect(await rowsOf(work)).toEqual([]);
    expect(await statusOf(work)).toEqual({ status: "running", reason: null });
    for (const { orgId } of [imran, jamila]) expect(await ordersOf(orgId, "CROSS-")).toEqual([]);
  });

  it("saves an enterprise company's rows in its own database", async () => {
    const sameName = await app.connect("Kamran");
    await makeEnterprise(sameName.orgId);
    await copyDemoInto(sameName.orgId, "enterprise");
    const work = await newImport(sameName, [good("OWN-1")], "enterprise");
    await deliver([work]);
    expect(await ordersOf(sameName.orgId, "OWN-", "enterprise")).toHaveLength(1);
    expect(await ordersOf(sameName.orgId, "OWN-")).toEqual([]);
  });
});

describe("when it goes wrong", () => {
  it("sends back only the message whose database fails, and drops one that is not an import", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const lost = await app.connect("Laiba");
    await makeEnterprise(lost.orgId, "HYPERDRIVE_GONE");
    const failing = { tenant: { orgId: lost.orgId, userId: lost.userId, requestId: "test" }, importId: crypto.randomUUID(), rows: [{ row: 2, cells: good("LOST-1") }] };
    const work = await newImport(imran, [good("FINE-1")]);
    expect(await deliver([failing, { hello: "Karachi Foods" }, work])).toEqual({ done: ["1", "2"], again: ["0"] });
    expect(await ordersOf(imran.orgId, "FINE-")).toHaveLength(1);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Karachi Foods"); // No row data in the logs.
  });

  it("gives the rows of a dead message a reason, and leaves the saved ones alone", async () => {
    const work = await newImport(imran, [good("DEAD-1"), good("DEAD-2")]);
    await deliver([{ ...work, rows: work.rows.slice(0, 1) }]);
    for (const _ of [1, 2]) expect(await deliver([work], `${QUEUE}-dlq`)).toEqual({ done: ["0"], again: [] });
    expect(await rowsOf(work)).toEqual([
      { row_number: 2, order_id: expect.any(Number), reason: null },
      { row_number: 3, order_id: null, reason: expect.stringContaining("several tries") },
    ]);
    expect(await ordersOf(imran.orgId, "DEAD-")).toHaveLength(1);
  });
});
