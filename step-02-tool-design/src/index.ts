/**
 * Stockroom MCP server — Step 02 (Designing Good Tools)
 *
 * Four tools for the short notes a sales rep keeps about customer accounts.
 * The model never sees this code. It chooses and calls a tool only from its
 * name, description and input schema, so those are written for the model.
 *
 * The server is stateless: a new McpServer is built for every request, and the
 * notes live in Workers KV (see notes.ts), never in the Worker's memory.
 */
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { findNotes, NOTE_ID_PATTERN, NOTE_TAGS, readNote, removeNote, saveNote } from "./notes";

const SERVER_INFO = { name: "stockroom-mcp", version: "0.2.0" } as const;

const noteId = z
  .string()
  .regex(NOTE_ID_PATTERN, "note_id must be an ID returned by list_notes or create_note")
  .describe("The note's ID, exactly as list_notes or create_note returned it");

const TAG_MEANINGS =
  "price_request = wants a price or price list; order = about an order; follow_up = something to do later; complaint = a problem; general = anything else";

/** Factory: called once PER REQUEST. Returns a fresh server with its tools. */
function buildServer(): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List or find saved notes about customer accounts, newest first. Use when the user asks what notes they have, or what was noted about a customer. Returns each note's ID, account, tag, date and a short preview, not the full text: use get_note for that. Can filter by account name and tag, but does not search the text of notes.",
      inputSchema: z.object({
        account: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe("Only notes whose account name contains this text, e.g. 'Karachi Foods'. Leave out for all accounts."),
        tag: z.enum(NOTE_TAGS).optional().describe(`Only notes with this tag. ${TAG_MEANINGS}. Leave out for all tags.`),
        limit: z.number().int().min(1).max(50).default(20).describe("The most notes to return, 1 to 50. Defaults to 20."),
      }),
    },
    async ({ account, tag, limit }) => {
      const { notes, totalMatches, olderNotesNotSearched } = await findNotes({ account, tag, limit });
      const lines = notes.map((n) => `${n.id} | ${n.account} | ${n.tag} | ${n.createdAt} | ${n.preview}`);
      const summary =
        totalMatches === 0
          ? "No notes match. A note saved in the last minute may not be listed yet."
          : `Showing ${notes.length} of ${totalMatches} matching notes, newest first.`;
      const warning = olderNotesNotSearched ? ["Only the newest 1,000 notes were searched."] : [];
      return { content: [{ type: "text", text: [summary, ...warning, ...lines].join("\n") }] };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Read the full text of one saved note about a customer account. Use when the user wants the details of a particular note and you have its ID. If you don't have the ID, find it with list_notes.",
      inputSchema: z.object({ note_id: noteId }),
    },
    async ({ note_id }) => {
      const note = await readNote(note_id);
      if (!note) return noteNotFound(note_id);
      return {
        content: [
          {
            type: "text",
            text: `ID: ${note.id}\nAccount: ${note.account}\nTag: ${note.tag}\nCreated: ${note.createdAt}\n\n${note.body}`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new note about a customer account. Use when the user wants to write down, record or remember something about a customer, such as a call, a request or a promise. Every call saves a separate note, and it cannot change an existing one.",
      inputSchema: z.object({
        account: z
          .string()
          .trim()
          .min(1, "account must not be empty")
          .max(100, "account must be at most 100 characters")
          .describe("The customer company the note is about, e.g. 'Karachi Foods'. A contact person's name belongs in body."),
        body: z
          .string()
          .trim()
          .min(1, "body must not be empty")
          .max(2000, "body must be at most 2,000 characters")
          .describe("What to remember, e.g. 'Called Ali. He wants a price list on Friday.'"),
        tag: z.enum(NOTE_TAGS).default("general").describe(`What the note is about. ${TAG_MEANINGS}. Defaults to general.`),
      }),
    },
    async ({ account, body, tag }) => {
      const note = await saveNote({ account, body, tag });
      return {
        content: [{ type: "text", text: `Saved note ${note.id} about ${note.account}, tagged ${note.tag}.` }],
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one saved note about a customer account. Use only when the user asks to delete or remove a note. It cannot be undone. If you don't have the note's ID, find it with list_notes.",
      inputSchema: z.object({ note_id: noteId }),
    },
    async ({ note_id }) => {
      const note = await removeNote(note_id);
      if (!note) return noteNotFound(note_id);
      return { content: [{ type: "text", text: `Deleted note ${note.id} about ${note.account}.` }] };
    },
  );

  return server;
}

function noteNotFound(id: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: `There is no note with the ID ${id}. Use list_notes to find the right ID.` }],
  };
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
      return new Response("Stockroom MCP server (step 02). MCP endpoint: /mcp\n", {
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("Not found\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
