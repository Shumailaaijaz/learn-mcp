/** The sales tools, called through /mcp as Claude and ChatGPT do, on a real Postgres database. */
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as app from "./client";
import { copyDemoInto, giveOneOrder, ownerSql as sql } from "./database";

let sana: app.SignedIn; // Her company has a copy of the demo sales.
let hamza: app.SignedIn; // His has one order of its own, and nothing else.

beforeAll(async () => {
  [sana, hamza] = await Promise.all([app.connect("Sana"), app.connect("Hamza")]);
  await copyDemoInto(sana.orgId);
  await copyDemoInto(sana.orgId); // The seed must be safe to run again.
  await giveOneOrder(hamza.orgId);
});
afterEach(() => vi.restoreAllMocks());

type Rows = Record<string, string | number | null>[];
async function ask(who: app.SignedIn, question: string, args: Record<string, unknown> = {}) {
  const { isError, text, data } = await app.callTool(who.access_token, "answer_business_question", { question, limit: 50, ...args });
  expect(isError, text).toBe(false);
  return data as { rows: Rows; more_rows: boolean; data_from: string | null; data_to: string | null };
}
const total = (rows: Rows) => rows.reduce((sum, row) => sum + Number(row.revenue), 0);

// Worked out by the script that made the spreadsheet, not by this server's SQL.
const YEAR = 4_378_160;
const NOVEMBER = 352_210;

describe("answer_business_question", () => {
  it("gives the same yearly total whichever way it is grouped", async () => {
    for (const question of ["monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city"]) {
      expect(total((await ask(sana, question)).rows), question).toBe(YEAR);
    }
  });

  it("covers both ends of a period, and says which dates it has", async () => {
    const november = await ask(sana, "monthly_revenue", { from_date: "2026-11-01", to_date: "2026-11-30" });
    expect(november.rows).toMatchObject([{ month: "2026-11", revenue: NOVEMBER }]);
    expect(november.data_from).toBe("2025-12-01");
    const oneDay = await ask(sana, "largest_orders", { from_date: "2025-12-01", to_date: "2025-12-01" });
    expect(oneDay.rows).toEqual([{ order_id: 1001, order_date: "2025-12-01", customer: "Karachi Foods", order_value: 7910 }]);
  });

  it("puts the best customer first, once, in the city they moved to", async () => {
    const { rows } = await ask(sana, "best_customers");
    expect(rows[0]).toMatchObject({ customer: "Karachi Foods", city: "Hyderabad", revenue: 736_735 });
    expect(rows.filter((row) => row.customer === "Karachi Foods")).toHaveLength(1);
  });

  it("counts each order in the city the customer was in that day", async () => {
    // Worked out from the spreadsheet by hand: Karachi Foods moved on 2026-07-13, and
    // Khyber Wholesale on 2026-10-13.
    const { rows } = await ask(sana, "revenue_by_city");
    const city = (name: string) => rows.find((row) => row.city === name)?.revenue;
    expect([city("Karachi"), city("Hyderabad"), city("Peshawar"), city("Islamabad")]).toEqual([918_805, 1_090_815, 271_190, 252_450]);
  });

  it("averages, counts and finds what is missing", async () => {
    const months = (await ask(sana, "average_order_value")).rows;
    expect(months).toHaveLength(12);
    const november = (await ask(sana, "monthly_revenue", { from_date: "2026-11-01" })).rows[0]!;
    expect(months.at(-1)!.average_order_value).toBeCloseTo(NOVEMBER / Number(november.orders), 2);

    const repeat = (await ask(sana, "repeat_customers")).rows;
    expect(repeat.map((row) => row.customer)).not.toContain("Gilgit Organics"); // One order only.
    expect(repeat.reduce((sum, row) => sum + Number(row.orders), 0)).toBe(149);

    expect((await ask(sana, "quiet_customers", { from_date: "2026-05-23" })).rows).toMatchObject([{ customer: "Gilgit Organics" }]);
    expect((await ask(sana, "unsold_products")).rows).toMatchObject([{ product: "Olive Oil 1L", category: "Oils" }]);
  });

  it("says when the limit left rows out", async () => {
    const { rows, more_rows } = await ask(sana, "top_products", { limit: 3 });
    expect([rows.length, more_rows]).toEqual([3, true]);
    expect((await ask(sana, "top_products")).more_rows).toBe(false);
  });

  it.each([
    [{ question: "DROP TABLE orders" }, "question"],
    [{ question: "top_products", from_date: "2026-01-01' OR '1'='1" }, "from_date"],
    [{ question: "top_products", from_date: "2026-02-30" }, "from_date"],
    [{ question: "top_products", from_date: "2026-05-01", to_date: "2026-04-01" }, "from_date"],
    [{ question: "quiet_customers" }, "from_date"],
    [{ question: "top_products", limit: 51 }, "limit"],
  ])("refuses %j and names the field to fix", async (args, field) => {
    const { isError, text } = await app.callTool(sana.access_token, "answer_business_question", args);
    expect(isError).toBe(true);
    expect(text).toContain(field);
  });

  it("gives a readable error, without the address or password, when the database is away", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Each call opens two connections: one to find the company's database, one for its sales.
    const connect = Client.prototype.connect as (this: Client) => Promise<Client>;
    let opened = 0;
    vi.spyOn(Client.prototype, "connect").mockImplementation(function (this: Client) {
      return opened++ === 0 ? connect.call(this) : Promise.reject(new Error("secret host"));
    });
    const { isError, text } = await app.callTool(sana.access_token, "answer_business_question", { question: "top_products" });
    expect(isError).toBe(true);
    expect(text).toContain("Try again");
    expect(text).not.toContain("secret host");
    expect(log).toHaveBeenCalled();
  });

  it("answers 503 when it can't even find out where the company's data is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Client.prototype, "connect").mockImplementation(() => Promise.reject(new Error("secret host")));
    const response = await app.mcp(sana.access_token, "tools/list");
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).toContain("Try again");
    expect(text).not.toContain("secret host");
  });
});

