/** Bulk imports. The messages are caught before the queue, to look at exactly what is sent. */
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { COLUMNS, readImport, type ImportMessage } from "../src/imports";
import * as app from "./client";
import { copyDemoInto, ownerSql } from "./database";

const HEADER = COLUMNS.join(",");
const line = (at: number) => `INV-${at},2025-12-05,Karachi Foods,Basmati Rice 5kg,2,1500`;
const file = (rows: number) => [HEADER, ...Array.from({ length: rows }, (_, at) => line(at + 1))].join("\n");
const cells = (csv: string) => readImport(csv).map((row) => row.cells);

describe("reading the file", () => {
  it("takes the columns in any order, with quotes, and numbers rows as a spreadsheet does", () => {
    const csv = '\uFEFFunit_price,Quantity,product,customer,order_date,order_ref\r\n1500,2,"Rice, ""5kg""",Karachi Foods,2025-12-05,INV-1\r\n\r\n1,1,Tea,"Two\nlines",2025-12-06,INV-2\r\n';
    expect(readImport(csv)).toEqual([
      { row: 2, cells: ["INV-1", "2025-12-05", "Karachi Foods", 'Rice, "5kg"', "2", "1500"] },
      { row: 4, cells: ["INV-2", "2025-12-06", "Two\nlines", "Tea", "1", "1"] },
    ]);
  });

  it("lets a bad row through, because only that row should fail", () => {
    expect(cells(`${HEADER}\nINV-1,not a date,,,-5,free\nINV-2,2025-12-05`)).toEqual([["INV-1", "not a date", "", "", "-5", "free"], ["INV-2", "2025-12-05"]]);
  });

  it("refuses a file that is wrong as a whole, and says what to do", () => {
    expect(() => readImport("order_date,customer\n2025-12-05,X")).toThrow("Missing: order_ref, product, quantity, unit_price");
    expect(() => readImport(`${HEADER},notes\n${line(1)},hi`)).toThrow("extra column");
    expect(() => readImport(`${HEADER}\n\n`)).toThrow("no rows");
    expect(() => readImport(`${HEADER}\nINV-1,2025-12-05,"Karachi Foods,Rice,2,1500\n${line(2)}`)).toThrow("never closed");
    expect(() => readImport(file(501))).toThrow("at most 500");
    expect(() => readImport(`${HEADER}\n${"ا".repeat(60_000)}`)).toThrow("over 100 KB"); // Bytes count, not letters.
    expect(readImport(file(500))).toHaveLength(500);
  });
});

describe("bulk_import_orders", () => {
  let farzana: app.SignedIn;
  let gulzar: app.SignedIn; // A member of Farzana's company, not an admin.
  let gulzarThere: app.Tokens;
  beforeAll(async () => {
    [farzana, gulzar] = await Promise.all([app.connect("Farzana"), app.connect("Gulzar")]);
    await copyDemoInto(farzana.orgId);
    await app.addMember(farzana.orgId, gulzar.userId, "member");
    gulzarThere = await app.connectTo(gulzar, farzana.orgId);
  });
  afterEach(() => vi.restoreAllMocks());

  const catchMessages = () => {
    const sent: ImportMessage[] = [];
    const send = vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation((async (batch: Iterable<MessageSendRequest>) => {
      for (const { body } of batch) sent.push(body as ImportMessage);
    }) as unknown as typeof env.ORDER_IMPORTS.sendBatch);
    return { sent, send };
  };
  const importsOf = (orgId: string) => ownerSql(["SELECT import_id, user_id, total_rows, status, reason FROM imports WHERE org_id = $1 ORDER BY started_at", [orgId]]);

  it("notes the import, sends 50 rows a message in the tenant envelope, and saves no order itself", async () => {
    const { sent, send } = catchMessages();
    const { isError, text, data } = await app.callTool(farzana.access_token, "bulk_import_orders", { csv: file(120) });
    expect(isError, text).toBe(false);
    const { import_id } = data as { import_id: string };
    expect(data).toEqual({ import_id, rows_queued: 120 });
    expect(await importsOf(farzana.orgId)).toEqual([{ import_id, user_id: farzana.userId, total_rows: 120, status: "running", reason: null }]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(sent.map((message) => message.rows.length)).toEqual([50, 50, 20]);
    expect(sent.flatMap((message) => message.rows.map(({ row }) => row))).toEqual(Array.from({ length: 120 }, (_, at) => at + 2));
    for (const message of sent) {
      expect(message.importId).toBe(import_id);
      // No role: whoever handles the message must look it up again.
      expect(message.tenant).toEqual({ orgId: farzana.orgId, userId: farzana.userId, requestId: expect.any(String) });
    }
    expect((await app.callTool(farzana.access_token, "list_orders")).data).toMatchObject({ matching_orders: 150 });
  });

  it("refuses a member, and a file that is wrong as a whole, before anything is noted or sent", async () => {
    const { send } = catchMessages();
    const before = await importsOf(farzana.orgId);
    const member = await app.callTool(gulzarThere.access_token, "bulk_import_orders", { csv: file(1) });
    expect(member).toMatchObject({ isError: true, text: expect.stringContaining("403 Forbidden") });
    const wrong = await app.callTool(farzana.access_token, "bulk_import_orders", { csv: "a,b\n1,2" });
    expect(wrong).toMatchObject({ isError: true, text: expect.stringContaining("Nothing was imported. The first row must be a header") });
    expect(send).not.toHaveBeenCalled();
    expect(await importsOf(farzana.orgId)).toEqual(before);
  });

  it("closes the import when the queue does not take the rows", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockRejectedValue(new Error("queue is down"));
    const { isError, text } = await app.callTool(farzana.access_token, "bulk_import_orders", { csv: file(1) });
    expect(isError).toBe(true);
    expect(text).not.toContain("queue is down");
    expect((await importsOf(farzana.orgId)).at(-1)).toMatchObject({ status: "failed", reason: "The rows could not be put on the queue." });
  });
});
