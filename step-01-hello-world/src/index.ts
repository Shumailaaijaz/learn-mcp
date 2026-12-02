/**
 * Stockroom MCP server — Step 01 (Hello World)
 *
 * A minimal, STATELESS remote MCP server on Cloudflare Workers.
 *
 * Two lifetimes to keep straight:
 *   1. Module scope (runs once per Worker isolate): we create the HTTP handler.
 *   2. Per request: the handler calls our factory, which builds a brand-new
 *      McpServer, registers the tools, answers that one request and is discarded.
 *
 * Rule: nothing about a request (user, name, time, results) lives in module scope.
 * Anything that must survive between calls goes in a store (KV, D1, Neon, DO) later.
 */
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const SERVER_INFO = { name: "stockroom-mcp", version: "0.1.0" } as const;

/** Factory: called once PER REQUEST. Returns a fresh server with its tools. */
function buildServer(): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      description:
        "Returns a friendly greeting for the given person. Use when the user asks to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1, "name must not be empty")
          .max(100, "name must be at most 100 characters")
          .describe("The person's name, e.g. 'Ayesha'"),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom. 👋`;
      // Structured content for code and widgets, plus the same as text for the model.
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Returns the current time as an ISO 8601 UTC timestamp, plus a readable local time. Optionally pass an IANA timezone such as 'Asia/Karachi' or 'Europe/London'; defaults to UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("Optional IANA timezone name, e.g. 'Asia/Karachi'. Defaults to 'UTC'."),
      }),
      outputSchema: z.object({
        iso: z.string().describe("Current instant as ISO 8601 in UTC, e.g. 2026-12-02T10:15:00.000Z"),
        timezone: z.string().describe("The timezone used for 'local'"),
        local: z.string().describe("Human-readable time in that timezone"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      // Read the clock inside the handler, per request — never cache it in module scope.
      const now = new Date();
      try {
        // Intl throws a RangeError for an unknown timezone — we turn that into a
        // tool error the model can read and recover from, instead of a 500.
        const local = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
        const iso = now.toISOString();
        return {
          content: [{ type: "text", text: `${iso} (${local} in ${tz})` }],
          structuredContent: { iso, timezone: tz, local },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown timezone "${tz}". Use an IANA name such as "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created ONCE at module level. It holds no request data — only the factory.
const mcpHandler = createMcpHandler(buildServer, { route: "/mcp" });

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    if (pathname === "/") {
      return new Response("Stockroom MCP server (step 01). MCP endpoint: /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("Not found\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
