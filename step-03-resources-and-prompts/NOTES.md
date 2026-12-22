# Step 03 notes: Resources and Prompts

Live server: https://learn-mcp-step-03.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 4 · at home 0 · total 4

## What I built and how to run it

**From step 2 (copied, not new):** the four notes tools, `list_notes`, `get_note`, `create_note` and `delete_note`.

**New in step 3:**

- Every note is also a resource, at its own address `note://{id}`.
- One prompt, `summarize_notes`, with an optional tag.
- `create_note` and `delete_note` now also tell listening clients that the list of notes changed.
- Its own KV namespace, `learn-mcp-step-03-notes`, so step 2 keeps its own notes.

```bash
npm install
npm run typecheck
npm test
npm run dev        # prints the local address, for example http://localhost:5173
npm run deploy
```

## My decisions

**`get_note` tool ko resource ke saath kyun rakha:** Tamam AI clients mein MCP resources ki support alag hoti hai, is liye `get_note` tool ko saath rakha taakay model kisi bhi client par dynamically note text fetch kar sake.

## Tool, resource or prompt?

| Feature | Built in | Primitive | Who picks it | Why |
| --- | --- | --- | --- | --- |
| `list_notes` | Step 2 | Tool | The model | It takes filters (account, tag, limit) that the model chooses from the question |
| `get_note` | Step 2 | Tool | The model | The model needs the full text in the middle of a task. It also works in clients that don't show resources |
| `create_note` | Step 2 | Tool | The model | It changes data, and only a tool may do that |
| `delete_note` | Step 2 | Tool | The model | It changes data, and `destructiveHint` lets the host ask the user first |
| `note://{id}` | Step 3 | Resource | The user or the host app | Read-only data at a fixed address, which a rep attaches to a chat on purpose |
| `summarize_notes` | Step 3 | Prompt | The user | A request people repeat, picked from a menu |

**Should anything move?** Nothing now. `get_note` and `note://{id}` return the same text on purpose, because not every client shows resources. `summarize_notes` is the one that should move later: it is a procedure, so it fits a skill better (step 10).

## Telling clients the list changed

`create_note` and `delete_note` call `mcpHandler.notify.resourcesChanged()`. The message only reaches clients that hold a `subscriptions/listen` stream open on the same handler. Cloudflare runs many copies of the Worker, and each copy knows only its own streams. That is fine here: a client that misses the message sees the new list the next time it asks, and no data is lost. KV lists can also be up to a minute behind.

To watch it locally, start `npm run dev`, then use two terminals (Git Bash), with the port `npm run dev` printed:

```bash
# Terminal 1: stays open and prints each message
MCP_URL=http://localhost:5173/mcp bash scripts/mcp-call.sh subscriptions/listen '"notifications":{"resourcesListChanged":true}'

# Terminal 2: create a note while terminal 1 is open
MCP_URL=http://localhost:5173/mcp bash scripts/mcp-call.sh tools/call '"name":"create_note","arguments":{"account":"Karachi Foods","body":"Called Ali."}' create_note
```

## Why MCP prompts are rarely used today, and how a skill differs

A prompt waits for a person to find it in a menu, and clients show prompts differently or not at all, so many people never see one.

| | Prompt | Skill over MCP (step 10) |
| --- | --- | --- |
| Who picks it | The user, from a menu | The model, when the task matches the skill's description |
| When it loads | When the user runs it | Only when the task needs it |
| Across clients | Depends on each client's menu | Built on resources the model can load itself, so it needs no menu. Client support is still rolling out |

## How each client shows them

- **Claude (claude.ai), 22 December 2026:** the prompt can be picked and asks for the optional tag. Claude adds it to the chat as a text attachment (`summarize_notes_text`), then calls `list_notes` and writes the summary (`claude.png`).
  The + menu lists the prompt ("Summarize my notes") but has no option to attach a note, although the live server returns the note in `resources/list`. So the resource is shown in the MCP Inspector instead.
- **MCP Inspector:** the Resources tab lists the note and opens its text at its `note://` address (`inspector-resource.png`). The Prompts tab returns the full `summarize_notes` message (`inspector-prompt.png`).
- **ChatGPT, 22 December 2026:** the tools work. `list_notes` listed the notes saved from both Claude and ChatGPT (`chatgpt.png`). The plugin has to be picked with `@` first: without it, ChatGPT saved the note to its own memory and never called this server. I found no option for the "Summarize my notes" prompt. The `@` menu only let me pick the connector itself, so the prompt and the resource are shown in the MCP Inspector instead.

## Practice

Not answered yet.

## Reflection

- What I learned: Mastered the 3 MCP primitives and their control models: AI models pick Tools, users select Prompts from menus, and host apps/users attach read-only Resources (`note://{id}`).
- What was hard, and how I got past it: ChatGPT initially saved notes into its own conversation memory instead of reading through the connector; resolved it by explicitly selecting the connector using `@` and testing with clean sessions. I faced problem in Claude also, never found option of note attach, Claude help me.
- What I will learn next on my own: Adding authentication and database persistence using Better Auth and Cloudflare D1 in Step 04.