describe("describe_schema", () => {
  it("returns the six tables with their keys, and no customer data", async () => {
    const { text, data } = await app.callTool(sana.access_token, "describe_schema");
    const { tables } = data as { tables: { table: string; your_rows: number; primary_key: string[]; foreign_keys: { columns: string[]; references: string }[] }[] };
    expect(tables.map((t) => [t.table, t.your_rows])).toEqual([["customers", 13], ["customer_past_cities", 2], ["categories", 5], ["products", 14], ["orders", 150], ["order_items", 321]]);
    const items = tables.at(-1)!;
    expect(items.primary_key).toEqual(["org_id", "order_id", "product_id"]);
    expect(items.foreign_keys).toEqual([
      { columns: ["org_id", "order_id"], references: "orders" },
      { columns: ["org_id", "product_id"], references: "products" },
    ]);
    // Every link carries the company, so no row can point at another company's row.
    for (const t of tables) for (const k of [t.primary_key, ...t.foreign_keys.map((f) => f.columns)]) expect(k[0]).toBe("org_id");
    expect(text).not.toContain("Karachi Foods");
  });
});

describe("compare_designs", () => {
  it("shows the anomalies the spreadsheet causes", async () => {
    const { data } = await app.callTool(sana.access_token, "compare_designs", { question: "revenue_by_city" });
    expect(data).toMatchObject({
      question: "revenue_by_city",
      anomalies: {
        rows_with_several_products: 6,
        customers_with_two_cities: [
          { customer: "Karachi Foods", cities: ["Hyderabad", "Karachi"], correct_city: "Hyderabad" },
          { customer: "Khyber Wholesale", cities: ["Islamabad", "Peshawar"], correct_city: "Islamabad" },
        ],
        products_with_two_categories: [{ product: "Green Tea 250g", categories: ["Beverages", "Drinks"], correct_category: "Beverages" }],
        products_missing_from_spreadsheet: ["Olive Oil 1L"],
        customers_lost_if_one_order_is_deleted: ["Gilgit Organics"],
      },
    });
  });

  it("shows a category that only the spreadsheet has", async () => {
    const { data } = await app.callTool(sana.access_token, "compare_designs", { question: "revenue_by_category" });
    const { differences } = data as { differences: { name: string; normalized: number | null }[] };
    expect(differences.find((d) => d.name === "Drinks")).toMatchObject({ normalized: null });
  });
});

