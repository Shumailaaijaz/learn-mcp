/**
 * A deliberately BAD version of create_note, to compare with the one in index.ts.
 * Nothing imports this file, so it is never part of the live server.
 * See tool-design-comparison.md for what is wrong with it.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { saveNote, type NoteTag } from "./notes";

export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "process", // Vague: process what?
    {
      // No title, description or annotations, so the model and the host have to guess.
      inputSchema: z.object({
        data: z.any(), // Accepts anything, so no wrong call is ever caught.
        type: z.string().optional(), // Which types exist? The model can only invent one.
      }),
    },
    async ({ data, type }) => {
      // Crashes on a missing field, and saves whatever tag the model made up.
      await saveNote({ account: data.customer.name, body: data.text, tag: type as NoteTag });
      return { content: [{ type: "text", text: "ok" }] }; // No ID, so nothing can be read or deleted next.
    },
  );
}
