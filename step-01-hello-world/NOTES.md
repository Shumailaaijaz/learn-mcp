**Live `/mcp` URL:** https://learn-mcp-step-01.shumaila-stockroom.workers.dev/mcp

> **Done when:** step-01 implementation is complete, local tests pass, and `step-01-done` is tagged and pushed to my fork.

# Step 01: Hello World — Notes (Stockroom MCP)

## What this step is

The smallest useful **remote** MCP server for Stockroom: two tools (`greet`, `get_time`), written in TypeScript, served at `/mcp` over **Streamable HTTP** from a **Cloudflare Worker** named `learn-mcp-step-01`. It's the proof Stockroom asked for: their customers can reach our server from Claude and ChatGPT.

Not in this step: auth (Step 04), resources and prompts (Step 03), databases (Steps 05–06), multi-tenancy (Step 07).

## Files

| File | Why it exists |
|---|---|
| `src/index.ts` | Worker entry. Creates the MCP handler once, and a factory that builds a fresh `McpServer` + tools **per request**. |
| `package.json` | Pinned deps (`agents`, `@modelcontextprotocol/server` v2, `zod` 4) and scripts: `dev`, `deploy`, `typecheck`, `test`. |
| `tsconfig.json` | TypeScript 7 used **only to type-check** (`noEmit`); Wrangler bundles. `moduleResolution: bundler`, `isolatedModules`. |
| `wrangler.jsonc` | Worker name, entry point, `compatibility_date` (2026-12-01). No `nodejs_compat` flag: on by default for dates ≥ 2026-08-04. |
| `.dev.vars.example` | Placeholder. Real `.dev.vars` is git-ignored — no secrets in this public fork. |
| `scripts/mcp-call.sh` | Tiny curl helper to send raw MCP requests (useful for debugging without the Inspector). |
| `worker-configuration.d.ts` | **Generated** by `wrangler types` (run via `npm run typecheck`). Not hand-edited. |
| `vitest.config.ts` | Runs tests inside the real Workers runtime (`@cloudflare/vitest-pool-workers`). |
| `test/stateless.test.ts` | Sends 20 concurrent `greet` calls and checks each reply has its own name — proof of no shared state. |

## Tools

| Tool | Input | Output (`structuredContent`) |
|---|---|---|
| `greet` | `name` (required, 1–100 chars) | `{ greeting }` |
| `get_time` | `timezone` (optional IANA name, default `UTC`) | `{ iso, timezone, local }`, where `iso` is an ISO 8601 UTC timestamp |

Each tool returns a short text summary for the model **and** typed `structuredContent` matching its `outputSchema`, for code and later widgets.

## Run, test, deploy (Ubuntu / WSL)

```bash
cd /mnt/d/learn-mcp/step-01-hello-world
npm install
npm run typecheck          # wrangler types && tsc  -> must exit with no errors
npm run dev                # http://localhost:8787/mcp
```

In a second terminal:

```bash
cd /mnt/d/learn-mcp/step-01-hello-world
./scripts/mcp-call.sh tools/list
./scripts/mcp-call.sh tools/call '"name":"greet","arguments":{"name":"Ayesha"}' greet
./scripts/mcp-call.sh tools/call '"name":"get_time","arguments":{"timezone":"Asia/Karachi"}' get_time
./scripts/mcp-call.sh tools/call '"name":"get_time","arguments":{"timezone":"Mars/Base"}' get_time   # expect isError: true
```

MCP Inspector: `npx @modelcontextprotocol/inspector`, transport **Streamable HTTP**, URL `http://localhost:8787/mcp`.

Tests: `npm test` (Vitest in the Workers runtime).

