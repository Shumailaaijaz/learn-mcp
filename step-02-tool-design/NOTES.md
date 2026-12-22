# Step 02 notes: Designing Good Tools

Live server: https://learn-mcp-step-02.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2 · at home 3 · total 5

> **Done when:** step-02 implementation is complete, local tests pass, and `step-02-done` is tagged and pushed to my fork.

## What I built and how to run it

Built stateless tools using Cloudflare Workers KV and MCP safety annotations.

```bash
npm install
npm run typecheck
npm test
npm run dev
npm run deploy
```

## My decisions

1. **Used Cloudflare Workers KV for Shared Storage:** Replaced module memory with Cloudflare Workers KV (`NOTES` binding) because Workers run statelessly across multiple copies. KV ensures note data survives request lifecycles and remains accessible across all instances.
2. **Added Safety Annotations (`destructiveHint` & `readOnlyHint`):** Marked `delete_note` with `destructiveHint: true` so host applications (like Claude) prompt the user before performing irreversible deletions. Marked read tools with `readOnlyHint: true` for safe, unprompted execution.
3. **Granular Toolset & Precise Schemas:** Split note management into 4 distinct tools (`list_notes`, `get_note`, `create_note`, `delete_note`) with specific Zod schemas and clear error messages instead of using one overloaded tool.

## Practice

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D, 11 A, 12 C, 13 D, 14 C, 15 B

## Reflection

- What I learned: Built stateless tools using Cloudflare Workers KV and MCP safety annotations.
- What was hard, and how I got past it: Setting up KV bindings and testing tool selection.
- What I will learn next on my own: Resources and Prompts in Step 03.
