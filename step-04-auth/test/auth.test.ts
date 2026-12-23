/** Signing in, and keeping each user's and each company's data apart. */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import * as app from "./client";
import { Browser, callTool, connect, mcp, ORIGIN, type SignedIn } from "./client";

let ana: SignedIn;
let bilal: SignedIn;
beforeAll(async () => {
  [ana, bilal] = await Promise.all([connect("Ana"), connect("Bilal")]);
});

const claimsOf = (token: string) =>
  JSON.parse(atob(token.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/"))) as Record<string, unknown>;

async function addMember(orgId: string, userId: string, role: string) {
  await env.AUTH_DB.prepare('INSERT INTO "member" (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}
const setRole = (orgId: string, userId: string, role: string) =>
  env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE organizationId = ? AND userId = ?').bind(role, orgId, userId).run();
const removeMember = (orgId: string, userId: string) =>
  env.AUTH_DB.prepare('DELETE FROM "member" WHERE organizationId = ? AND userId = ?').bind(orgId, userId).run();

async function saveNote(token: string, account: string): Promise<string> {
  const { data, text, isError } = await callTool(token, "create_note", { account, body: `private: ${account}` });
  expect(isError, text).toBe(false);
  return (data as { note_id: string }).note_id;
}

describe("getting in", () => {
  it("answers 401 without a token, and says where to sign in", async () => {
    const response = await mcp(null, "tools/list");
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    const address = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
    expect(address, challenge).toBeTruthy();

    const resource = await (await app.http(address!)).json<{ resource: string; authorization_servers: string[] }>();
    expect(resource.resource).toBe(`${ORIGIN}/mcp`);
    const server = await (
      await app.http("/.well-known/oauth-authorization-server/api/auth")
    ).json<Record<string, unknown>>();
    expect(server.issuer).toBe(resource.authorization_servers[0]);
    expect(server).toMatchObject({ client_id_metadata_document_supported: true, code_challenge_methods_supported: ["S256"] });
    expect(server.registration_endpoint).toBeTruthy();
    expect(server.token_endpoint_auth_methods_supported).toContain("none"); // Claude needs this to use CIMD.
  });

  it("refuses a made-up, changed or browser-session token", async () => {
    const [header, , signature] = ana.access_token.split(".");
    const forged = btoa(JSON.stringify({ ...claimsOf(ana.access_token), sub: bilal.userId })).replaceAll("=", "");
    for (const token of ["nonsense", `${header}.${forged}.${signature}`]) {
      expect((await mcp(token, "tools/list")).status).toBe(401);
    }
    expect((await ana.browser.fetch("/api/auth/token")).status).toBe(404);
  });

  it("refuses to make a token for any other address", async () => {
    const { location } = await app.authorize(new Browser(), ana.clientId, { resource: "https://other.example/mcp" });
    expect(location).toContain("error=invalid_target");
  });

  it("never sends a code to an address the app did not register", async () => {
    const { location } = await app.authorize(ana.browser, ana.clientId, { redirect_uri: "https://evil.example/callback" });
    expect(location).not.toContain("evil.example/callback");
    expect(location).not.toContain("code=");
  });

  it("puts the company in the token", () => {
    expect(claimsOf(ana.access_token)).toMatchObject({
      sub: ana.userId,
      iss: `${ORIGIN}/api/auth`,
      "https://stockroom.example/org_id": ana.orgId,
    });
  });

  it("creates one personal company, with the user as admin, however often they sign in", async () => {
    for (let i = 0; i < 2; i++) {
      const response = await new Browser().post("/sign-in/email", { email: "ana@test.example", password: "correct horse battery" });
      expect(response.status).toBe(200);
    }
    const { results } = await env.AUTH_DB.prepare('SELECT organizationId, role FROM "member" WHERE userId = ?').bind(ana.userId).all();
    expect(results).toEqual([{ organizationId: ana.orgId, role: "admin" }]);
  });

  it("slows down password guessing", async () => {
    const guesser = new Browser();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      statuses.push((await guesser.post("/sign-in/email", { email: "ana@test.example", password: "wrong password" })).status);
    }
    expect(statuses[0]).toBe(401);
    expect(statuses.at(-1)).toBe(429);
  });

  it("shows who is asking on the consent page, and only for an unchanged address", async () => {
    const clientId = await app.registerApp();
    const { location } = await app.authorize(ana.browser, clientId);
    expect(location).toContain("/consent?");
    const page = await ana.browser.fetch(location);
    const html = await page.text();
    for (const part of ["Test app", "app.example", "ana@test.example", "Ana (personal company)"]) expect(html).toContain(part);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect((await ana.browser.fetch(location.replace("app.example", "evil.example"))).status).toBe(400);
  });
});

describe("each user's own notes", () => {
  it("keys every note by company and user", async () => {
    const id = await saveNote(ana.access_token, "Key Foods");
    expect(await env.NOTES.get(`org:${ana.orgId}:user:${ana.userId}:note:${id}`)).not.toBeNull();
  });

  it("hides one user's note from another user, in every tool and resource", async () => {
    const id = await saveNote(ana.access_token, "Secret Foods");
    expect((await callTool(bilal.access_token, "get_note", { note_id: id })).isError).toBe(true);
    expect((await callTool(bilal.access_token, "delete_note", { note_id: id })).isError).toBe(true);
    expect((await callTool(bilal.access_token, "list_notes")).text).not.toContain("Secret Foods");
    const list = await (await mcp(bilal.access_token, "resources/list")).text();
    expect(list).not.toContain(id);
    const read = await (await mcp(bilal.access_token, "resources/read", { uri: `note://${id}` }, `note://${id}`)).text();
    expect(read).toContain('"error"');
    expect(read).not.toContain("private");
    expect((await callTool(ana.access_token, "get_note", { note_id: id })).text).toContain("Secret Foods");
  });

  it("hides notes from a colleague in the same company", async () => {
    const id = await saveNote(ana.access_token, "Colleague Foods");
    const carol = await connect("Carol");
    await addMember(ana.orgId, carol.userId, "member");
    const inAnasCompany = await connectTo(carol, ana.orgId);
    expect((await callTool(inAnasCompany.access_token, "get_note", { note_id: id })).isError).toBe(true);
    expect((await callTool(inAnasCompany.access_token, "list_notes")).text).toContain("No notes match");
  });

  it("does not let a caller choose a user or company in the tool input", async () => {
    await saveNote(ana.access_token, "Input Foods");
    const args = { orgId: ana.orgId, org_id: ana.orgId, userId: ana.userId, user_id: ana.userId };
    expect((await callTool(bilal.access_token, "list_notes", args)).text).not.toContain("Input Foods");
  });
});

/** Connects again as the same person, picking this company on the way. */
async function connectTo(person: SignedIn, orgId: string) {
  const clientId = await app.registerApp();
  const { location, verifier } = await app.authorize(person.browser, clientId);
  expect(location).toContain("/select-company?");
  expect(await (await person.browser.fetch(location)).text()).toContain(orgId);
  expect((await person.browser.post("/organization/set-active", { organizationId: orgId })).status).toBe(200);
  const consent = await app.press(person.browser, "/oauth2/continue", { postLogin: true }, location);
  const back = new URL(await app.press(person.browser, "/oauth2/consent", { accept: true }, consent));
  return app.swapCode(back, clientId, verifier);
}

describe("companies and roles", () => {
  it("lets an admin list the members, and refuses a member with a clear 403", async () => {
    const dawood = await connect("Dawood");
    await addMember(bilal.orgId, dawood.userId, "member");
    const asMember = await connectTo(dawood, bilal.orgId);

    const refused = await callTool(asMember.access_token, "list_company_members");
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("403 Forbidden");
    expect(refused.text).not.toContain("bilal@test.example");

    const allowed = await callTool(bilal.access_token, "list_company_members");
    expect(allowed.data).toMatchObject({ total_members: 2, members: [{ name: "Bilal", role: "admin" }, { name: "Dawood", role: "member" }] });
    expect(allowed.text).not.toContain("ana@test.example");
  });

  it("uses a changed role from the very next call, with the same token", async () => {
    const eman = await connect("Eman");
    expect((await callTool(eman.access_token, "list_company_members")).isError).toBe(false);
    await setRole(eman.orgId, eman.userId, "member");
    expect((await callTool(eman.access_token, "list_company_members")).text).toContain("403 Forbidden");
  });

  it("shuts out a removed member at once, and gives them no new token", async () => {
    const farah = await connect("Farah");
    await addMember(ana.orgId, farah.userId, "member");
    const tokens = await connectTo(farah, ana.orgId);
    expect((await mcp(tokens.access_token, "tools/list")).status).toBe(200);
    await removeMember(ana.orgId, farah.userId);
    expect((await mcp(tokens.access_token, "tools/list")).status).toBe(403);
    const refresh = await app.requestToken({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: farah.clientId });
    expect(refresh.ok).toBe(false);
  });

  it("does not let anyone pick a company they don't belong to", async () => {
    const response = await bilal.browser.post("/organization/set-active", { organizationId: ana.orgId });
    expect(response.ok).toBe(false);
  });

  it("renews access for a current member, in the same company", async () => {
    const gul = await connect("Gul");
    const response = await app.requestToken({ grant_type: "refresh_token", refresh_token: gul.refresh_token, client_id: gul.clientId });
    const renewed = await response.json<app.Tokens>();
    expect(response.ok, JSON.stringify(renewed)).toBe(true);
    expect(claimsOf(renewed.access_token)["https://stockroom.example/org_id"]).toBe(gul.orgId);
  });
});
