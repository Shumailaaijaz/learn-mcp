/**
 * Bulk import of orders from a CSV file. The tool checks only what is true for the whole file,
 * notes the import in Neon and puts the rows on a queue, so it answers at once. Each row is
 * checked later, on its own: one bad row must not stop the good ones.
 */
import { env } from "cloudflare:workers";
import type { Role } from "./companies";
import { forTenant, type Query } from "./db";
import { tenantEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

/** One row is one order of one product, at the price on the row. */
export const COLUMNS = ["order_ref", "order_date", "customer", "product", "quantity", "unit_price"] as const;
/** The file travels through the model's context as text, so it has to stay small. */
export const MOST_ROWS = 500;
export const MOST_BYTES = 100_000; // Also keeps every message under the queue's 128 KB.
export const ROWS_IN_A_MESSAGE = 50;

/** One rule for the tool and the consumer: an import changes many records at once, so it is for admins. */
export const mayImport = (role: Role | null) => role === "admin";

/** Something wrong with the whole file. The message is written for the model. */
export class ImportError extends Error {}

export interface ImportRow {
  /** As a spreadsheet numbers it: the header is row 1. */
  row: number;
  /** In the order of COLUMNS, not checked yet. A different count means the row has too few or too many cells. */
  cells: string[];
}

export interface ImportMessage {
  /** Who it is for. It has no role: whoever handles the message looks that up again. */
  tenant: TenantEnvelope;
  importId: string;
  rows: ImportRow[];
}

/** Reads the file, or says why it can't be imported at all. */
export function readImport(csv: string): ImportRow[] {
  if (new TextEncoder().encode(csv).length > MOST_BYTES) throw new ImportError(`The file is over ${MOST_BYTES / 1000} KB. Split it, repeat the header in each part, and import the parts one by one.`);
  const [header, ...records] = splitCsv(csv.replace(/^\uFEFF/, "")); // Excel starts a file with this invisible mark.
  const names = (header ?? []).map((name) => name.trim().toLowerCase());
  const missing = COLUMNS.filter((column) => !names.includes(column));
  if (missing.length > 0 || names.length !== COLUMNS.length) {
    throw new ImportError(
      `The first row must be a header with exactly these columns, in any order: ${COLUMNS.join(", ")}.${missing.length > 0 ? ` Missing: ${missing.join(", ")}.` : " There is an extra column."} Ask the user what the file's columns mean, and don't guess.`,
    );
  }
  const places = COLUMNS.map((column) => names.indexOf(column));
  const rows = records
    .map((cells, at) => ({ row: at + 2, cells: cells.map((cell) => cell.trim()) }))
    .filter(({ cells }) => cells.some((cell) => cell !== "")) // An empty line is not an order, but it keeps its number.
    .map(({ row, cells }) => ({ row, cells: cells.length === COLUMNS.length ? places.map((place) => cells[place]!) : cells }));
  if (rows.length === 0) throw new ImportError("The file has a header but no rows.");
  if (rows.length > MOST_ROWS) throw new ImportError(`The file has ${rows.length} rows, and one import takes at most ${MOST_ROWS}. Split it, repeat the header in each part, and import the parts one by one.`);
  return rows;
}

/** Splits CSV into rows of cells. A cell in quotes may hold commas, line breaks and "" for one quote. */
function splitCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < csv.length; at++) {
    const char = csv[at]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (csv[at + 1] === '"') cell += csv[++at];
      else quoted = false;
    } else if (char === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += char; // A \r before \n is trimmed off with the other spaces.
  }
  // Without this, one forgotten quote would swallow every row after it.
  if (quoted) throw new ImportError('A cell starts with a quote (") that is never closed. Fix that row and send the file again.');
  if (cell !== "" || row.length > 0) rows.push([...row, cell]);
  return rows;
}

