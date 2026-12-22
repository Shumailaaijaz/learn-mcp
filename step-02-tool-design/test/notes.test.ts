/** Calls the notes tools through /mcp, the way Claude and ChatGPT do. */
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

// Every 2026-07-28 request carries the protocol version and client info in _meta
// (there is no initialize handshake), and the Mcp-Method/Mcp-Name headers must match.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0" },
};

async function send<T>(method: string, params: Record<string, unknown>, toolName?: string): Promise<T> {
  const res = await exports.default!.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // Real clients always send Host, and createMcpHandler rejects a request without it.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(toolName ? { "mcp-name": toolName } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
  expect(res.status).toBe(200);
  return ((await res.json()) as { result: T }).result;
}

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
