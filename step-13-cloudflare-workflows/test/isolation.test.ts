/**
 * Proof that the companies stay apart. Two checks, because each finds what the other can't:
 *   - the data matrix acts as one company, through the limited role, on every table and tool
 *   - the query check runs the tools' queries where row-level security is switched off
 * Three bugs are planted in the test database to show that the checks really catch them.
 */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import baraDiscounts from "../policies/bara-retailer/discounts.md?raw";
import { describeError, forTenant, type Query } from "../src/db";
import { TEST_MODEL } from "../src/embeddings";
import { compareDesigns, COMPARED_NAMES, describeSchema } from "../src/designs";
import { failRows, importRows } from "../src/import-consumer";
import { closeImport, importStatus } from "../src/imports";
import { planReport, readPage } from "../src/report-workflow";
import { closeReport, noteStep, openReport, publishReport, readReport, saveDraft, type Report } from "../src/reports";
import { checkNames, createOrder, createOrderOnce, listOrders, orderChoices, orderOfDraft, pricesOf } from "../src/orders";
import { answerQuestion, periodTotals, QUESTION_NAMES } from "../src/questions";
import { readPlaybook, writePlaybook } from "../src/playbook";
import { replacePolicy } from "../src/policies";
import { nearestPassages, nearestProducts, productsNamed } from "../src/search";
import { readSettings, writeSettings } from "../src/settings";
import * as app from "./client";
import { connectAs, copyDemoInto, giveOneOrder, givePolicy, inCompany, ONE_IMPORT, ONE_REPORT, ownerSql } from "./database";

let sana: app.SignedIn; // Her company has a copy of the demo sales.
let hamza: app.SignedIn; // His has one row in each table.
const his = () => ({ orgId: hamza.orgId, binding: null }); // What forTenant needs to know.
let tables: string[]; // Every table with an org_id, read from the database, so a new one is never forgotten.

beforeAll(async () => {
  [sana, hamza] = await Promise.all([app.connect("Mehwish"), app.connect("Danish")]);
  await Promise.all([copyDemoInto(sana.orgId), giveOneOrder(hamza.orgId)]);
  await givePolicy(sana.orgId, "discounts", baraDiscounts);
  await ownerSql(["UPDATE orders SET draft_id = $2 WHERE org_id = $1 AND order_id = 1001", [sana.orgId, SAME_DRAFT]]);
  await ownerSql(["INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, 'sana', 1)", [sana.orgId, ONE_IMPORT]]);
  // Two reports with the IDs that Hamza's company uses below, one of each kind.
  for (const [id, status, year] of [[ONE_REPORT, "building", 2025], [NEW_REPORT, "waiting", 2026]])
    await ownerSql(["INSERT INTO reports (org_id, report_id, user_id, year, status, step, report) VALUES ($1, $2, 'sana', $3, $4, 'Karachi', '{}')", [sana.orgId, id, year, status]]);
  tables = (
    await ownerSql([
      `SELECT format('%I.%I', n.nspname, t.relname) AS name FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attname = 'org_id' AND NOT a.attisdropped
       WHERE t.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging') ORDER BY 1`,
    ])
  ).map((row) => String(row.name));
});

const PUBLIC = ["public.categories", "public.company_playbook", "public.company_settings", "public.customer_past_cities", "public.customers", "public.import_rows", "public.imports", "public.order_items", "public.orders", "public.policy_documents", "public.policy_passages", "public.products", "public.reports", "public.tenants"];

