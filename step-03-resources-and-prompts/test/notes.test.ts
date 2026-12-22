/** Calls the notes tools, resources and prompt through /mcp, the way Claude and ChatGPT do. */
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";

// Every 2026-07-28 request carries the protocol version and client info in _meta
// (there is no initialize handshake), and the Mcp-Method/Mcp-Name headers must match.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0" },
};

/** name is the tool name, prompt name or resource URI, sent as the Mcp-Name header. */
function request(method: string, params: Record<string, unknown>, name?: string): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real clients always send Host, and createMcpHandler rejects a request without it.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
}

const post = (...args: Parameters<typeof request>) => exports.default!.fetch(request(...args));

async function send<T>(method: string, params: Record<string, unknown>, name?: string): Promise<T> {
  const res = await post(method, params, name);
  expect(res.status).toBe(200);
  return ((await res.json()) as { result: T }).result;
}

/** For requests that should fail: returns the JSON-RPC error. */
async function sendForError(method: string, params: Record<string, unknown>, name?: string) {
  const res = await post(method, params, name);
  return ((await res.json()) as { error?: { code: number; message: string } }).error;
}

const readResource = (uri: string) =>
  send<{ contents: { uri: string; mimeType: string; text: string }[] }>("resources/read", { uri }, uri);

async function callTool(name: string, args: Record<string, unknown>) {
  const result = await send<{ isError?: boolean; content: { text: string }[]; structuredContent?: unknown }>(
    "tools/call",
    { name, arguments: args },
    name,
  );
  return { isError: result.isError ?? false, text: result.content[0]?.text ?? "", data: result.structuredContent };
}

async function createNote(args: Record<string, unknown>): Promise<string> {
  const { isError, text } = await callTool("create_note", args);
  expect(isError, text).toBe(false);
  return /note_[0-9a-z]{9}_[0-9a-f]{8}/.exec(text)![0];
}

afterEach(() => vi.restoreAllMocks());

const UNKNOWN_ID = "note_000000000_00000000";

