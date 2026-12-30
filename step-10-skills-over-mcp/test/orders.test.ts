/** list_orders, get_sales_summary and create_order, called through /mcp as Claude and ChatGPT do. */
import { beforeAll, describe, expect, it } from "vitest";
import type { OrderRow, SavedOrder } from "../src/orders";
import * as app from "./client";
import { copyDemoInto, ownerSql } from "./database";

let zara: app.SignedIn; // Reads only, so the totals stay as they are in the spreadsheet.
let bilal: app.SignedIn; // Adds orders.

beforeAll(async () => {
  [zara, bilal] = await Promise.all([app.connect("Rukhsana"), app.connect("Waqas")]);
  await Promise.all([copyDemoInto(zara.orgId), copyDemoInto(bilal.orgId)]);
});

// Worked out from the spreadsheet by the script that made it, not by this server's SQL.
const YEAR = 4_378_160;

interface Page {
  orders: OrderRow[];
  next_cursor: string | null;
  matching_orders: number;
  matching_revenue: number;
}
async function list(args: Record<string, unknown> = {}, who = zara): Promise<Page> {
  const { isError, text, data } = await app.callTool(who.access_token, "list_orders", args);
  expect(isError, text).toBe(false);
  return data as Page;
}

describe("list_orders", () => {
  it("pages through every order once, newest first", async () => {
    const seen: OrderRow[] = [];
    let cursor: string | null | undefined;
    let pages = 0;
    do {
      const page = await list({ limit: 40, ...(cursor ? { cursor } : {}) });
      expect([page.matching_orders, page.matching_revenue]).toEqual([150, YEAR]);
      seen.push(...page.orders);
      cursor = page.next_cursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(4);
    expect(new Set(seen.map((order) => order.order_id)).size).toBe(150);
    expect(seen.reduce((sum, order) => sum + order.total, 0)).toBe(YEAR);
    expect(seen.map((order) => order.order_date)).toEqual(seen.map((order) => order.order_date).sort().reverse());
  });

  it("filters by dates, customer and product, and returns whole orders", async () => {
    const first = await list({ from_date: "2025-12-01", to_date: "2025-12-01" });
    expect(first.orders).toEqual([
      { order_id: 1001, order_date: "2025-12-01", customer: "Karachi Foods", items: "3 x Dish Soap 1L, 19 x Garam Masala 200g", total: 7910 },
    ]);
    expect(first.next_cursor).toBeNull();
    const soap = await list({ customer: "KARACHI", product: "dish soap", from_date: "2025-12-01", to_date: "2025-12-01" });
    expect(soap.orders).toEqual(first.orders);
    expect((await list({ customer: "orders@karachifoods.example" })).matching_revenue).toBe(736_735);
    expect((await list({ customer: "%" })).matching_orders).toBe(0); // An ordinary character, not "anything".
  });

  it.each([
    [{ cursor: "not a cursor" }, "cursor"],
    [{ cursor: btoa("2026-13-45/1001") }, "cursor"],
    [{ limit: 51 }, "limit"],
    [{ from_date: "2026-05-01", to_date: "2026-04-01" }, "from_date"],
  ])("refuses %j and names the field to fix", async (args, field) => {
    const { isError, text } = await app.callTool(zara.access_token, "list_orders", args);
    expect(isError).toBe(true);
    expect(text).toContain(field);
  });
});

describe("get_sales_summary", () => {
  it.each(["month", "product", "customer"])("totals the year by %s", async (group_by) => {
    const { data } = await app.callTool(zara.access_token, "get_sales_summary", { group_by, limit: 50 });
    const { rows, ...rest } = data as { rows: { revenue: number }[] };
    expect(rows.reduce((sum, row) => sum + row.revenue, 0)).toBe(YEAR);
    expect(rest).toMatchObject({ group_by, more_rows: false, total_revenue: YEAR, total_orders: 150, data_from: "2025-12-01" });
  });

  it("keeps the latest months, in order, when the limit leaves months out", async () => {
    const { data } = await app.callTool(zara.access_token, "get_sales_summary", { group_by: "month", limit: 3 });
    expect((data as { rows: { month: string }[] }).rows.map((row) => row.month)).toEqual(["2026-09", "2026-10", "2026-11"]);
    expect(data).toMatchObject({ more_rows: true, total_orders: 150 });
  });

  it("still totals the whole period when the limit leaves rows out", async () => {
    const { data } = await app.callTool(zara.access_token, "get_sales_summary", { group_by: "product", limit: 1, from_date: "2026-11-01", to_date: "2026-11-30" });
    expect(data).toMatchObject({ more_rows: true, total_revenue: 352_210 });
  });
});

const create = (args: Record<string, unknown>) => app.callTool(bilal.access_token, "create_order", args);
const countOrders = async () => (await ownerSql(["SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [bilal.orgId]]))[0]!.n as number;

describe("create_order", () => {
  it("saves the order with today's catalog prices, and shows it in the list", async () => {
    const { isError, text, data } = await create({
      customer: "karachi foods",
      items: [{ product: "Olive Oil 1L", quantity: 2 }, { product: "dish soap 1l", quantity: 10 }],
    });
    expect(isError, text).toBe(false);
    const order = data as SavedOrder;
    expect(order).toMatchObject({
      customer: "Karachi Foods",
      items: [
        { product: "Olive Oil 1L", quantity: 2, unit_price: 2250, line_total: 4500 },
        { product: "Dish Soap 1L", quantity: 10, unit_price: 420, line_total: 4200 },
      ],
      total: 8700,
    });
    const newest = (await list({ limit: 1 }, bilal)).orders[0]!;
    expect(newest).toMatchObject({ order_id: order.order_id, order_date: order.order_date, total: 8700 });

    // A price change later leaves the sale as it was.
    await ownerSql(["UPDATE products SET price = 9999 WHERE org_id = $1 AND name = 'Olive Oil 1L'", [bilal.orgId]]);
    expect((await list({ limit: 1 }, bilal)).orders[0]!.total).toBe(8700);
  });

  it("takes an earlier date", async () => {
    const { data } = await create({ customer: "Multan Superstore", items: [{ product: "Red Lentils 1kg", quantity: 1 }], order_date: "2026-01-05" });
    expect(data).toMatchObject({ order_date: "2026-01-05" });
  });

  const soap = { product: "Dish Soap 1L", quantity: 1 };
  it.each([
    ["an unknown customer", { customer: "Nobody", items: [soap] }, "Karachi Foods"],
    ["an unknown product", { customer: "Karachi Foods", items: [soap, { product: "Moon Dust", quantity: 1 }] }, "item 2"],
    ["a day in the future", { customer: "Karachi Foods", items: [soap], order_date: "2999-01-01" }, "order_date"],
    ["no items", { customer: "Karachi Foods", items: [] }, "items"],
    ["the same product twice", { customer: "Karachi Foods", items: [soap, { product: "dish soap 1L", quantity: 2 }] }, "each product once"],
    ["zero units", { customer: "Karachi Foods", items: [{ ...soap, quantity: 0 }] }, "quantity"],
    ["half a unit", { customer: "Karachi Foods", items: [{ ...soap, quantity: 1.5 }] }, "quantity"],
  ])("refuses %s, says what to fix, and saves nothing", async (_what, args, hint) => {
    const before = await countOrders();
    const { isError, text } = await create(args);
    expect(isError).toBe(true);
    expect(text).toContain(hint);
    expect(await countOrders()).toBe(before);
  });

  it("ignores a price sent by the caller", async () => {
    const { data } = await create({ customer: "Karachi Foods", items: [{ ...soap, unit_price: 1 }] });
    expect((data as SavedOrder).items[0]!.unit_price).toBe(420);
  });
});
