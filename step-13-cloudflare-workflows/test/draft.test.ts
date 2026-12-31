/** The draft order and the write limit, called through /mcp, and looked at inside the Durable Object. */
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { createOrderOnce } from "../src/orders";
import { userState, WRITES_PER_MINUTE, type Draft, type UserState } from "../src/user-state";
import * as app from "./client";
import { copyDemoInto, ownerSql } from "./database";

let tabassum: app.SignedIn; // Builds and submits orders.
let umair: app.SignedIn; // Meets the write limit.
beforeAll(async () => {
  [tabassum, umair] = await Promise.all([app.connect("Tabassum"), app.connect("Umair")]);
  await copyDemoInto(tabassum.orgId);
});

const call = (tool: string, args: Record<string, unknown> = {}) => app.callTool(tabassum.access_token, tool, args);
const inside = <T>(who: app.SignedIn, work: (state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject<UserState, T>(userState(who), (_object, state) => work(state));
/** Lets a test make many calls without waiting a minute. */
const forgetWrites = (who: app.SignedIn) => inside(who, (state) => void state.storage.kv.delete("writes"));
const draftOf = (who: app.SignedIn) => inside(who, (state) => state.storage.kv.get<Draft>("draft"));
const ordersFrom = async (draftId: string) => (await ownerSql(["SELECT order_id FROM orders WHERE org_id = $1 AND draft_id = $2", [tabassum.orgId, draftId]])).length;
const RICE = { product: "Basmati Rice 5kg", quantity: 5 };

describe("a draft order", () => {
  it("grows over several calls, becomes one order, and is cleared after it is saved", async () => {
    expect((await call("view_draft")).data).toMatchObject({ draft: null });
    expect((await call("submit_draft")).text).toContain("no draft");
    await call("add_to_draft", { customer: "karachi foods" });
    expect((await call("submit_draft")).text).toContain("at least one product");
    await call("add_to_draft", { items: [{ product: "basmati rice 5kg", quantity: 3 }] });
    const { data } = await call("add_to_draft", { items: [{ ...RICE, quantity: 2 }, { product: "Dish Soap 1L", quantity: 3 }] });
    expect(data).toEqual({ customer: "Karachi Foods", items: [RICE, { product: "Dish Soap 1L", quantity: 3 }], order_date: null });

    const seen = (await call("view_draft")).data as { draft: { total: number } };
    expect(seen.draft.total).toBeGreaterThan(0);
    const { id } = (await draftOf(tabassum))!;
    expect(await ordersFrom(id)).toBe(0); // Only a draft so far.

    const saved = await call("submit_draft");
    expect(saved.isError, saved.text).toBe(false);
    expect(saved.data).toMatchObject({ customer: "Karachi Foods", total: seen.draft.total, already_saved: false });
    expect(await ordersFrom(id)).toBe(1);
    expect(await draftOf(tabassum)).toBeUndefined();

    // The answer got lost after the draft was cleared, so the person submits again.
    const again = await call("submit_draft");
    expect(again.data).toEqual({ ...(saved.data as object), already_saved: true });
    expect(await ordersFrom(id)).toBe(1);
  });

  it("returns the first order when the connection broke before the draft was cleared", async () => {
    await forgetWrites(tabassum);
    await call("add_to_draft", { customer: "Karachi Foods", items: [RICE] });
    const draft = (await draftOf(tabassum))!;
    // The first submit, stopped right after Neon saved the order.
    await userState(tabassum).startSubmit();
    const first = await forTenant({ orgId: tabassum.orgId, binding: null }, (query) => createOrderOnce(query, tabassum.orgId, { customer: draft.customer!.email, items: draft.items }, draft.id), { write: true });

    // Until it is known what happened, the draft can't change. A product added now would get lost.
    expect((await call("add_to_draft", { items: [RICE] })).text).toContain("submit_draft again");
    expect((await call("clear_draft", { product: RICE.product })).text).toContain("submit_draft again");
    const second = await call("submit_draft");
    expect(second.data).toMatchObject({ order_id: first.order_id, total: first.total, already_saved: true });
    expect(second.text).toContain("No new order");
    expect(await ordersFrom(draft.id)).toBe(1);
    expect(await draftOf(tabassum)).toBeUndefined();
  });

  it("makes one order when submitted five times at the same moment", async () => {
    await forgetWrites(tabassum);
    await call("add_to_draft", { customer: "Karachi Foods", items: [RICE] });
    const { id } = (await draftOf(tabassum))!;
    const results = await Promise.all(Array.from({ length: 5 }, () => call("submit_draft")));
    for (const { isError, text } of results) expect(isError, text).toBe(false);
    expect(new Set(results.map(({ data }) => (data as { order_id: number }).order_id)).size).toBe(1);
    expect(results.filter(({ data }) => !(data as { already_saved: boolean }).already_saved)).toHaveLength(1);
    expect(await ordersFrom(id)).toBe(1);
  });

  it("keeps the draft, open for changes, when the order is refused", async () => {
    await forgetWrites(tabassum);
    await call("add_to_draft", { customer: "Karachi Foods", items: [RICE], order_date: "2099-01-01" });
    const refused = await call("submit_draft");
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("in the future");
    expect(await draftOf(tabassum)).toMatchObject({ items: [RICE], submitting: false });
    await call("add_to_draft", { order_date: "2026-11-30" });
    expect((await call("submit_draft")).data).toMatchObject({ order_date: "2026-11-30", already_saved: false });
  });

  it("refuses a wrong name or too many units at once, and takes off one product or all", async () => {
    await forgetWrites(tabassum);
    expect((await call("add_to_draft", { items: [{ product: "No Such Thing", quantity: 1 }] })).text).toContain("Product not found");
    expect(await draftOf(tabassum)).toBeUndefined();
    await call("add_to_draft", { items: [{ ...RICE, quantity: 10_000 }, { product: "Dish Soap 1L", quantity: 1 }] });
    expect((await call("add_to_draft", { items: [RICE] })).text).toContain("at most 10000");
    expect((await call("clear_draft", { product: RICE.product })).data).toMatchObject({ items: [{ product: "Dish Soap 1L", quantity: 1 }] });
    expect((await call("clear_draft")).text).toContain("is deleted");
    expect(await draftOf(tabassum)).toBeUndefined();
  });
});

describe("the write limit", () => {
  it("lets exactly 20 of 25 calls through when they all arrive at the same moment", async () => {
    const waits = await Promise.all(Array.from({ length: 25 }, () => userState(umair).countWrite()));
    expect(waits.filter((wait) => wait === 0)).toHaveLength(WRITES_PER_MINUTE);
    for (const wait of waits.filter((wait) => wait > 0)) expect(wait).toBeLessThanOrEqual(60);
  });

  it("stops every tool that writes and none that reads, and says when to try again", async () => {
    const { result } = await (await app.mcp(umair.access_token, "tools/list")).json<{ result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } }>();
    // Correct input for each, because a call with wrong input is refused before it is counted.
    const inputs: Record<string, Record<string, unknown>> = {
      create_order: { customer: "A", items: [RICE] },
      bulk_import_orders: { csv: "order_ref" },
      start_sales_report: { year: 2026 },
      approve_report: { run_id: crypto.randomUUID() },
      add_to_draft: { items: [RICE] },
      clear_draft: {},
      submit_draft: {},
      add_policy_document: { text: "# A\n\n1. B." },
      update_company_settings: { currency: "USD" },
      update_company_playbook: { monthly_target: 1 },
      invite_member: { email: "a@test.example" },
      remove_member: { email: "a@test.example" },
    };
    // A new tool that writes must be added here, and so must have the limit.
    expect(result.tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name).sort()).toEqual(Object.keys(inputs).sort());
    await inside(umair, (state) => state.storage.kv.put("writes", Array<number>(WRITES_PER_MINUTE).fill(Date.now())));
    await app.forEachOf(Object.entries(inputs), async ([tool, input]) => {
      const { isError, text } = await app.callTool(umair.access_token, tool, input);
      expect(isError, tool).toBe(true);
      expect(text, tool).toMatch(/Rate limit reached.*Try again in \d+ seconds/);
    });
    expect((await app.callTool(umair.access_token, "view_draft")).isError).toBe(false);
  });

  it("opens again as old calls get older than a minute, and doesn't count refused ones", async () => {
    const now = Date.now();
    await inside(umair, (state) => state.storage.kv.put("writes", [now - 59_000, ...Array<number>(WRITES_PER_MINUTE - 1).fill(now - 30_000)]));
    expect(await userState(umair).countWrite()).toBe(1);
    await inside(umair, (state) => state.storage.kv.put("writes", [now - 60_001, ...Array<number>(WRITES_PER_MINUTE - 1).fill(now - 30_000)]));
    expect(await userState(umair).countWrite()).toBe(0);
    expect(await userState(umair).countWrite()).toBeGreaterThan(20);
    expect(await inside(umair, (state) => state.storage.kv.get<number[]>("writes"))).toHaveLength(WRITES_PER_MINUTE);
  });
});