describe("notes tools", () => {
  it("offers exactly the four notes tools", async () => {
    const { tools } = await send<{ tools: { name: string }[] }>("tools/list", {});
    expect(tools.map((t) => t.name).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
  });

  it("tells the host which tools only read and which one deletes", async () => {
    const { tools } = await send<{ tools: { name: string; annotations: Record<string, boolean> }[] }>("tools/list", {});
    const hints = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    expect(hints.list_notes).toMatchObject({ readOnlyHint: true });
    expect(hints.get_note).toMatchObject({ readOnlyHint: true });
    expect(hints.create_note).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(hints.delete_note).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  });

  it("returns structured content beside the text", async () => {
    const saved = { account: "Structured Foods", tag: "order", body: "Ordered 20 bags of rice" };
    const note_id = await createNote(saved);
    expect((await callTool("get_note", { note_id })).data).toMatchObject({ note_id, ...saved });
    expect((await callTool("list_notes", { account: "Structured Foods" })).data).toMatchObject({
      notes: [{ note_id, account: "Structured Foods", tag: "order", preview: saved.body }],
      total_matches: 1,
      older_notes_not_searched: false,
    });
    expect((await callTool("delete_note", { note_id })).data).toEqual({
      deleted: true,
      note_id,
      account: "Structured Foods",
    });
  });

  it("returns a readable error, without internal details, when the storage fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("internal detail"));
    const { isError, text } = await callTool("list_notes", {});
    expect(isError).toBe(true);
    expect(text).toContain("Try again");
    expect(text).not.toContain("internal detail");
  });

  it("saves a note in KV and reads it back in full", async () => {
    const body = "Called Ali.\nHe wants a price list on Friday. 👋";
    const id = await createNote({ account: "Karachi Foods", tag: "price_request", body });
    expect(await env.NOTES.get(`note:${id}`)).not.toBeNull();
    const { text } = await callTool("get_note", { note_id: id });
    expect(text).toContain("Account: Karachi Foods");
    expect(text).toContain(body);
  });

  it("filters the list by account and tag", async () => {
    const wanted = await createNote({ account: "Filter Foods", tag: "order", body: "Ordered rice" });
    const otherTag = await createNote({ account: "Filter Foods", tag: "complaint", body: "Late delivery" });
    const otherAccount = await createNote({ account: "Lahore Traders", tag: "order", body: "Ordered tea" });
    const { text } = await callTool("list_notes", { account: "filter foods", tag: "order" });
    expect(text).toContain(wanted);
    expect(text).not.toContain(otherTag);
    expect(text).not.toContain(otherAccount);
  });

  it("lists the newest notes first and respects the limit", async () => {
    const ids: string[] = [];
    for (const body of ["first", "second", "third"]) {
      ids.push(await createNote({ account: "Order Test", body }));
      await new Promise((resolve) => setTimeout(resolve, 5)); // a different millisecond for each note
    }
    const { text } = await callTool("list_notes", { account: "Order Test", limit: 2 });
    expect(text).toContain("Showing 2 of 3");
    expect(text.indexOf(ids[2]!)).toBeGreaterThan(-1);
    expect(text.indexOf(ids[2]!)).toBeLessThan(text.indexOf(ids[1]!));
    expect(text).not.toContain(ids[0]!);
  });

  it("deletes only the chosen note", async () => {
    const keep = await createNote({ account: "Delete Test", body: "keep" });
    const remove = await createNote({ account: "Delete Test", body: "remove" });
    expect((await callTool("delete_note", { note_id: remove })).isError).toBe(false);
    expect((await callTool("get_note", { note_id: remove })).isError).toBe(true);
    expect((await callTool("get_note", { note_id: keep })).isError).toBe(false);
  });

  it("says so when a note does not exist", async () => {
    for (const tool of ["get_note", "delete_note"]) {
      const { isError, text } = await callTool(tool, { note_id: UNKNOWN_ID });
      expect(isError).toBe(true);
      expect(text).toContain("list_notes");
    }
  });

  it("saves the longest note the schema allows, in Urdu or emoji", async () => {
    // KV refuses metadata over 1,024 bytes, and these characters take the most bytes.
    await createNote({ account: "ک".repeat(100), body: "👋".repeat(1000) });
    await createNote({ account: "€".repeat(100), body: '"\\'.repeat(1000) });
  });

  it.each([
    ["create_note", { body: "no account" }],
    ["create_note", { account: "   ", body: "blank account" }],
    ["create_note", { account: "A", body: "x".repeat(2001) }],
    ["create_note", { account: "A", body: "bad tag", tag: "urgent" }],
    ["list_notes", { limit: 51 }],
    ["get_note", { note_id: "the Karachi one" }],
  ])("rejects bad input to %s: %j", async (tool, args) => {
    const { isError, text } = await callTool(tool, args);
    expect(isError).toBe(true);
    // The message must name the field that is wrong, so the model can correct the call.
    expect(text).toMatch(/account|body|tag|limit|note_id/);
  });

  it("keeps 20 notes saved at the same moment apart", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Parallel ${i}`);
    const ids = await Promise.all(accounts.map((account) => createNote({ account, body: `for ${account}` })));
    expect(new Set(ids).size).toBe(20);
    const notes = await Promise.all(ids.map((note_id) => callTool("get_note", { note_id })));
    notes.forEach(({ text }, i) => expect(text).toContain(`for ${accounts[i]}`));
  });
});

describe("notes as resources", () => {
  it("offers one note://{id} template", async () => {
    const { resourceTemplates } = await send<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list", {});
    expect(resourceTemplates.map((t) => t.uriTemplate)).toEqual(["note://{id}"]);
  });

  it("lists a new note and returns the same text as get_note", async () => {
    const id = await createNote({ account: "Resource Foods", tag: "order", body: "Wants 40 bags.\nDeliver Monday." });
    const { resources } = await send<{ resources: { uri: string; title: string }[] }>("resources/list", {});
    const listed = resources.find((r) => r.uri === `note://${id}`);
    expect(listed?.title).toContain("Resource Foods");

    const { contents } = await readResource(listed!.uri);
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: `note://${id}`, mimeType: "text/plain" });
    expect(contents[0]!.text).toBe((await callTool("get_note", { note_id: id })).text);
  });

  it("stops listing and serving a deleted note", async () => {
    const id = await createNote({ account: "Gone Foods", body: "remove me" });
    await callTool("delete_note", { note_id: id });
    const { resources } = await send<{ resources: { uri: string }[] }>("resources/list", {});
    expect(resources.map((r) => r.uri)).not.toContain(`note://${id}`);
    expect((await sendForError("resources/read", { uri: `note://${id}` }, `note://${id}`))?.code).toBe(-32602);
  });

  it.each([`note://${UNKNOWN_ID}`, "note://not-an-id"])("says %s was not found", async (uri) => {
    expect((await sendForError("resources/read", { uri }, uri))?.code).toBe(-32602);
  });

  it("hides internal details when the storage fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("internal detail"));
    const error = await sendForError("resources/list", {});
    expect(error?.message).toContain("Try again");
    expect(error?.message).not.toContain("internal detail");
  });

  it("tells a listening client when a note is created and deleted", async () => {
    // Called directly, so the listener and the changes share one runtime context.
    // Through exports.default they would be separate requests, and this test runner
    // can't read one request's stream after another request has written to it.
    const direct = (...args: Parameters<typeof request>) =>
      worker.fetch(request(...args) as Parameters<typeof worker.fetch>[0], env, createExecutionContext());

    const res = await direct("subscriptions/listen", { notifications: { resourcesListChanged: true } });
    const reader = res.body!.getReader();
    const nextMessage = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await nextMessage()).toContain("notifications/subscriptions/acknowledged");

    const created = await direct("tools/call", { name: "create_note", arguments: { account: "Listen Foods", body: "hello" } }, "create_note");
    const note_id = /note_[0-9a-z]{9}_[0-9a-f]{8}/.exec(await created.text())![0];
    expect(await nextMessage()).toContain("notifications/resources/list_changed");

    await direct("tools/call", { name: "delete_note", arguments: { note_id } }, "delete_note");
    expect(await nextMessage()).toContain("notifications/resources/list_changed");
    await reader.cancel();
  });
});

