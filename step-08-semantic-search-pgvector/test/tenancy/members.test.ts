/** A company's life: inviting people, their joining, working in two companies, and leaving. */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import * as app from "../client";

let boss: app.SignedIn; // Admin of the company people are invited to.
let guest: app.SignedIn;
let rival: app.SignedIn; // Admin of another company.
beforeAll(async () => {
  [boss, guest, rival] = await Promise.all([app.connect("Bushra"), app.connect("Ghalib"), app.connect("Rabia")]);
});

const invite = (who: app.Tokens, email: string, role = "member") => app.callTool(who.access_token, "invite_member", { email, role });
const remove = (who: app.Tokens, email: string) => app.callTool(who.access_token, "remove_member", { email });
const linkOf = (result: { data: unknown }) => new URL((result.data as { link: string }).link);
const accept = (who: app.SignedIn, link: URL) => who.browser.post("/organization/accept-invitation", { invitationId: link.searchParams.get("id") });
/** What an operator does after checking by another way that the address is theirs. */
const confirmEmail = (who: app.SignedIn) => env.AUTH_DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE id = ?').bind(who.userId).run();
const companiesOf = async (who: app.Tokens) =>
  ((await app.callTool(who.access_token, "list_my_companies")).data as { companies: { name: string; role: string; current: boolean }[] }).companies;

describe("inviting", () => {
  it("lets in only the invited person, and only with a confirmed address", async () => {
    const link = linkOf(await invite(boss, "GHALIB@test.example"));
    expect(link.pathname).toBe("/accept-invitation");
    const open = async (who: app.SignedIn) => (await who.browser.fetch(link.pathname + link.search)).text();

    expect(await (await app.http(link.pathname + link.search)).text()).toContain("Sign in to Stockroom");
    expect(await open(rival)).not.toContain("Bushra"); // Someone else learns nothing from the link.
    expect((await accept(rival, link)).ok).toBe(false);
    expect(await open(guest)).toContain("Confirm your email first");
    expect((await accept(guest, link)).ok).toBe(false);

    await confirmEmail(guest);
    await confirmEmail(rival);
    expect((await accept(rival, link)).ok).toBe(false); // Confirmed, but it is not her invitation.
    expect(await open(guest)).toContain("Bushra (personal company)");
    expect((await accept(guest, link)).ok).toBe(true);
    expect((await accept(guest, link)).ok).toBe(false); // It works once.
  });

  it("shows the companies of the signed-in user only, and which one this connection is in", async () => {
    // The token he already had still speaks for his own company.
    expect(await companiesOf(guest)).toEqual([
      { name: "Ghalib (personal company)", role: "admin", current: true },
      { name: "Bushra (personal company)", role: "member", current: false },
    ]);
    const there = await app.connectTo(guest, boss.orgId);
    expect((await companiesOf(there)).map((company) => company.current)).toEqual([false, true]);
    expect(await companiesOf(rival)).toHaveLength(1);
  });

  it("refuses a member, and someone who is in the company already", async () => {
    const there = await app.connectTo(guest, boss.orgId);
    for (const refused of [await invite(there, "friend@test.example"), await remove(there, "bushra@test.example")]) {
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("403 Forbidden");
    }
    expect((await invite(boss, "ghalib@test.example")).text).toContain("already a member");
  });

  it("renews an open invitation instead of making a second one", async () => {
    const first = linkOf(await invite(boss, "new@test.example"));
    expect(linkOf(await invite(boss, "new@test.example", "admin")).href).toBe(first.href);
    const { results } = await env.AUTH_DB.prepare('SELECT role, organizationId FROM "invitation" WHERE email = ?').bind("new@test.example").all();
    expect(results).toEqual([{ role: "admin", organizationId: boss.orgId }]);
  });
});

describe("removing", () => {
  it("answers the same for someone in another company and someone who doesn't exist", async () => {
    const other = await remove(boss, "rabia@test.example");
    expect(other.isError).toBe(true);
    expect(other.text).toBe((await remove(boss, "nobody@test.example")).text);
    expect((await app.mcp(rival.access_token, "tools/list")).status).toBe(200);
  });

  it("ends the person's access on their next call, and closes every way back", async () => {
    const there = await app.connectTo(guest, boss.orgId);
    expect((await app.mcp(there.access_token, "tools/list")).status).toBe(200);
    expect((await remove(boss, "ghalib@test.example")).data).toEqual({ removed: "ghalib@test.example" });

    expect((await app.mcp(there.access_token, "tools/list")).status).toBe(403);
    const { results } = await env.AUTH_DB.prepare('SELECT id FROM "oauthRefreshToken" WHERE userId = ? AND referenceId = ?').bind(guest.userId, boss.orgId).all();
    expect(results).toEqual([]);
    expect((await guest.browser.post("/organization/set-active", { organizationId: boss.orgId })).ok).toBe(false);
    // His own company is not touched.
    expect(await companiesOf(guest)).toEqual([{ name: "Ghalib (personal company)", role: "admin", current: true }]);
  });

  it("doesn't let an admin remove themselves, so a company always has one", async () => {
    expect((await remove(boss, "bushra@test.example")).text).toContain("can't remove yourself");
    expect((await app.mcp(boss.access_token, "tools/list")).status).toBe(200);
  });
});