describe("one company never sees another's sales", () => {
  it("in any question", async () => {
    const his = await ask(hamza, "best_customers");
    expect(his.rows).toEqual([{ customer: "Hamza Only Shop", city: "Murree", revenue: 30, orders: 1 }]);
    const { tools } = await (await app.mcp(sana.access_token, "tools/list")).json<{ result: { tools: { name: string; inputSchema: { properties: { question?: { enum: string[] } } } }[] } }>().then((r) => r.result);
    const questions = tools.find((t) => t.name === "answer_business_question")!.inputSchema.properties.question!.enum;
    expect(questions).toHaveLength(10);
    const args = { from_date: "2025-12-02" };
    // Both companies at the same time, so a company left on a shared connection would show too.
    for (const question of questions) {
      const [hers, theirs] = await Promise.all([ask(sana, question, args), ask(hamza, question, args)]);
      expect(JSON.stringify(hers.rows), question).not.toMatch(/Hamza|Murree/);
      expect(JSON.stringify(theirs.rows), question).not.toMatch(/Karachi|Rice|Grains|Gilgit/);
    }
  });

  it("in the schema counts or the comparison", async () => {
    const schema = await app.callTool(hamza.access_token, "describe_schema");
    expect((schema.data as { tables: { your_rows: number }[] }).tables.map((t) => t.your_rows)).toEqual([1, 1, 1, 1, 1, 1]);
    for (const question of ["revenue_by_city", "revenue_by_category", "best_customers"]) {
      const { text } = await app.callTool(hamza.access_token, "compare_designs", { question });
      expect(text).not.toMatch(/Karachi|Khyber|Green Tea|Gilgit|Olive/);
    }
  });

  it("even when the caller names another company in the input", async () => {
    const { rows } = await ask(hamza, "monthly_revenue", { org_id: sana.orgId, orgId: sana.orgId });
    expect(total(rows)).toBe(30);
  });
});

describe("the database's own rules", () => {
  const refused = (text: string, params: unknown[]) => sql([text, params]).then(() => "accepted", (error: { code: string }) => error.code);

  it("refuses a link to another company's row", async () => {
    // Order 1002 exists, but it is Sana's.
    expect(await refused("INSERT INTO order_items VALUES ($1, 1002, 1, 1, 10)", [hamza.orgId])).toBe("23503");
  });

  it("refuses bad values and duplicates", async () => {
    expect(await refused("UPDATE order_items SET quantity = 0 WHERE org_id = $1", [hamza.orgId])).toBe("23514");
    expect(await refused("UPDATE products SET price = -1 WHERE org_id = $1", [hamza.orgId])).toBe("23514");
    expect(await refused("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Copy', 'b@shop.example', 'Murree')", [hamza.orgId])).toBe("23505");
  });

  it("keeps old revenue when a catalog price changes", async () => {
    await sql(["UPDATE products SET price = 999 WHERE org_id = $1", [hamza.orgId]]);
    expect(total((await ask(hamza, "monthly_revenue")).rows)).toBe(30);
  });
});

it("marks the tools that write, and warns about the ones that replace or remove", async () => {
  const { result } = await (await app.mcp(sana.access_token, "tools/list")).json<{ result: { tools: { name: string; annotations: object }[] } }>();
  expect(result.tools.map((t) => t.name).sort()).toEqual([
    "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders", "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products", "get_company_settings", "get_import_status", "get_report_status", "get_sales_summary",
    "invite_member", "list_company_members", "list_my_companies", "list_orders", "open_order_form", "remove_member", "search_sales_policy", "start_sales_report", "submit_draft",
    "update_company_playbook", "update_company_settings", "view_draft",
  ]);
  const adds = ["add_to_draft", "approve_report", "bulk_import_orders", "create_order", "invite_member", "start_sales_report", "submit_draft"];
  const replaces = ["add_policy_document", "clear_draft", "remove_member", "update_company_playbook", "update_company_settings"];
  for (const { name, annotations } of result.tools) {
    if (adds.includes(name)) expect(annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    else if (replaces.includes(name)) expect(annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    else expect(annotations, name).toMatchObject({ readOnlyHint: true });
  }
  // Not every app reads a pattern with a Unicode class such as \p{C}, so none may be in a schema.
  expect(JSON.stringify(result.tools)).not.toContain("\\p{");
});
