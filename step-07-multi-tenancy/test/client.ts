/** Plays the part of Claude or ChatGPT, and of the person in the browser, for the tests. */
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";

export const ORIGIN = "http://localhost";
export const CALLBACK = "https://app.example/callback";

export function http(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Real clients always send Host, and createMcpHandler rejects a request without it.
  headers.set("host", "localhost");
  return exports.default!.fetch(new Request(new URL(path, ORIGIN), { redirect: "manual", ...init, headers }));
}

const random = () => crypto.randomUUID().replaceAll("-", "");
const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** One browser: it keeps cookies, and has its own IP address for the rate limits. */
export class Browser {
  private cookies = new Map<string, string>();
  readonly ip = `2001:db8:${random().slice(0, 4)}:${random().slice(0, 4)}::1`;

  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    headers.set("cf-connecting-ip", this.ip);
    const response = await http(path, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  }

  post(path: string, body: unknown): Promise<Response> {
    return this.fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify(body),
    });
  }
}

/** Registers an app the old way (Dynamic Client Registration), so no internet is needed. */
export async function registerApp(redirectUri = CALLBACK): Promise<string> {
  const response = await new Browser().post("/oauth2/register", {
    client_name: "Test app",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
  });
  const client = await response.json<{ client_id: string }>();
  expect(response.ok, JSON.stringify(client)).toBe(true);
  return client.client_id;
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
}

export interface SignedIn extends Tokens {
  browser: Browser;
  clientId: string;
  userId: string;
  orgId: string;
}

/** Starts a connection the way an app does. Returns where the browser is sent first. */
export async function authorize(browser: Browser, clientId: string, overrides: Record<string, string> = {}) {
  const verifier = random() + random();
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: "openid profile offline_access",
    state: "state-1",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
    ...overrides,
  });
  const response = await browser.fetch(`/api/auth/oauth2/authorize?${query}`);
  return { response, location: response.headers.get("location") ?? "", verifier };
}

export function requestToken(form: Record<string, string>): Promise<Response> {
  return new Browser().fetch("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ resource: `${ORIGIN}/mcp`, ...form }),
  });
}

const signedQuery = (address: string) => new URL(address, ORIGIN).search.slice(1);

/** Sends what a page's button sends, and returns the next address. */
export async function press(browser: Browser, path: string, body: object, address: string): Promise<string> {
  const response = await browser.post(path, { ...body, oauth_query: signedQuery(address) });
  const result = await response.json<{ url?: string }>();
  expect(response.ok, `${path}: ${JSON.stringify(result)}`).toBe(true);
  return result.url ?? "";
}

/** The whole connection: sign up, allow, and swap the code for tokens. */
export async function connect(name: string): Promise<SignedIn> {
  const browser = new Browser();
  const clientId = await registerApp();
  const { location, verifier } = await authorize(browser, clientId);
  expect(location).toContain("/sign-in?");
  const email = `${name.toLowerCase()}@test.example`;
  const consent = await press(browser, "/sign-up/email", { name, email, password: "correct horse battery" }, location);
  expect(consent).toContain("/consent?");
  const back = new URL(await press(browser, "/oauth2/consent", { accept: true }, consent));
  const tokens = await swapCode(back, clientId, verifier);
  const user = await env.AUTH_DB.prepare('SELECT id FROM "user" WHERE email = ?').bind(email).first<{ id: string }>();
  return { ...tokens, browser, clientId, userId: user!.id, orgId: `personal-${user!.id}` };
}

export async function swapCode(back: URL, clientId: string, verifier: string): Promise<Tokens> {
  const response = await requestToken({
    grant_type: "authorization_code",
    code: back.searchParams.get("code")!,
    redirect_uri: CALLBACK,
    client_id: clientId,
    code_verifier: verifier,
  });
  const tokens = await response.json<Tokens>();
  expect(response.ok, JSON.stringify(tokens)).toBe(true);
  return tokens;
}

export async function addMember(orgId: string, userId: string, role: string) {
  await env.AUTH_DB.prepare('INSERT INTO "member" (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}
export const setRole = (orgId: string, userId: string, role: string) =>
  env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE organizationId = ? AND userId = ?').bind(role, orgId, userId).run();
export const removeMember = (orgId: string, userId: string) =>
  env.AUTH_DB.prepare('DELETE FROM "member" WHERE organizationId = ? AND userId = ?').bind(orgId, userId).run();

/** Connects again as the same person, picking this company on the way. */
export async function connectTo(person: SignedIn, orgId: string) {
  const clientId = await registerApp();
  const { location, verifier } = await authorize(person.browser, clientId);
  expect(location).toContain("/select-company?");
  expect(await (await person.browser.fetch(location)).text()).toContain(orgId);
  expect((await person.browser.post("/organization/set-active", { organizationId: orgId })).status).toBe(200);
  const consent = await press(person.browser, "/oauth2/continue", { postLogin: true }, location);
  const back = new URL(await press(person.browser, "/oauth2/consent", { accept: true }, consent));
  return swapCode(back, clientId, verifier);
}

// Every 2026-07-28 request carries the protocol version and client info in _meta
// (there is no initialize handshake), and the Mcp-Method/Mcp-Name headers must match.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0" },
};

/** One MCP request. name is the tool, prompt or resource URI, sent as the Mcp-Name header. */
export function mcp(token: string | null, method: string, params: Record<string, unknown> = {}, name?: string) {
  return http("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
}

/** Runs the work for every item, four at a time: each call crosses the internet to the test database. */
export async function forEachOf<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  for (let at = 0; at < items.length; at += 4) await Promise.all(items.slice(at, at + 4).map(work));
}

export async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const response = await mcp(token, "tools/call", { name, arguments: args }, name);
  expect(response.status).toBe(200);
  const { result } = await response.json<{
    result: { isError?: boolean; content: { text: string }[]; structuredContent?: unknown };
  }>();
  return { isError: result.isError ?? false, text: result.content[0]?.text ?? "", data: result.structuredContent };
}
