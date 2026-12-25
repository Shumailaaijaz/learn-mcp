/** Company settings: who may change them, and that no company sees another's, also not from the cache. */
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import * as app from "../client";
import { giveOneOrder, ownerSqlIn } from "../database";

let asma: app.SignedIn;
let basit: app.SignedIn;
beforeAll(async () => {
  [asma, basit] = await Promise.all([app.connect("Asma"), app.connect("Basit")]);
  await giveOneOrder(basit.orgId);
});

const settings = async (who: app.Tokens) => (await app.callTool(who.access_token, "get_company_settings")).data;
const update = (who: app.Tokens, changes: object) => app.callTool(who.access_token, "update_company_settings", { ...changes });

it("starts with the defaults, and changes only what is sent, for one company only", async () => {
  const defaults = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: null };
  expect([await settings(asma), await settings(basit)]).toEqual([defaults, defaults]);
  expect((await update(asma, { currency: "AED" })).data).toEqual({ ...defaults, currency: "AED" });
  expect((await update(asma, { sales_threshold: 50_000.5 })).data).toEqual({ ...defaults, currency: "AED", sales_threshold: 50_000.5 });
  // Both were cached above. Hers must be fresh, and his must still be his.
  expect(await settings(asma)).toEqual({ ...defaults, currency: "AED", sales_threshold: 50_000.5 });
  expect(await settings(basit)).toEqual(defaults);
  expect((await update(asma, { sales_threshold: null })).data).toMatchObject({ sales_threshold: null });
});

it("names each company's amounts in its own currency", async () => {
  await update(basit, { currency: "USD" });
  const { text, data } = await app.callTool(basit.access_token, "list_orders");
  expect(data).toMatchObject({ currency: "USD" });
  expect(text).toContain("30 USD");
});

it("keeps cached settings under the company's own key, for a limited time", async () => {
  await Promise.all([settings(asma), settings(basit)]);
  const { keys } = await env.SETTINGS_CACHE.list();
  expect(keys.map((key) => key.name)).toEqual(expect.arrayContaining([`org:${asma.orgId}:settings`, `org:${basit.orgId}:settings`]));
  for (const key of keys) {
    expect(key.name).toMatch(/^org:[^:]+:settings$/);
    expect(key.expiration).toBeGreaterThan(Date.now() / 1000);
  }
});

it("asks the database when the cache holds something odd", async () => {
  await env.SETTINGS_CACHE.put(`org:${asma.orgId}:settings`, JSON.stringify({ currency: "<b>" }));
  expect(await settings(asma)).toMatchObject({ currency: "AED" });
});

it("refuses a member, saves nothing, and still lets them read", async () => {
  await app.addMember(asma.orgId, basit.userId, "member");
  const asMember = await app.connectTo(basit, asma.orgId);
  const refused = await update(asMember, { currency: "EUR" });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("403 Forbidden");
  const [row] = await ownerSqlIn("shared", ["SELECT currency FROM company_settings WHERE org_id = $1", [asma.orgId]]);
  expect(row).toEqual({ currency: "AED" });
  expect(await settings(asMember)).toMatchObject({ currency: "AED" });
});

it.each([
  [{}, "Nothing to change"],
  [{ currency: "rupees" }, "currency"],
  [{ fiscal_year_start_month: 13 }, "fiscal_year_start_month"],
  [{ sales_threshold: -1 }, "sales_threshold"],
])("refuses %j and says what to fix", async (changes, hint) => {
  const { isError, text } = await update(asma, changes);
  expect(isError).toBe(true);
  expect(text).toContain(hint);
});