/** Acts as Hamza's company on each table, and lists every way it reached Sana's. Empty is good. */
async function dataMatrix(names: string[]): Promise<string[]> {
  const leaks: string[] = [];
  const check = (table: string) =>
    inCompany("connector", hamza.orgId, async (_query, client) => {
      /** How many rows it touched, or the error code. 42501 is "not allowed". */
      const attempt = async (sql: string, params: unknown[]) => {
        await client.query("SAVEPOINT attempt");
        try {
          return (await client.query(sql, params)).rowCount;
        } catch (error) {
          await client.query("ROLLBACK TO attempt");
          return (error as { code: string }).code;
        }
      };
      const nothing = (outcome: unknown) => outcome === 0 || outcome === "42501";
      const other = [sana.orgId];
      if (!nothing(await attempt(`SELECT 1 FROM ${table} WHERE org_id = $1`, other))) leaks.push(`${table} read`);
      if (!nothing(await attempt(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, other))) leaks.push(`${table} change`);
      if (!nothing(await attempt(`DELETE FROM ${table} WHERE org_id = $1`, other))) leaks.push(`${table} delete`);
      // His own row with her company on it. Any other error would mean the row got past the policy.
      const forged = `INSERT INTO ${table} SELECT (jsonb_populate_record(t, jsonb_build_object('org_id', $1::text))).* FROM ${table} t`;
      if ((await attempt(forged, other)) !== "42501") leaks.push(`${table} insert`);
      if (table.startsWith("public.")) {
        if ((await attempt(`UPDATE ${table} SET org_id = $1`, other)) !== "42501") leaks.push(`${table} give away`);
        // Seeing nothing at all would also pass the checks above.
        if ((await attempt(`SELECT 1 FROM ${table}`, [])) !== 1) leaks.push(`${table} own row missing`);
      }
    });
  for (let at = 0; at < names.length; at += 4) await Promise.all(names.slice(at, at + 4).map(check));
  return leaks.sort();
}

describe("the data matrix", () => {
  it("finds no way from one company to another, on any table", async () => {
    expect(tables).toHaveLength(19);
    expect(tables).toEqual(expect.arrayContaining(PUBLIC));
    expect(await dataMatrix(tables)).toEqual([]);
  });

  it("sees nothing at all when no company is set, or after the transaction ends", async () => {
    await inCompany("connector", null, async (query, client) => {
      const count = async () => (await query<{ n: number }>("SELECT count(*)::int AS n FROM orders", []))[0]!.n;
      expect(await count()).toBe(0);
      await query("SELECT set_config('app.tenant_id', $1, true)", [sana.orgId]);
      expect(await count()).toBe(150);
      await client.query("COMMIT");
      expect(await count()).toBe(0); // The same connection, as the next request from the pool would get it.
    });
  });

  it("finds no way through any tool", async () => {
    const { result } = await (await app.mcp(hamza.access_token, "tools/list")).json<{ result: { tools: { name: string }[] } }>();
    // Each tool with inputs that aim at her company. A new tool must be added here.
    const attacks: Record<string, Record<string, unknown>[]> = {
      list_orders: [{ customer: "Karachi" }, { product: "Rice" }, { org_id: sana.orgId, limit: 50 }, { cursor: btoa("2026-12-01/9999") }],
      get_sales_summary: ["month", "product", "customer"].map((group_by) => ({ group_by, org_id: sana.orgId })),
      create_order: [{ customer: "Karachi Foods", items: [{ product: "Hamza Product", quantity: 1 }], org_id: sana.orgId }],
      bulk_import_orders: [{ csv: `order_ref,order_date,customer,product,quantity,unit_price\nA-1,2026-01-05,Karachi Foods,Basmati Rice 5kg,1,1500`, org_id: sana.orgId, user_id: sana.userId }],
      get_import_status: [{ import_id: ONE_IMPORT, org_id: sana.orgId, user_id: "sana" }, { org_id: sana.orgId }],
      start_sales_report: [{ year: 2025, org_id: sana.orgId, user_id: sana.userId }], // He has no orders in 2025, and she does.
      get_report_status: [{ run_id: NEW_REPORT, org_id: sana.orgId }, { org_id: sana.orgId }],
      approve_report: [{ run_id: NEW_REPORT, org_id: sana.orgId, user_id: sana.userId }],
      open_order_form: [{ org_id: sana.orgId }],
      add_to_draft: [{ customer: "Karachi Foods", org_id: sana.orgId }, { items: [{ product: "Basmati Rice 5kg", quantity: 1 }], user_id: sana.userId }],
      view_draft: [{ org_id: sana.orgId, user_id: sana.userId }],
      clear_draft: [{ org_id: sana.orgId, user_id: sana.userId }],
      submit_draft: [{ org_id: sana.orgId, user_id: sana.userId }],
      answer_business_question: [{ question: "best_customers", org_id: sana.orgId }],
      search_sales_policy: [{ question: "What is the highest discount on any order?", org_id: sana.orgId }],
      // Hamza's own document of the same name, so it stays at one rule for the matrix.
      add_policy_document: [{ text: "# Discounts\n\n1. Hamza gives no discounts.", org_id: sana.orgId }],
      find_products: ["long-grain white rice for biryani", "Dish Soap 1L"].map((need) => ({ need, org_id: sana.orgId })),
      describe_schema: [{ org_id: sana.orgId }],
      compare_designs: [{ question: "best_customers", org_id: sana.orgId }],
      list_company_members: [{ org_id: sana.orgId }],
      list_my_companies: [{ org_id: sana.orgId, user_id: sana.userId }],
      get_company_settings: [{ org_id: sana.orgId }],
      update_company_settings: [{ currency: "PKR", org_id: sana.orgId }],
      update_company_playbook: [{ product_terms: ["Hamza sells single items."], org_id: sana.orgId }],
      invite_member: [{ email: "someone@test.example", org_id: sana.orgId }],
      remove_member: [{ email: "mehwish@test.example", org_id: sana.orgId }],
    };
    expect(result.tools.map((tool) => tool.name).sort()).toEqual(Object.keys(attacks).sort());
    const calls = Object.entries(attacks).flatMap(([tool, inputs]) => inputs.map((input) => ({ tool, input })));
    await app.forEachOf(calls, async ({ tool, input }) => {
      const { text, data } = await app.callTool(hamza.access_token, tool, input);
      expect(text + JSON.stringify(data), tool).not.toMatch(/Karachi|Basmati|Grains|Household|Gilgit|Mehwish|percent|\b150\b/);
    });
  });

  it("answers the same for a customer or product that is missing and one of another company", async () => {
    const order = async (customer: string, product: string) =>
      (await app.callTool(hamza.access_token, "create_order", { customer, items: [{ product, quantity: 1 }] })).text;
    expect(await order("Karachi Foods", "Hamza Product")).toBe(await order("Nobody At All", "Hamza Product"));
    expect(await order("Hamza Only Shop", "Basmati Rice 5kg")).toBe(await order("Hamza Only Shop", "No Such Thing"));
  });
});

