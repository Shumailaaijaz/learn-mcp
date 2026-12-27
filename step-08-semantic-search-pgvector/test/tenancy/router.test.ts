/** The router: each company's calls reach its own database, and no other. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as app from "../client";
import { connectAs, copyDemoInto, giveOneOrder, makeEnterprise, ownerSqlIn, type Place } from "../database";

let small: app.SignedIn; // On the shared tier, with one order.
let retailer: app.SignedIn; // Has its own database, with the demo sales.
beforeAll(async () => {
  [small, retailer] = await Promise.all([app.connect("Salma"), app.connect("Rashid")]);
  await Promise.all([giveOneOrder(small.orgId), makeEnterprise(retailer.orgId), copyDemoInto(retailer.orgId, "enterprise")]);
});
afterEach(() => vi.restoreAllMocks());

const ordersIn = async (place: Place, orgId: string) =>
  (await ownerSqlIn(place, ["SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]]))[0]!.n;

describe("the tenant router", () => {
  it("reads each company's orders from its own database", async () => {
    expect((await app.callTool(small.access_token, "list_orders")).data).toMatchObject({ matching_orders: 1 });
    expect((await app.callTool(retailer.access_token, "list_orders")).data).toMatchObject({ matching_orders: 150 });
    expect([await ordersIn("shared", retailer.orgId), await ordersIn("enterprise", small.orgId)]).toEqual([0, 0]);
  });

  it("saves an enterprise company's order in its own database only", async () => {
    const saved = await app.callTool(retailer.access_token, "create_order", { customer: "Karachi Foods", items: [{ product: "Dish Soap 1L", quantity: 1 }] });
    expect(saved.isError, saved.text).toBe(false);
    expect([await ordersIn("enterprise", retailer.orgId), await ordersIn("shared", retailer.orgId)]).toEqual([151, 0]);
  });

  it("gives both tiers the same tools, and the same tables", async () => {
    const tools = async (who: app.SignedIn) => (await (await app.mcp(who.access_token, "tools/list")).json<{ result: unknown }>()).result;
    expect(await tools(retailer)).toEqual(await tools(small));
    const migrations = (place: Place) => ownerSqlIn(place, ["SELECT name, checksum FROM schema_migrations ORDER BY name"]);
    expect(await migrations("enterprise")).toEqual(await migrations("shared"));
  });

  it("keeps row-level security on in the dedicated database too", async () => {
    const seen = await connectAs("connector", async (client) => (await client.query("SELECT 1 FROM orders")).rowCount, "enterprise");
    expect(seen).toBe(0); // No company set, so nothing, although the database has only one real company.
  });

  it("answers 503, and not from the shared database, when a company's own one is not connected", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const lost = await app.connect("Tariq");
    await makeEnterprise(lost.orgId, "HYPERDRIVE_MISSING");
    await copyDemoInto(lost.orgId); // Rows in the shared database that must not be used.
    const response = await app.mcp(lost.access_token, "tools/call", { name: "list_orders", arguments: {} }, "list_orders");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("HYPERDRIVE");
    expect(log).toHaveBeenCalledOnce();
  });

  it("doesn't let the server change a company's tier", async () => {
    const change = connectAs("connector", async (client) => {
      await client.query("SELECT set_config('app.tenant_id', $1, false)", [small.orgId]);
      await client.query("UPDATE tenants SET tier = 'enterprise', database_binding = 'HYPERDRIVE_ENTERPRISE' WHERE org_id = $1", [small.orgId]);
    });
    await expect(change).rejects.toMatchObject({ code: "42501" });
  });
});