describe("the alarm", () => {
  const DAY = 24 * 60 * 60_000;
  const add = () => userState(umair).addToDraft({ items: [RICE] });

  it("is set for 24 hours after the last change", async () => {
    await add();
    await inside(umair, (state) => state.storage.setAlarm(Date.now() + 1000 * DAY));
    await add();
    const at = (await inside(umair, (state) => state.storage.getAlarm()))!;
    expect(Math.abs(at - Date.now() - DAY)).toBeLessThan(10_000);
  });

  it("keeps a draft that was touched since, and sets itself again", async () => {
    expect(await runDurableObjectAlarm(userState(umair))).toBe(true);
    expect((await userState(umair).viewDraft())?.items).toEqual([{ ...RICE, quantity: 10 }]);
    expect(await inside(umair, (state) => state.storage.getAlarm())).toBeGreaterThan(Date.now());
  });

  it("deletes a draft left for a day, and leaves nothing behind", async () => {
    await inside(umair, (state) => {
      state.storage.kv.put("draft", { ...state.storage.kv.get<Draft>("draft")!, touchedAt: Date.now() - DAY });
      state.storage.kv.put("writes", [Date.now() - DAY]);
    });
    expect(await runDurableObjectAlarm(userState(umair))).toBe(true);
    expect(await inside(umair, (state) => [...state.storage.kv.list()].length)).toBe(0);
    expect(await inside(umair, (state) => state.storage.getAlarm())).toBeNull();
  });
});