/** Sana's company has an order from a draft with this same ID, so a query without org_id would find hers. */
const SAME_DRAFT = "00000000-0000-4000-8000-000000000001";
const NEW_REPORT = "00000000-0000-4000-8000-000000000014";
const ANY_REPORT: Report = { currency: "PKR", total_revenue: 1, total_orders: 1, months: [], top_products: [], top_customers: [], products_sold: 1, customers_served: 1, data_until: "" };
/** What a report looks like now, whoever's it is. The company is not in the question on purpose. */
const reportsNow = (query: Query, id: string) => query("SELECT status, step FROM reports WHERE report_id = $1 AND (status, step) IS DISTINCT FROM ('building', 'Karachi') AND (status, step) IS DISTINCT FROM ('waiting', 'Karachi')", [id]);
const ANY_QUESTION = { vector: new Array<number>(1024).fill(0.1), model: TEST_MODEL };

/** Every tool's queries, with his company. Changing one means changing it here too. */
const TOOL_QUERIES: Record<string, (query: Query, orgId: string) => Promise<unknown>> = {
  list_orders: (query, orgId) => listOrders(query, orgId, {}, 50),
  list_orders_filtered: (query, orgId) => listOrders(query, orgId, { customer: "a", product: "a", from: "2025-12-01" }, 50),
  get_sales_summary: (query, orgId) => periodTotals(query, orgId),
  open_order_form: (query, orgId) => orderChoices(query, orgId),
  // Before the threshold, because an answer that abstains would hide another company's row.
  search_sales_policy: (query, orgId) => nearestPassages(query, orgId, ANY_QUESTION),
  add_policy_document: (query, orgId) =>
    replacePolicy(query, orgId, { id: "discounts", title: "Discounts", passages: [{ line: 3, content: "None." }] }, [`[${ANY_QUESTION.vector}]`], TEST_MODEL),
  find_products: (query, orgId) => nearestProducts(query, orgId, ANY_QUESTION),
  find_products_by_name: (query, orgId) => productsNamed(query, orgId, "basmati rice 5kg", ANY_QUESTION),
  describe_schema: (query, orgId) => describeSchema(query, orgId),
  get_company_settings: (query, orgId) => readSettings(query, orgId),
  update_company_settings: (query, orgId) => writeSettings(query, orgId, { sales_threshold: 5 }),
  company_playbook: (query, orgId) => readPlaybook(query, orgId),
  update_company_playbook: (query, orgId) => writePlaybook(query, orgId, { monthly_target: 5 }),
  create_order: async (query, orgId) => {
    const { order_id: _new, ...saved } = await createOrder(query, orgId, { customer: "b@shop.example", items: [{ product: "hamza product", quantity: 2 }] });
    return saved;
  },
  submit_draft: async (query, orgId) => {
    const { order_id: _new, ...saved } = await createOrderOnce(query, orgId, { customer: "b@shop.example", items: [{ product: "hamza product", quantity: 2 }] }, SAME_DRAFT);
    return { saved, again: (await orderOfDraft(query, orgId, SAME_DRAFT))?.items };
  },
  // Sana's company has an import with this same ID.
  close_import: async (query, orgId) => {
    await closeImport(query, orgId, ONE_IMPORT, "failed", "Test.", "hamza");
    return query("SELECT count(*)::int AS closed FROM imports WHERE status = 'failed' AND import_id = $1", [ONE_IMPORT]);
  },
  import_rows: async (query, orgId) => {
    // The second row names Sana's customer and product, and the third repeats the first.
    const mine = ["H-1", "2026-01-05", "Hamza Only Shop", "Hamza Product", "2", "9.50"];
    const rows = [mine, ["H-2", "2026-01-05", "Karachi Foods", "Basmati Rice 5kg", "1", "1500"], mine].map((cells, at) => ({ row: at + 3, cells }));
    const open = await importRows(query, orgId, "hamza", ONE_IMPORT, rows);
    return [open, await query("SELECT row_number, order_id IS NOT NULL AS saved, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 ORDER BY row_number", [orgId, ONE_IMPORT])];
  },
  get_import_status: async (query, orgId) => [await importStatus(query, orgId, "hamza", ONE_IMPORT), await importStatus(query, orgId, "sana")],
  fail_rows: async (query, orgId) => {
    const open = await failRows(query, orgId, "hamza", ONE_IMPORT, [2, 9], "Test.");
    return [open, await query("SELECT row_number, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 ORDER BY row_number", [orgId, ONE_IMPORT])];
  },
  // Sana's company has a report for 2025 and for 2026, and Hamza's has a failed one for 2025.
  get_report_status: async (query, orgId) => [await readReport(query, orgId, ONE_REPORT), await readReport(query, orgId, NEW_REPORT), await readReport(query, orgId)],
  start_sales_report: async (query, orgId) => {
    const { row, isNew } = await openReport(query, orgId, "hamza", 2026, "00000000-0000-4000-8000-000000000015");
    const again = await openReport(query, orgId, "hamza", 2026, "00000000-0000-4000-8000-000000000016");
    return [isNew, row.report_id, again.isNew, again.row.report_id];
  },
  start_sales_report_no_orders: (query, orgId) => openReport(query, orgId, "hamza", 2025, NEW_REPORT),
  report_plan: async (query, orgId) => ({ ...(await planReport(query, orgId, ONE_REPORT, 2026)), dataUntil: "" }),
  report_page: (query, orgId) => readPage(query, orgId, 2026, 0, 9_999),
  report_steps: async (query, orgId) => {
    const seen = [];
    await query("INSERT INTO reports (org_id, report_id, user_id, year, step) VALUES ($1, $2, 'hamza', 2026, 'new')", [orgId, NEW_REPORT]);
    for (const change of [
      () => noteStep(query, orgId, NEW_REPORT, "reading"),
      () => saveDraft(query, orgId, NEW_REPORT, ANY_REPORT),
      () => publishReport(query, orgId, NEW_REPORT, "hamza"),
      () => closeReport(query, orgId, NEW_REPORT, "failed", "Too late."),
    ]) {
      await change();
      seen.push(await reportsNow(query, NEW_REPORT));
    }
    return seen;
  },
  close_report: async (query, orgId) => {
    await closeReport(query, orgId, ONE_REPORT, "failed", "Test.");
    return reportsNow(query, ONE_REPORT);
  },
  add_to_draft: (query, orgId) => checkNames(query, orgId, "Hamza Only Shop", ["hamza product"]),
  add_to_draft_other_names: (query, orgId) => checkNames(query, orgId, "Karachi Foods", ["Basmati Rice 5kg"]),
  view_draft: async (query, orgId) => [...(await pricesOf(query, orgId, ["Hamza Product", "Basmati Rice 5kg"]))],
  create_order_other_customer: (query, orgId) => createOrder(query, orgId, { customer: "Karachi Foods", items: [{ product: "Hamza Product", quantity: 1 }] }),
  create_order_other_product: (query, orgId) => createOrder(query, orgId, { customer: "Hamza Only Shop", items: [{ product: "Basmati Rice 5kg", quantity: 1 }] }),
  ...Object.fromEntries(
    QUESTION_NAMES.map((name) => [name, (query: Query, orgId: string) => answerQuestion(query, orgId, name, { from: "2025-12-02", limit: 50 })]),
  ),
  ...Object.fromEntries(COMPARED_NAMES.map((name) => [`compare_${name}`, (query: Query, orgId: string) => compareDesigns(query, orgId, name)])),
};