Deploy: `npx wrangler login` then `npm run deploy`. The Worker URL is `https://<worker-name>.<account-subdomain>.workers.dev`, so mine is `learn-mcp-step-01.shumaila-stockroom.workers.dev` (the bare `shumaila-stockroom.workers.dev` is only the account subdomain and doesn't serve anything). Check the live server:

```bash
MCP_URL=https://learn-mcp-step-01.shumaila-stockroom.workers.dev/mcp \
  ./scripts/mcp-call.sh tools/call '"name":"greet","arguments":{"name":"Ayesha"}' greet
```

## Key concepts (in my own words)

- **Host / client / server.** Claude or ChatGPT is the *host*; it runs an MCP *client* that sends JSON-RPC to our *server*.
- **Remote vs local.** stdio servers run on one person's laptop. A remote Streamable HTTP server has a URL, so claude.ai on the web and ChatGPT can use it, and one deploy serves every customer.
- **Tool = name + description + input schema.** The model picks a tool by reading the description, and the schema (from Zod) tells it what arguments to send. The SDK validates arguments *before* my code runs.
- **No handshake (spec 2026-07-28).** No `initialize`, no `Mcp-Session-Id`. Every request carries the protocol version, client capabilities and client info in `params._meta`, and HTTP headers (`Mcp-Method`, `Mcp-Name`) must match the body. I saw this when testing with curl: missing `clientCapabilities` → `-32602`; missing `Mcp-Name` on `tools/call` → `-32020`.

## Code defense (likely judge questions)

**Why build the `McpServer` inside a factory instead of once at module level?**
A Worker isolate handles many requests at once, from many users. A module-level server would be shared state: request data could leak between users, and concurrent calls could interfere. The factory gives each request its own server, so any Worker copy can answer any request, like a normal stateless web service. That's also the foundation for multi-tenancy later: tenant data will come from the request (auth), never from memory.

**Why is the handler itself module-level then?**
It holds no request data, only a reference to the factory and config (route, CORS, allowed hosts). Creating it once avoids rebuilding it on every request.

**Why `createMcpHandler` and not `McpAgent`?**
`McpAgent` is deprecated and tied to Durable Object sessions, which the 2026-07-28 spec removed. The stateless handler matches the spec and scales to zero.

**How are errors handled?**
- Bad arguments (e.g. empty `name`) → rejected by Zod schema validation and returned as `isError: true` with a readable message.
- Unknown timezone → `Intl` throws `RangeError`; I catch it and return `isError: true` telling the model what a valid value looks like, so it can retry. A tool error is something the model can recover from; a 500 isn't.
- Unknown paths → 404; `/` returns a short plain-text banner.

**Why is the server open, with no auth?**
Step 01 is intentionally open (no auth) because it only exposes two harmless tools, `greet` and `get_time`, which touch no data and keep no state. Claude itself warns that anyone with the URL can call it. Authentication (OAuth) and per-tenant isolation come in later steps, before any Stockroom business data is exposed.

**Security notes for this step.**
- No auth yet (this is deliberate for Step 01; Step 04 adds it). Both tools are read-only and touch no data, so there's nothing to leak.
- Tools carry `readOnlyHint: true` and `openWorldHint: false` annotations so clients know they're safe to call.
- Input is bounded (`name` trimmed, 1–100 chars) to keep output predictable.
- `createMcpHandler` validates `Host`/`Origin` by default (localhost + `workers.dev`), which protects against DNS-rebinding from browsers.
- No secrets in the repo: `.dev.vars` is git-ignored; only `.dev.vars.example` is committed.

## Verified locally

- [x] `npm run typecheck` passes (tsc exit 0)
- [x] `tools/list` returns `greet` and `get_time` with schemas + annotations
- [x] `greet` returns a greeting; `get_time` works with and without a timezone
- [x] Bad timezone and empty name return `isError: true` (no crash)
- [x] Vitest concurrency test (20 parallel `greet` calls) passes with `npm test` (2026-12-03)
- [x] Deployed, URL added above; live `greet` call verified with curl (2026-12-02)
- [x] Works in Claude (`claude.png`) and ChatGPT (`chatgpt.png`)
- [x] Tagged `step-01-done` and pushed (2026-12-03)

## Troubleshooting log

- WSL: work from `/mnt/d/learn-mcp/...` (Windows drive D:). If `npm install` is very slow there, that's the Windows-filesystem bridge; it still works.
- `wrangler dev` printing a fetch stack trace on start-up is usually its update/telemetry check failing offline — harmless if you then see `Ready on http://localhost:8787`.

## Reflection

- **What I learned:** Built a minimal remote MCP server with basic tools (`greet`, `get_time`) and deployed it live to Cloudflare Workers.
- **What was hard, and how I got past it:** Cloudflare OAuth authorization through WSL terminal was failing; resolved it by using terminal login flows (`wrangler login`) and completing browser authorization.
- **What I will learn next on my own:** Designing structured tools with input validation and persistent storage in Step 02.
