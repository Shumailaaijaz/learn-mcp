/** One person's draft and write limit never reach another person, or the same person in another company. */
import { beforeAll, describe, expect, it } from "vitest";
import { userState, WRITES_PER_MINUTE } from "../../src/user-state";
import * as app from "../client";
import { copyDemoInto, makeEnterprise } from "../database";

let warda: app.SignedIn; // Shared tier.
let yawar: app.SignedIn; // His company has its own database. Warda is a member there too.
let wardaAtYawars: app.Tokens;
beforeAll(async () => {
  [warda, yawar] = await Promise.all([app.connect("Warda"), app.connect("Yawar")]);
  await makeEnterprise(yawar.orgId);
  await Promise.all([copyDemoInto(warda.orgId), copyDemoInto(yawar.orgId, "enterprise")]);
  await app.addMember(yawar.orgId, warda.userId, "member");
  wardaAtYawars = await app.connectTo(warda, yawar.orgId);
});

const view = async (who: app.Tokens, args = {}) => ((await app.callTool(who.access_token, "view_draft", args)).data as { draft: { customer: string } | null }).draft;

describe("one person's object", () => {
  it("is not shared by the same user ID in two companies, or by two people in one", async () => {
    const [here, there] = [{ orgId: "company-a", userId: "u1" }, { orgId: "company-b", userId: "u1" }];
    expect(userState(here).id.equals(userState(there).id)).toBe(false);
    expect(userState(here).id.equals(userState({ ...here, userId: "u2" }).id)).toBe(false);
    expect(userState(here).id.equals(userState({ ...here }).id)).toBe(true); // Otherwise the lines above would prove nothing.
    await userState(here).addToDraft({ items: [{ product: "Tea", quantity: 1 }] });
    expect(await userState(there).viewDraft()).toBeNull();
    expect(await userState(here).viewDraft()).not.toBeNull();
  });

  it("keeps a draft from the other company, the other person, and a call that names its owner", async () => {
    const added = await app.callTool(warda.access_token, "add_to_draft", { customer: "Karachi Foods", items: [{ product: "Dish Soap 1L", quantity: 2 }] });
    expect(added.isError, added.text).toBe(false);
    expect(await view(warda)).toMatchObject({ customer: "Karachi Foods" });

    const names = { org_id: warda.orgId, orgId: warda.orgId, user_id: warda.userId, userId: warda.userId, name: `org:${warda.orgId}:user:${warda.userId}` };
    for (const who of [wardaAtYawars, yawar]) {
      expect(await view(who)).toBeNull();
      expect(await view(who, names)).toBeNull();
      await app.callTool(who.access_token, "add_to_draft", { ...names, items: [{ product: "Basmati Rice 5kg", quantity: 1 }] });
      expect((await app.callTool(who.access_token, "clear_draft", names)).isError).toBe(false);
      expect((await app.callTool(who.access_token, "submit_draft", names)).isError).toBe(true); // They have none of their own.
    }
    expect((await app.callTool(warda.access_token, "view_draft")).data).toMatchObject({ draft: { customer: "Karachi Foods", items: [{ product: "Dish Soap 1L", quantity: 2 }] } });
  });

  it("counts writes for each person in each company", async () => {
    await Promise.all(Array.from({ length: WRITES_PER_MINUTE }, () => userState(warda).countWrite()));
    expect(await userState(warda).countWrite()).toBeGreaterThan(0);
    expect((await app.callTool(wardaAtYawars.access_token, "clear_draft")).isError).toBe(false);
    expect((await app.callTool(yawar.access_token, "clear_draft")).isError).toBe(false);
  });

  it("can't be reached any more by someone who was removed", async () => {
    await app.removeMember(yawar.orgId, warda.userId);
    expect((await app.mcp(wardaAtYawars.access_token, "tools/call", { name: "view_draft", arguments: {} }, "view_draft")).status).toBe(403);
  });
});
