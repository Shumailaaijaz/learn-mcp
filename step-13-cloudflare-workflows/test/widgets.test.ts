/** What the server promises an app that shows widgets. How they look is checked by eye, in a browser. */
import { describe, expect, it } from "vitest";
import { shortenLongLines } from "../src/orders";
import { ORDER_FORM, ORDERS_TABLE, SALES_CHART } from "../src/widgets";
import orderForm from "../dist/widgets/order-form.html?raw";
import ordersTable from "../dist/widgets/orders-table.html?raw";
import salesChart from "../dist/widgets/sales-chart.html?raw";
import * as app from "./client";
import { copyDemoInto } from "./database";

describe("the widgets", () => {
  it("are each linked to one tool, in the standard place", async () => {
    const wanda = await app.connect("Wanda");
    const { result } = await (await app.mcp(wanda.access_token, "tools/list")).json<{ result: { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] } }>();
    const linked = result.tools.filter((tool) => tool._meta?.ui?.resourceUri).map((tool) => [tool.name, tool._meta!.ui!.resourceUri]);
    expect(linked).toEqual([
      ["list_orders", ORDERS_TABLE],
      ["get_sales_summary", SALES_CHART],
      ["open_order_form", ORDER_FORM],
    ]);
  });

  it.each([["orders table", ordersTable], ["sales chart", salesChart], ["order form", orderForm]])("%s loads nothing from outside", (_name, page) => {
    expect(page).not.toMatch(/<(script|link|img|iframe)\b[^>]*\b(src|href)=/i);
    expect(page).not.toMatch(/@import|url\(\s*["']?https?:/i);
    expect(page.match(/<\/script/g)).toHaveLength(1); // Nothing in the code ends the script early.
  });
});

describe("open_order_form", () => {
  it("offers names and prices that create_order takes, keeps what was said, and saves nothing", async () => {
    const walid = await app.connect("Walid");
    await copyDemoInto(walid.orgId);
    const draft = { customer: "karachi foods", items: [{ product: "Dish Soap 1L", quantity: 3 }] };
    const { isError, text, data } = await app.callTool(walid.access_token, "open_order_form", draft);
    expect(isError, text).toBe(false);
    const form = data as { customers: string[]; products: { product: string; unit_price: number }[] };
    expect(data).toMatchObject({ draft, currency: "PKR", more_customers: false, more_products: false });
    expect(form.products).toContainEqual({ product: "Dish Soap 1L", unit_price: 420 });
    expect((await app.callTool(walid.access_token, "list_orders")).data).toMatchObject({ matching_orders: 150 });

    // What the form's button sends.
    const saved = await app.callTool(walid.access_token, "create_order", { customer: form.customers[0]!, items: [{ product: form.products[0]!.product, quantity: 1 }] });
    expect(saved.isError, saved.text).toBe(false);
    // The form lets the user try again only after a refusal that starts with these words.
    const refused = await app.callTool(walid.access_token, "create_order", { customer: "Nobody", items: [{ product: "Dish Soap 1L", quantity: 1 }] });
    expect(refused.text).toMatch(/^Nothing was saved\./);
  });
});

describe("a page of orders", () => {
  const order = (items: string) => ({ order_id: 1, order_date: "2026-11-30", customer: "Karachi Foods", items, total: 10 });

  it("is left alone when it is an ordinary size", () => {
    const page = Array.from({ length: 50 }, () => order("3 x Basmati Rice 5kg, 2 x Dish Soap 1L"));
    expect(shortenLongLines(page)).toBe(page);
  });

  it("stays under what a chat app accepts, at its very largest", () => {
    const page = shortenLongLines(Array.from({ length: 50 }, () => order("10000 x ".padEnd(210, "a").repeat(50))));
    // Sent twice, as text and as data. Apps cut off at about 150,000 characters.
    expect(JSON.stringify(page).length * 2).toBeLessThan(130_000);
    expect(page[0]!.items.endsWith("…")).toBe(true);
  });
});