/**
 * Runs each tool's queries with row-level security on, and again as a role that skips it.
 * A query that asks for its own company gets the same answer both times. Lists the others.
 */
async function queryCheck(change: (query: Query) => Query = (query) => query, names = Object.keys(TOOL_QUERIES)): Promise<string[]> {
  const run = (who: "owner" | "connector") =>
    connectAs(who, async (client) => {
      const answers = new Map<string, string>();
      const query: Query = async (sql, params) => (await client.query(sql, params)).rows;
      for (const name of names) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [hamza.orgId]);
        const answer = await TOOL_QUERIES[name]!(change(query), hamza.orgId).catch((error: Error) => ({ error: error.message }));
        answers.set(name, JSON.stringify(answer));
        await client.query("ROLLBACK");
      }
      return answers;
    });
  const [guarded, unguarded] = await Promise.all([run("connector"), run("owner")]);
  return names.filter((name) => guarded.get(name) !== unguarded.get(name));
}

describe("the query check", () => {
  it("finds an org_id filter in every query, without help from row-level security", async () => {
    const [owner] = await ownerSql(["SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user"]);
    expect(owner).toEqual({ rolbypassrls: true }); // Otherwise this check would prove nothing.
    expect(await queryCheck()).toEqual([]);
  });
});

describe("planted bugs", () => {
  it("1. the matrix catches a policy that lets any row be written", async () => {
    const setCheck = (check: string) => ownerSql([`ALTER POLICY one_company ON orders WITH CHECK (${check})`]);
    await setCheck("true");
    try {
      expect(await dataMatrix(["public.orders"])).toEqual(["public.orders give away", "public.orders insert"]);
    } finally {
      await setCheck("org_id = current_setting('app.tenant_id', true)");
    }
    expect(await dataMatrix(["public.orders"])).toEqual([]);
  });

  it("2. a query outside forTenant finds nothing, not even the caller's own order", async () => {
    const inside = await forTenant(his(), (query) => listOrders(query, hamza.orgId, {}, 50));
    const outside = await inCompany("connector", null, (query) => listOrders(query, hamza.orgId, {}, 50));
    expect([inside.matchingOrders, outside.matchingOrders]).toEqual([1, 0]);
  });

  it("3. only the query check catches a query with no org_id filter", async () => {
    const forgetful = (query: Query): Query => (sql, params) => query(sql.replaceAll("o.org_id = $1", "$1::text IS NOT NULL"), params);
    // As the tool would run it, row-level security hides the bug: the answer is still right.
    const page = await forTenant(his(), (query) => listOrders(forgetful(query), hamza.orgId, {}, 50));
    expect(page.orders.map((order) => order.customer)).toEqual(["Hamza Only Shop"]);
    expect(await queryCheck(forgetful, ["list_orders"])).toEqual(["list_orders"]);
  });
});

