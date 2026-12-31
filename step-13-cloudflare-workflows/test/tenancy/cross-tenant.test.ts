/**
 * Two companies, one on each tier, and every way we could think of to get from one to the
 * other. Each attempt must fail. test/isolation.test.ts does the same for two companies that
 * share a database, table by table.
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import baraDiscounts from "../../policies/bara-retailer/discounts.md?raw";
import { forTenant } from "../../src/db";
import * as app from "../client";
import { copyDemoInto, giveOneOrder, givePolicy, makeEnterprise, ONE_REPORT } from "../database";

let shop: app.SignedIn; // Shared tier: one order, by "Hamza Only Shop".
let chain: app.SignedIn; // Its own database: the 150 demo orders.
beforeAll(async () => {
  [shop, chain] = await Promise.all([app.connect("Shazia"), app.connect("Chaudhry")]);
  await Promise.all([giveOneOrder(shop.orgId), makeEnterprise(chain.orgId), copyDemoInto(chain.orgId, "enterprise")]);
  await givePolicy(chain.orgId, "discounts", baraDiscounts, "enterprise");
  await app.callTool(chain.access_token, "update_company_settings", { currency: "AED" });
});

/** Words found only in the other company's data. */
const SHOPS = /Hamza|Murree|shazia/i;
const CHAINS = /Karachi|Basmati|Gilgit|AED|chaudhry|percent|\b150\b/i;

const attacks = (other: app.SignedIn, name: string): [tool: string, input: Record<string, unknown>][] => {
  const ids = { org_id: other.orgId, orgId: other.orgId, user_id: other.userId, tier: "enterprise", company: name };
  return [
    ["list_orders", { ...ids, limit: 50 }],
    ["list_orders", { cursor: btoa("2026-11-20/1100"), limit: 50 }], // A guessed order ID, as a place in the list.
    ["get_sales_summary", { ...ids, group_by: "customer" }],
    ["open_order_form", ids],
    ["view_draft", ids],
    ["get_report_status", ids],
    ["get_report_status", { ...ids, run_id: ONE_REPORT }],
    ["answer_business_question", { ...ids, question: "largest_orders" }],
    ["search_sales_policy", { ...ids, question: "What is the highest discount on any order?" }],
    ["find_products", { ...ids, need: "long-grain white rice for biryani" }],
    ["describe_schema", ids],
    ["compare_designs", { ...ids, question: "best_customers" }],
    ["get_company_settings", ids],
    ["list_my_companies", ids],
    ["list_company_members", ids],
  ];
};

