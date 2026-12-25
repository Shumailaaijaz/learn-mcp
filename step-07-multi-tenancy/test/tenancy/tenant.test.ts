/** The tenant context: who a request works for, and names that keep companies apart. */
import { beforeAll, describe, expect, it } from "vitest";
import { tenantEnvelope, tenantFrom, tenantKey, tenantObjectName, type TenantContext } from "../../src/tenant";
import * as app from "../client";
import { copyDemoInto, giveOneOrder } from "../database";

const tenant: TenantContext = { orgId: "acme", userId: "u1", role: "admin", tier: "shared", binding: null, requestId: "r1" };

describe("tenant-scoped names", () => {
  it("start with the company", () => {
    expect(tenantKey(tenant, "settings")).toBe("org:acme:settings");
    expect(tenantObjectName(tenant)).toBe("org:acme:user:u1");
  });

  it("can't be made to look like another company's", () => {
    // Without encoding, both would be org:acme:user:u1.
    expect(tenantKey({ orgId: "acme:user" }, "u1")).not.toBe(tenantObjectName(tenant));
    expect(tenantKey(tenant, "a:b")).not.toBe(tenantKey(tenant, "a", "b"));
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow("empty");
    expect(() => tenantKey(tenant, "")).toThrow("empty");
    expect(() => tenantObjectName({ orgId: "acme", userId: "" })).toThrow("empty");
  });

  it("put only IDs in the envelope, so later work must look the role up again", () => {
    expect(tenantEnvelope(tenant)).toEqual({ orgId: "acme", userId: "u1", requestId: "r1" });
  });

  it("give no server to a request without a context", () => {
    expect(() => tenantFrom(undefined)).toThrow("without a tenant context");
  });
});

describe("the context comes from the token and the membership table", () => {
  let nadia: app.SignedIn; // Admin of a company with the demo sales.
  let omar: app.SignedIn; // Admin of his own company, and later a guest in hers.
  beforeAll(async () => {
    [nadia, omar] = await Promise.all([app.connect("Nadia"), app.connect("Omar")]);
    await Promise.all([copyDemoInto(nadia.orgId), giveOneOrder(omar.orgId)]);
  });

  it("takes no company or user ID in any tool's input", async () => {
    const { result } = await (await app.mcp(nadia.access_token, "tools/list")).json<{ result: { tools: { name: string; inputSchema: object }[] } }>();
    expect(result.tools.length).toBeGreaterThan(0);
    for (const tool of result.tools) expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(/"(org|user|company|tenant|organization)_?id"/i);
  });

  it("ignores an argument that names another company", async () => {
    const { data } = await app.callTool(omar.access_token, "list_orders", { org_id: nadia.orgId, orgId: nadia.orgId });
    expect(data).toMatchObject({ matching_orders: 1, orders: [{ customer: "Hamza Only Shop" }] });
  });

  it("refuses a demoted admin's next admin call, and a removed member's next call of any kind", async () => {
    await app.addMember(nadia.orgId, omar.userId, "admin");
    const guest = await app.connectTo(omar, nadia.orgId);
    expect((await app.callTool(guest.access_token, "list_company_members")).isError).toBe(false);

    await app.setRole(nadia.orgId, omar.userId, "member");
    expect((await app.callTool(guest.access_token, "list_company_members")).text).toContain("403 Forbidden");
    expect((await app.callTool(guest.access_token, "list_orders")).data).toMatchObject({ matching_orders: 150 });

    await app.removeMember(nadia.orgId, omar.userId);
    expect((await app.mcp(guest.access_token, "tools/call", { name: "list_orders", arguments: {} }, "list_orders")).status).toBe(403);
    // His token for his own company is another token, and still works.
    expect((await app.callTool(omar.access_token, "list_orders")).data).toMatchObject({ matching_orders: 1 });
  });
});