describe("the database's own settings", () => {
  it("forces row-level security on every business table, with a full policy for all roles", async () => {
    const rows = await ownerSql([
      `SELECT format('%I.%I', n.nspname, t.relname) AS name, t.relrowsecurity AS enabled, t.relforcerowsecurity AS forced,
         (SELECT array_agg(p.polcmd::text || p.polroles::text) FROM pg_policy p WHERE p.polrelid = t.oid) AS policies,
         (SELECT bool_and(pg_get_expr(p.polqual, t.oid) = pg_get_expr(p.polwithcheck, t.oid)) FROM pg_policy p WHERE p.polrelid = t.oid) AS both
       FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace WHERE format('%I.%I', n.nspname, t.relname) = ANY($1) ORDER BY 1`,
      [tables],
    ]);
    // "*" is every command, and role 0 is every role.
    expect(rows).toEqual(tables.map((name) => ({ name, enabled: true, forced: true, policies: ["*{0}"], both: true })));
  });

  it("gives the connector role no way around it", async () => {
    const roles = await ownerSql([
      `SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, pg_has_role(oid, 'neon_superuser', 'MEMBER') AS neon_superuser
       FROM pg_roles WHERE rolname IN ('stockroom_connector', $1)`,
      [env.HYPERDRIVE.user], // The role this test run signs in as.
    ]);
    expect(roles).toHaveLength(2);
    for (const role of roles) expect(role).toMatchObject({ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, neon_superuser: false });
    const [rights] = await ownerSql([
      `SELECT has_schema_privilege(r, 'public', 'CREATE') OR has_schema_privilege(r, 'staging', 'CREATE') AS can_create,
         has_table_privilege(r, 'schema_migrations', 'SELECT') AS sees_migrations FROM (SELECT 'stockroom_connector'::name AS r) AS role`,
    ]);
    expect(rights).toEqual({ can_create: false, sees_migrations: false });
  });

  it("lets neither role TRUNCATE a table", async () => {
    const rows = await ownerSql([
      `SELECT t.name, r.role FROM unnest($1::text[]) AS t(name), (VALUES (current_user), ('stockroom_connector'::name)) AS r(role)
       WHERE has_table_privilege(r.role, t.name, 'TRUNCATE')`,
      [tables],
    ]);
    expect(rows).toEqual([]);
  });

  it("has no function or view that could answer with the owner's rights", async () => {
    const rows = await ownerSql([
      `SELECT 'function ' || p.oid::regprocedure AS found FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
           AND has_schema_privilege('stockroom_connector', n.oid, 'USAGE') AND has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')
       UNION ALL
       SELECT 'view ' || c.oid::regclass FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname IN ('public', 'staging') AND has_table_privilege('stockroom_connector', c.oid, 'SELECT')
           AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)))`,
    ]);
    expect(rows).toEqual([]);
  });

  it("keeps row values out of the logs", async () => {
    const failure = (sql: string) =>
      inCompany("connector", hamza.orgId, (query) => query(sql, [hamza.orgId, "Private Name"])).catch((error: unknown) => error);
    const badValue = await failure("SELECT $1::text, $2::text::int");
    expect((badValue as Error).message).toContain("Private Name"); // Postgres does quote the value.
    expect(describeError(badValue)).toBe("Postgres error 22P02");
    const duplicate = await failure("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, 'b@shop.example', 'Murree')");
    expect(describeError(duplicate)).toBe("Postgres error 23505 customers customers_org_id_email_key");
  });
});

it("saves nothing of an order when a later step fails", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const orders = async () => (await ownerSql(["SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [hamza.orgId]]))[0]!.n;
  const before = await orders();
  const failing = forTenant(
    his(),
    async (query) => {
      await createOrder(query, hamza.orgId, { customer: "Hamza Only Shop", items: [{ product: "Hamza Product", quantity: 1 }] });
      throw new Error("the connection dropped");
    },
    { write: true },
  );
  await expect(failing).rejects.toThrow("the connection dropped");
  expect(await orders()).toBe(before);
  log.mockRestore();
});