describe("summarize_notes prompt", () => {
  const getPrompt = async (args?: Record<string, string>) => {
    const params = { name: "summarize_notes", ...(args ? { arguments: args } : {}) };
    const { messages } = await send<{ messages: { role: string; content: { text: string } }[] }>("prompts/get", params, "summarize_notes");
    expect(messages).toHaveLength(1);
    expect(messages[0]!.role).toBe("user");
    return messages[0]!.content.text;
  };

  it("is the only prompt, and its tag is optional", async () => {
    const { prompts } = await send<{ prompts: { name: string; arguments: { name: string; required?: boolean }[] }[] }>("prompts/list", {});
    expect(prompts.map((p) => p.name)).toEqual(["summarize_notes"]);
    expect(prompts[0]!.arguments).toMatchObject([{ name: "tag", required: false }]);
  });

  it("points the model to the notes tools and resources", async () => {
    const text = await getPrompt({ tag: "order" });
    for (const part of ["tagged order", "list_notes", "get_note", "note://{id}"]) expect(text).toContain(part);
  });

  it("covers all notes when the tag is missing or empty", async () => {
    const text = await getPrompt({});
    expect(text).not.toContain("tagged");
    expect(await getPrompt({ tag: "" })).toBe(text);
    expect(await getPrompt()).toBe(text);
  });

  it("rejects a tag that does not exist", async () => {
    const error = await sendForError("prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } }, "summarize_notes");
    expect(error?.code).toBe(-32602);
  });
});
