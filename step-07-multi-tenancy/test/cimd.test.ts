/** How Claude and ChatGPT say who they are, and what our fetcher refuses to visit. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadata, isTrustedClientUrl } from "../src/cimd-fetch";
import { authorize, Browser } from "./client";

afterEach(() => vi.restoreAllMocks());

describe("Client ID Metadata Documents", () => {
  const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
  // Built inside the call, because workerd ties a response to the request that made it.
  const answer = (make: () => Response) => vi.spyOn(globalThis, "fetch").mockImplementation(async () => make());

  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    const fetched = answer(() => new Response(null, { status, headers: { location: "https://evil.example/" } }));
    await expect(fetchClientMetadata(CLAUDE, { redirect: "error" })).rejects.toThrow("must not redirect");
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("lets 304 Not Modified through", async () => {
    answer(() => new Response(null, { status: 304 }));
    expect((await fetchClientMetadata(CLAUDE, { headers: { "if-none-match": '"1"' } })).status).toBe(304);
  });

  it.each([
    "http://claude.ai/x",
    "https://claude.ai.evil.example/x",
    "https://claude.ai:8443/x",
    "https://127.0.0.1/x",
    "https://evil.example/x",
  ])("never visits %s", async (address) => {
    const fetched = answer(() => new Response("{}"));
    expect(isTrustedClientUrl(address)).toBe(false);
    await expect(fetchClientMetadata(address)).rejects.toThrow("trusted list");
    expect(fetched).not.toHaveBeenCalled();
  });

  it("accepts Claude by its document, without registering first", async () => {
    const callback = "https://claude.ai/api/mcp/auth_callback";
    answer(() =>
      Response.json({
        client_id: CLAUDE,
        client_name: "Claude",
        client_uri: "https://claude.ai",
        redirect_uris: [callback],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    );
    const { location } = await authorize(new Browser(), CLAUDE, { redirect_uri: callback });
    expect(location).toContain("/sign-in?");
  });
});