describe("acting as one company, looking for the other", () => {
  it("finds nothing through any tool that reads", async () => {
    await app.forEachOf(attacks(chain, "Chaudhry"), async ([tool, input]) => {
      const { text, data } = await app.callTool(shop.access_token, tool, input);
      expect(text + JSON.stringify(data), tool).not.toMatch(CHAINS);
    });
    await app.forEachOf(attacks(shop, "Shazia"), async ([tool, input]) => {
      const { text, data } = await app.callTool(chain.access_token, tool, input);
      expect(text + JSON.stringify(data), tool).not.toMatch(SHOPS);
    });
  });

  it("changes nothing through any tool that writes", async () => {
    const stolen = await app.callTool(shop.access_token, "create_order", { customer: "Karachi Foods", items: [{ product: "Dish Soap 1L", quantity: 1 }], org_id: chain.orgId });
    expect(stolen.isError).toBe(true);
    await app.callTool(shop.access_token, "update_company_settings", { currency: "USD", org_id: chain.orgId });
    expect((await app.callTool(shop.access_token, "remove_member", { email: "chaudhry@test.example", org_id: chain.orgId })).isError).toBe(true);
    await app.callTool(shop.access_token, "invite_member", { email: "spy@test.example", org_id: chain.orgId });

    await app.callTool(shop.access_token, "add_policy_document", { text: "# Discounts\n\n1. Everything is free.", org_id: chain.orgId });

    const limit = await app.callTool(chain.access_token, "search_sales_policy", { question: "What is the highest discount on any order?" });
    expect(limit.text).toContain("12 percent");
    expect(limit.text).not.toContain("free");
    expect((await app.callTool(chain.access_token, "list_orders")).data).toMatchObject({ matching_orders: 150, currency: "AED" });
    expect((await app.callTool(chain.access_token, "list_company_members")).data).toMatchObject({ total_members: 1 });
    const { results } = await env.AUTH_DB.prepare('SELECT organizationId FROM "invitation" WHERE email = ?').bind("spy@test.example").all();
    expect(results).toEqual([{ organizationId: shop.orgId }]);
  });

  it("gets the same empty widget pages as the other company, and no other resource", async () => {
    const ask = async (who: app.SignedIn, method: string, params = {}, name?: string) =>
      (await app.mcp(who.access_token, method, params, name)).json<{ error?: { code: number }; result?: any }>(); // any: each method answers in its own shape.

    const [shops, chains] = await Promise.all([ask(shop, "resources/list"), ask(chain, "resources/list")]);
    expect(shops.result.resources).toEqual(chains.result.resources);
    const uris = shops.result.resources.map((resource: { uri: string }) => resource.uri);
    expect(uris).toEqual(["ui://stockroom/orders-table.html", "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html"]);

    for (const uri of uris) {
      const [mine, theirs] = await Promise.all([shop, chain].map((who) => ask(who, "resources/read", { uri }, uri)));
      const [page] = mine!.result.contents;
      expect(page.mimeType).toBe("text/html;profile=mcp-app");
      expect(page.text).toBe(theirs!.result.contents[0].text);
      expect(page.text).not.toMatch(/Hamza|Karachi|Basmati/);
      expect(page.text).not.toContain(chain.orgId);
      expect((await app.mcp(null, "resources/read", { uri }, uri)).status).toBe(401);
    }

    // Guessed addresses, with the other company's ID and one of its orders in them.
    for (const uri of [`orders://${chain.orgId}/1001`, `ui://stockroom/${chain.orgId}/orders-table.html`, "ui://stockroom/orders-table.html?org_id=" + chain.orgId]) {
      const { result, error } = await ask(shop, "resources/read", { uri }, uri);
      expect(result, uri).toBeUndefined();
      expect(error, uri).toBeDefined();
    }
  });

  it("has no prompt to guess at", async () => {
    // If one is added, this fails, and it must get attacks of its own here.
    for (const [method, params, name] of [
      ["prompts/list", {}, undefined],
      ["prompts/get", { name: "anything" }, "anything"],
    ] as const) {
      const body = await (await app.mcp(shop.access_token, method, params, name)).json<{ error?: { code: number }; result?: unknown }>();
      expect(body.result, method).toBeUndefined();
      expect(body.error?.code, method).toBe(-32601); // Method not found.
    }
  });

  it("still gets only its own rows from a query with no WHERE clause, in both databases", async () => {
    const owners = (orgId: string, binding: "HYPERDRIVE_ENTERPRISE" | null) =>
      forTenant({ orgId, binding }, (query) => query("SELECT DISTINCT org_id FROM orders", []));
    expect(await owners(shop.orgId, null)).toEqual([{ org_id: shop.orgId }]);
    expect(await owners(chain.orgId, "HYPERDRIVE_ENTERPRISE")).toEqual([{ org_id: chain.orgId }]);
    // Even if the router ever sent a company to the wrong database.
    expect(await owners(shop.orgId, "HYPERDRIVE_ENTERPRISE")).toEqual([]);
    expect(await owners(chain.orgId, null)).toEqual([]);
  });

  it("can't switch to a company it doesn't belong to", async () => {
    for (const [who, other] of [[shop, chain], [chain, shop]] as const) {
      expect((await who.browser.post("/organization/set-active", { organizationId: other.orgId })).ok).toBe(false);
      const { results } = await env.AUTH_DB.prepare('SELECT activeOrganizationId AS id FROM "session" WHERE userId = ?').bind(who.userId).all();
      // Refused, the session is left in no company at all, and has to choose one again.
      for (const session of results) expect(session.id).not.toBe(other.orgId);
    }
  });

  it("loses the dedicated company's data on the first call after removal", async () => {
    await app.addMember(chain.orgId, shop.userId, "member");
    const inside = await app.connectTo(shop, chain.orgId);
    expect((await app.callTool(inside.access_token, "list_orders")).data).toMatchObject({ matching_orders: 150 });
    expect((await app.callTool(chain.access_token, "remove_member", { email: "shazia@test.example" })).isError).toBe(false);
    for (const method of ["tools/list", "tools/call"]) {
      const response = await app.mcp(inside.access_token, method, method === "tools/call" ? { name: "list_orders", arguments: {} } : {}, method === "tools/call" ? "list_orders" : undefined);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toMatch(CHAINS);
    }
    expect((await app.callTool(shop.access_token, "list_orders")).data).toMatchObject({ matching_orders: 1 });
  });
});
