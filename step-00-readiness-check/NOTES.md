# Step 00 — Readiness Check: NOTES

> **Done when:** all seven checks pass and `step-00-done` is tagged and pushed to my fork.

> Stockroom onboarding day: prove I can work safely in the repo before the first ticket.

## 0. Route and environment

- **Route:** Professional Route (Recommended)
- **AI assistants:** Claude Desktop (primary) and ChatGPT (secondary verification)
- **OS / terminal:** Windows, working in VS Code with an Ubuntu WSL terminal (`node`, `npm`, `git` and `npx wrangler` all run inside WSL)
- **Fork:** `Shumailaaijaz/learn-mcp`, cloned locally

## 1. Setup status (verified)

| Item | Status | Evidence |
| --- | --- | --- |
| Fork exists | ✅ | `origin` → `https://github.com/Shumailaaijaz/learn-mcp.git` |
| Cloned locally (GitHub Desktop) | ✅ | `D:\learn-mcp`, branch `main` tracks `origin/main` |
| Upstream remote (for syncing only, never PRs) | ✅ | `upstream` → `https://github.com/panaversity/learn-mcp.git` |
| `.gitignore` protects secrets | ✅ | `.dev.vars`, `.dev.vars.*`, `.env`, `.env.*` ignored; `!.dev.vars.example` allowed |
| Bootcamp skills present in repo | ✅ | `.claude/skills/`: `build-mcp-server`, `build-mcp-app`, `build-mcpb` |
| Claude project with folder + fork + "never commit/push" rule | ✅ | Project "FDE Hackathon - Stockroom MCP" |
| Secondary AI set up for verification | ✅ | ChatGPT used to cross-check answers for checks 3–6 |

## 2. Tool versions

Run inside the Ubuntu WSL terminal, from `/mnt/d/learn-mcp`:

| Tool | Version | Requirement | Pass? |
| --- | --- | --- | --- |
| node | v24.15.0 | v24 or later | ✅ |
| npm | 11.12.1 | any | ✅ |
| git | 2.43.0 | any | ✅ |
| npx wrangler | 4.170.0 | any | ✅ |

## 3. The seven checks

| # | Check | Passed? | What I read |
| --- | --- | --- | --- |
| 1 | Git and GitHub | ✅ Pass — forked, cloned with GitHub Desktop, diffed, committed, tagged `step-00-done` and pushed, all visible on `Shumailaaijaz/learn-mcp` on GitHub | Passed on first try; no gap reading needed |
| 2 | The terminal | ✅ Pass — ran `node --version`, `npm --version`, `git --version`, `npx wrangler --version` in the Ubuntu WSL terminal (versions above); set and read back an environment variable, then confirmed it was gone in a new terminal window because env vars don't carry across sessions | Passed on first try; no gap reading needed |
| 3 | Reading TypeScript | ✅ Pass — read the `checkStock` example and answered all three questions correctly (invalid quantity fails Zod's `.int()` check before any `fetch`; `await` waits for the `fetch` promise to resolve before the next line runs; a 404 response returns `{ ok: false, message: "Stock service answered 404" }` because `res.ok` is false outside 200–299) | Passed on first try; no gap reading needed |
| 4 | HTTP, JSON and APIs | ✅ Pass — ran `curl -i https://api.github.com/repos/panaversity/learn-mcp`, read the `200` status line, the `content-type: application/json` header and `"default_branch": "main"` in the body, and correctly said a missing repo would return `404` | Passed on first try; no gap reading needed |
| 5 | SQL basics | ✅ Pass — worked out the `JOIN`/`WHERE`/`GROUP BY` example by hand: `WHERE o.total > 100` drops order 12 before grouping, so only Karachi Foods remains with `sales = 500` | Passed on first try; no gap reading needed |
| 6 | Keeping secrets safe | ✅ Pass — found the `.dev.vars` / `.env` ignore lines in `.gitignore`, correctly said a Worker reads `NEON_URL` locally from `.dev.vars` and in production from a secret set with `wrangler secret put NEON_URL`, and said the first step after leaking a key is to rotate/revoke it, not just delete the commit | Passed on first try; no gap reading needed |
| 7 | Working with Claude in a Claude project | ✅ Pass — Claude project has the local `learn-mcp` folder and the GitHub fork added, instructions say never to commit or push, a new thread proposed a plan before acting, `/build-mcp-server` answered "remote server over HTTP" without editing files, and GitHub Desktop showed no commit I didn't make myself | Passed on first try; no gap reading needed |

## 4. Rules compliance

- No pull requests opened to upstream `panaversity/learn-mcp`.
- All work, commits, and tags are maintained strictly in my fork, `Shumailaaijaz/learn-mcp`.
- `upstream` remote is used only to sync updates, never to open PRs.

## 5. Code-defense notes (why this matters for Stockroom)

- **Human-in-the-loop git.** Claude never commits or pushes; I review every diff in GitHub Desktop. A person is accountable for every change that reaches GitHub.
- **Fork-only workflow.** All work stays in `Shumailaaijaz/learn-mcp`. `upstream` is used only to pull updates — no PRs to the bootcamp repo.
- **Secrets hygiene.** Local secrets live in `.dev.vars` (git-ignored); production secrets go in via `wrangler secret put <NAME>`. Only `.dev.vars.example` with placeholders is committed. If a key leaks to the public fork: **rotate/revoke first**, then clean history — deleting the commit alone is not enough.
- **Remote MCP deployment model.** Stockroom's server must be reachable by Claude and ChatGPT over the internet → a remote MCP server over HTTP (Cloudflare Workers), not a local stdio server.

## 6. Tag and push (done in GitHub Desktop, not by Claude)

1. **Changes** tab → review the diff of this file.
2. Commit to `main` with the summary `step-00: readiness check`.
3. **History** tab → right-click the commit → **Create Tag…** → `step-00-done`.
4. **Push origin** (sends the commit and the tag to the fork).
