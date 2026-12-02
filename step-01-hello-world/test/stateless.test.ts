/**
 * Proves the server keeps no per-request state: 20 concurrent `greet` calls
 * with different names must each get back their own name.
 *
 * If the McpServer were created once at module level and shared, concurrent
 * requests would share one server (and its transport), so replies could be
 * mixed up or a second connect() could fail while the first is still running.
 */
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Every 2026-07-28 request carries the protocol version and client info in _meta
// (there is no initialize handshake), and the Mcp-Method/Mcp-Name headers must match.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0" },
};

async function callGreet(name: string, id: number): Promise<string> {
  const res = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Calling the Worker directly skips the network, so no Host header is added
      // for us. Real clients always send one, and createMcpHandler rejects a request
      // without it (its DNS-rebinding protection), so we send it like a client would.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name }, _meta: META },
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    id: number;
    result: { structuredContent: { greeting: string } };
  };
  expect(body.id).toBe(id);
  return body.result.structuredContent.greeting;
}

describe("stateless server", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i}`);
    const greetings = await Promise.all(names.map((n, i) => callGreet(n, i + 1)));

    greetings.forEach((greeting, i) => {
      expect(greeting).toBe(`Hello, ${names[i]}! Welcome to Stockroom. 👋`);
    });
  });
});