/** Notes the import, then sends its rows. In this order, so a message never arrives before its import exists. */
export async function startImport(tenant: TenantContext, rows: ImportRow[]): Promise<{ importId: string; messages: number }> {
  const importId = crypto.randomUUID();
  await forTenant(tenant, (query) => recordImport(query, tenant.orgId, tenant.userId, importId, rows.length), { write: true });

  const messages: ImportMessage[] = [];
  for (let at = 0; at < rows.length; at += ROWS_IN_A_MESSAGE) {
    messages.push({ tenant: tenantEnvelope(tenant), importId, rows: rows.slice(at, at + ROWS_IN_A_MESSAGE) });
  }
  try {
    await env.ORDER_IMPORTS.sendBatch(messages.map((body) => ({ body })));
  } catch (error) {
    // Closed, so it doesn't look busy for ever, and a message that did get through is dropped.
    await forTenant(tenant, (query) => closeImport(query, tenant.orgId, importId, "failed", "The rows could not be put on the queue.", tenant.userId), { write: true });
    throw error;
  }
  return { importId, messages: messages.length };
}

export const recordImport = (query: Query, orgId: string, userId: string, importId: string, totalRows: number) =>
  query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, $4)", [orgId, importId, userId, totalRows]);

/** Ends an import early. The first reason stays. The import must be this person's own. */
export const closeImport = (query: Query, orgId: string, importId: string, status: "refused" | "failed", reason: string, userId: string) =>
  query("UPDATE imports SET status = $3, reason = $4 WHERE org_id = $1 AND import_id = $2 AND user_id = $5 AND status = 'running'", [orgId, importId, status, reason, userId]);

export interface FailedRows {
  /** The reason without the value from the file, such as: Customer … not found. */
  problem: string;
  rows: number;
  examples: { row: number; reason: string }[];
}

export interface ImportStatus {
  import_id: string;
  status: "running" | "finished" | "refused" | "failed";
  /** Why it stopped early, or null. */
  stopped_because: string | null;
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  /** Rows with no result: still waiting, or never tried when the import stopped early. */
  rows_left: number;
  failures: FailedRows[];
  /** Failed rows of other kinds, when there are too many kinds to list. */
  other_failed_rows: number;
}

const MOST_PROBLEMS = 8;
const EXAMPLES = 3;

/** One import of this person, or their latest. Null when they have none with this ID, whoever else may have it. */
export async function importStatus(query: Query, orgId: string, userId: string, importId?: string): Promise<ImportStatus | null> {
  const [found] = await query<{ import_id: string; status: "running" | "refused" | "failed"; reason: string | null; total_rows: number; done: number; failed: number }>(
    `SELECT i.import_id, i.status, i.reason, i.total_rows, count(r.order_id)::int AS done, count(r.reason)::int AS failed
     FROM (SELECT * FROM imports WHERE org_id = $1 AND user_id = $2 AND ($3::uuid IS NULL OR import_id = $3::uuid) ORDER BY started_at DESC, import_id LIMIT 1) AS i
     LEFT JOIN import_rows r ON r.org_id = i.org_id AND r.import_id = i.import_id
     GROUP BY i.import_id, i.status, i.reason, i.total_rows`,
    [orgId, userId, importId ?? null],
  );
  if (!found) return null;
  // 300 failed rows usually have two or three causes. Rows are grouped by the reason without its
  // quoted value, and the examples show different values first.
  const problems = found.failed === 0 ? [] : await query<FailedRows>(
    `SELECT problem, count(*)::int AS rows, to_json((array_agg(json_build_object('row', row_number, 'reason', reason) ORDER BY turn, row_number))[1:${EXAMPLES}]) AS examples
     FROM (SELECT row_number, reason, regexp_replace(reason, '".*"', '…') AS problem, row_number() OVER (PARTITION BY reason ORDER BY row_number) AS turn
       FROM import_rows WHERE org_id = $1 AND import_id = $2 AND reason IS NOT NULL) AS failed
     GROUP BY problem ORDER BY count(*) DESC, problem LIMIT ${MOST_PROBLEMS}`,
    [orgId, found.import_id],
  );
  const left = found.total_rows - found.done - found.failed;
  return {
    import_id: found.import_id,
    status: found.status === "running" && left === 0 ? "finished" : found.status,
    stopped_because: found.reason,
    total_rows: found.total_rows,
    rows_done: found.done,
    rows_failed: found.failed,
    rows_left: left,
    failures: problems,
    // Read a moment after the count above, so new failures may already be in the list.
    other_failed_rows: Math.max(0, found.failed - problems.reduce((sum, problem) => sum + problem.rows, 0)),
  };
}
