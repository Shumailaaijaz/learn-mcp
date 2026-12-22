/**
 * Where the notes live: a Workers KV namespace, bound to this Worker as NOTES.
 *
 * Why not a variable in this file? Cloudflare runs many copies of a Worker and
 * starts and stops them at any time. A note kept in one copy's memory would be
 * missing from the next copy that answers, and gone when that copy stops.
 */
import { env } from "cloudflare:workers";

/** A fixed list, so the model can't invent "pricing", "price" and "quote" for the same thing. */
export const NOTE_TAGS = ["price_request", "order", "follow_up", "complaint", "general"] as const;
export type NoteTag = (typeof NOTE_TAGS)[number];

/** Checked before any read or delete, so a made-up ID fails with a clear message. */
export const NOTE_ID_PATTERN = /^note_[0-9a-z]{9}_[0-9a-f]{8}$/;

export interface Note {
  id: string;
  account: string;
  tag: NoteTag;
  body: string;
  createdAt: string;
}

/** The short version shown in lists. The full text is read only when it is needed. */
export interface NoteSummary {
  id: string;
  account: string;
  tag: NoteTag;
  preview: string;
  createdAt: string;
}

type NoteMetadata = Omit<NoteSummary, "id">;

const KEY_PREFIX = "note:";
const PREVIEW_CHARACTERS = 80;
/** The most keys KV returns from one list call. */
const MAX_KEYS_PER_LIST = 1000;

/**
 * KV lists keys in alphabetical order. The ID starts with a number that gets
 * smaller as time passes, so the newest notes come first in every list.
 */
function newNoteId(now: number): string {
  const newestFirst = (9_999_999_999_999 - now).toString(36).padStart(9, "0");
  return `note_${newestFirst}_${crypto.randomUUID().slice(0, 8)}`;
}

/** Turns line breaks and other control characters into single spaces. */
function oneLine(text: string): string {
  return text.replace(/[\p{Cc}\s]+/gu, " ").trim();
}

export async function saveNote(input: { account: string; tag: NoteTag; body: string }): Promise<Note> {
  const now = new Date();
  const note: Note = {
    id: newNoteId(now.getTime()),
    account: oneLine(input.account),
    tag: input.tag,
    body: input.body,
    createdAt: now.toISOString(),
  };
  // KV returns metadata with every key it lists, so list_notes needs one call
  // instead of one read per note. Metadata is limited to 1,024 bytes, which is
  // why it holds a preview and not the whole body.
  const metadata: NoteMetadata = {
    account: note.account,
    tag: note.tag,
    // Array.from splits by character, so an emoji is never cut in half.
    preview: Array.from(oneLine(note.body)).slice(0, PREVIEW_CHARACTERS).join(""),
    createdAt: note.createdAt,
  };
  await env.NOTES.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata });
  return note;
}

export async function readNote(id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(KEY_PREFIX + id, "json");
}

/** Returns the deleted note, or null if there was none. KV itself doesn't say which. */
export async function removeNote(id: string): Promise<Note | null> {
  const note = await readNote(id);
  if (note) await env.NOTES.delete(KEY_PREFIX + id);
  return note;
}

export async function findNotes(filter: {
  account?: string | undefined;
  tag?: NoteTag | undefined;
  limit: number;
}): Promise<{ notes: NoteSummary[]; totalMatches: number; olderNotesNotSearched: boolean }> {
  const page = await env.NOTES.list<NoteMetadata>({ prefix: KEY_PREFIX, limit: MAX_KEYS_PER_LIST });
  const account = filter.account?.toLowerCase();

  const matches: NoteSummary[] = [];
  for (const { name, metadata } of page.keys) {
    if (!metadata) continue;
    if (account && !metadata.account.toLowerCase().includes(account)) continue;
    if (filter.tag && metadata.tag !== filter.tag) continue;
    matches.push({ id: name.slice(KEY_PREFIX.length), ...metadata });
  }
  return {
    notes: matches.slice(0, filter.limit),
    totalMatches: matches.length,
    olderNotesNotSearched: !page.list_complete,
  };
}
