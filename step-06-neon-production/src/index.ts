/**
 * Stockroom MCP server — Step 06 (Production data tools on Neon)
 *
 * Works with a company's sales in Neon Postgres, through Hyperdrive:
 *   - list_orders:              orders, newest first, one page at a time
 *   - get_sales_summary:        totals by month, product or customer
 *   - create_order:             records one order and its lines, or nothing
 *   - answer_business_question: one of ten named questions, each a fixed query
 *   - describe_schema:          the tables, columns and keys
 *   - compare_designs:          the old spreadsheet against the clean tables
 *   - list_company_members:     from the sign-in database, for admins only
 *
 * Everyone signs in first (caller.ts). Each company sees only its own rows: every query asks
 * for them, and row-level security in the database (db.ts) makes sure of it.
 * The server is stateless: a new McpServer is built for every request.
 */
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createAuth } from "./auth";
import { callerFrom, withCaller, type Caller } from "./caller";
import { listMembers } from "./companies";
import { describeError, forTenant } from "./db";
import { COMPARED_NAMES, compareDesigns, describeSchema } from "./designs";
import { createOrder, listOrders, OrderError } from "./orders";
import { consentPage, selectCompanyPage, signInPage } from "./pages";
import { answerQuestion, periodTotals, QUESTION_NAMES, QUESTIONS, SUMMARIES, SUMMARY_GROUPS, type ResultRow } from "./questions";

const SERVER_INFO = { name: "stockroom-mcp", version: "0.6.0" } as const;

// Annotations are hints for the host (Claude, ChatGPT), which uses them to decide
// when to ask the user first. They enforce nothing, so the code can't rely on them.
// openWorldHint is false because these tools only touch our own databases.
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

// It adds rows but never changes or removes one, so it isn't destructive. It isn't
// idempotent either: the same call twice makes two orders.
const ADDS_ROWS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

const day = z.iso.date("use a date like 2026-11-30");
const DATES_SWAPPED = "from_date is after to_date. Swap them and try again.";

/** Factory: called once PER REQUEST. Returns a fresh server that works only for this caller. */
function buildServer(caller: Caller): McpServer {
  const server = new McpServer(SERVER_INFO);

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the signed-in user's company's orders, newest first, one page at a time, with each order's customer, products and total. Use when the user wants to see, find or page through single orders. Narrow it with dates, a customer or a product. For the next page, call it again with the same filters and the next_cursor from the last result. For totals over a period use get_sales_summary instead of adding up pages. Amounts are in Pakistani rupees (PKR).",
      inputSchema: z.object({
        from_date: day.optional().describe("First order date to include, YYYY-MM-DD"),
        to_date: day.optional().describe("Last order date to include, YYYY-MM-DD"),
        customer: z.string().trim().min(1).max(200).optional().describe("Part of the customer's name, or their whole email"),
        product: z.string().trim().min(1).max(200).optional().describe("Part of a product's name. Orders that contain it are returned whole"),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders on a page, 1 to 50. Defaults to 20."),
        cursor: z.string().max(100).optional().describe("next_cursor from the last page. Leave out for the first page."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_id: z.number().int(),
            order_date: z.string(),
            customer: z.string(),
            items: z.string().describe("Quantity and name of each product"),
            total: z.number(),
          }),
        ),
        next_cursor: z.string().nullable().describe("Send this as cursor to get the next page. null on the last page"),
        matching_orders: z.number().int().describe("Orders that match the filters, on all pages together"),
        matching_revenue: z.number().describe("Their total value"),
        currency: z.literal("PKR"),
      }),
      annotations: READ_ONLY,
    },
    async ({ from_date, to_date, customer, product, limit, cursor }) => {
      if (from_date && to_date && from_date > to_date) return toolError(DATES_SWAPPED);
      const filters = { from: from_date, to: to_date, customer, product };
      const result = await attempt(() => forTenant(caller, (query) => listOrders(query, caller.orgId, filters, limit, cursor)));
      if (!result.ok) return result.fixable ? toolError(result.fixable) : databaseError();
      const { orders, nextCursor, matchingOrders, matchingRevenue } = result.value;
      const lines = [
        `Showing ${orders.length} of ${matchingOrders} matching orders, worth ${matchingRevenue} PKR in all.`,
        ...orders.map((o) => `#${o.order_id} | ${o.order_date} | ${o.customer} | ${o.items} | ${o.total} PKR`),
        nextCursor ? `There are more. Next page: cursor ${nextCursor}` : "This is the last page.",
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: { orders, next_cursor: nextCursor, matching_orders: matchingOrders, matching_revenue: matchingRevenue, currency: "PKR" as const },
      };
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Total the signed-in user's company's sales for a period, grouped by month, product or customer. Use when the user asks for a sales summary, totals or an overview. Products and customers come with the highest revenue first, months in order. total_revenue and total_orders cover the whole period, even when limit leaves rows out. For single orders use list_orders. For categories, cities, repeat or quiet customers and other questions use answer_business_question. Amounts are in Pakistani rupees (PKR).",
      inputSchema: z.object({
        group_by: z.enum(SUMMARY_GROUPS).describe("One row for each month, product or customer"),
        from_date: day.optional().describe("First day to include, YYYY-MM-DD. Leave out to start at the first sale."),
        to_date: day.optional().describe("Last day to include, YYYY-MM-DD. Leave out to run to the latest sale."),
        limit: z.number().int().min(1).max(50).default(12).describe("The most rows to return, 1 to 50. Defaults to 12."),
      }),
      outputSchema: z.object({
        group_by: z.enum(SUMMARY_GROUPS),
        rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
        more_rows: z.boolean().describe("True if more rows match than the limit let through"),
        total_revenue: z.number(),
        total_orders: z.number().int(),
        currency: z.literal("PKR"),
        data_from: z.string().nullable().describe("Date of the company's first order, or null if it has none"),
        data_to: z.string().nullable().describe("Date of the company's latest order, or null if it has none"),
      }),
      annotations: READ_ONLY,
    },
    async ({ group_by, from_date, to_date, limit }) => {
      if (from_date && to_date && from_date > to_date) return toolError(DATES_SWAPPED);
      const result = await attempt(() =>
        forTenant(caller, async (query) => ({
          ...(await answerQuestion(query, caller.orgId, SUMMARIES[group_by], { from: from_date, to: to_date, limit })),
          totals: await periodTotals(query, caller.orgId, from_date, to_date),
        })),
      );
      if (!result.ok) return databaseError();
      const { rows, moreRows, dataFrom, dataTo, totals } = result.value;
      const lines = [
        `Total: ${totals.revenue} PKR from ${totals.orders} orders.`,
        dataFrom ? `Sales data runs from ${dataFrom} to ${dataTo}.` : "This company has no sales data yet.",
        ...asLines(rows),
        ...(moreRows ? ["There are more rows. Raise limit to see them."] : []),
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          group_by,
          rows,
          more_rows: moreRows,
          total_revenue: totals.revenue,
          total_orders: totals.orders,
          currency: "PKR" as const,
          data_from: dataFrom,
          data_to: dataTo,
        },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Record an order",
      description:
        "Record one new order for the signed-in user's company: an existing customer and one or more existing products. Use only when the user asks to add or record an order, and only with a customer, products and quantities they gave. Prices come from the product catalog and can't be set. It saves the whole order or nothing, and every successful call makes a new order, so never repeat one that succeeded. It can't add customers or products, or change or cancel an order.",
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(200).describe("The customer's full name or email"),
        items: z
          .array(
            z.object({
              product: z.string().trim().min(1).max(200).describe("The product's full name, such as Basmati Rice 5kg"),
              quantity: z.number().int().min(1).max(10_000).describe("How many units, 1 to 10000"),
            }),
          )
          .min(1)
          .max(50)
          .refine((items) => new Set(items.map((item) => item.product.toLowerCase())).size === items.length, "list each product once, with its full quantity")
          .describe("The products on the order, each listed once"),
        order_date: day.optional().describe("YYYY-MM-DD, today or earlier. Defaults to today in Pakistan."),
      }),
      outputSchema: z.object({
        order_id: z.number().int(),
        order_date: z.string(),
        customer: z.string(),
        items: z.array(z.object({ product: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() })),
        total: z.number(),
        currency: z.literal("PKR"),
      }),
      annotations: ADDS_ROWS,
    },
    async ({ customer, items, order_date }) => {
      const result = await attempt(() =>
        forTenant(caller, (query) => createOrder(query, caller.orgId, { customer, items, date: order_date }), { write: true }),
      );
      if (!result.ok) {
        // If the answer to COMMIT got lost, the order may be there. Trying again could double it.
        return toolError(
          result.fixable
            ? `Nothing was saved. ${result.fixable}`
            : "The sales database did not confirm the order. Check list_orders for it before trying again, so it isn't recorded twice.",
        );
      }
      const order = result.value;
      const lines = [
        `Saved order #${order.order_id} for ${order.customer} on ${order.order_date}. Total ${order.total} PKR.`,
        ...order.items.map((item) => `${item.quantity} x ${item.product} at ${item.unit_price} = ${item.line_total} PKR`),
      ];
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { ...order, currency: "PKR" as const } };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer one of ten questions about the signed-in user's company's sales: revenue, products, customers and orders. Use when the user asks about sales figures, best sellers, best or quiet customers, or large orders. Turn phrases such as 'last month' into from_date and to_date. If the period has no sales, check data_from and data_to in the result and tell the user which dates are covered. Amounts are in Pakistani rupees (PKR). It can't answer other questions or run SQL.",
      inputSchema: z.object({
        question: z
          .enum(QUESTION_NAMES)
          .describe(`Which question. ${QUESTION_NAMES.map((name) => `${name} = ${QUESTIONS[name].meaning}`).join("; ")}.`),
        from_date: day.optional().describe("First day to include, YYYY-MM-DD. Leave out to start at the first sale."),
        to_date: day.optional().describe("Last day to include, YYYY-MM-DD. Leave out to run to the latest sale."),
        limit: z.number().int().min(1).max(50).default(12).describe("The most rows to return, 1 to 50. Defaults to 12."),
      }),
      outputSchema: z.object({
        question: z.enum(QUESTION_NAMES),
        rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
        more_rows: z.boolean().describe("True if more rows match than the limit let through"),
        currency: z.literal("PKR"),
        data_from: z.string().nullable().describe("Date of the company's first order, or null if it has none"),
        data_to: z.string().nullable().describe("Date of the company's latest order, or null if it has none"),
      }),
      annotations: READ_ONLY,
    },
    async ({ question, from_date, to_date, limit }) => {
      if (from_date && to_date && from_date > to_date) return toolError(DATES_SWAPPED);
      if (question === "quiet_customers" && !from_date) {
        return toolError("quiet_customers needs from_date: the day after which a customer counts as quiet if they have not ordered.");
      }
      const result = await attempt(() =>
        forTenant(caller, (query) => answerQuestion(query, caller.orgId, question, { from: from_date, to: to_date, limit })),
      );
      if (!result.ok) return databaseError();
      const { rows, moreRows, dataFrom, dataTo } = result.value;
      const covered = dataFrom ? `Sales data runs from ${dataFrom} to ${dataTo}.` : "This company has no sales data yet.";
      const summary = rows.length === 0 ? "No rows match." : `${question}: ${rows.length} rows${moreRows ? ", and there are more" : ""}. Amounts in PKR.`;
      return {
        content: [{ type: "text", text: [summary, covered, ...asLines(rows)].join("\n") }],
        structuredContent: { question, rows, more_rows: moreRows, currency: "PKR" as const, data_from: dataFrom, data_to: dataTo },
      };
    },
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales tables",
      description:
        "Describe the design of the sales database: each table's columns, primary key and foreign keys, and how many rows the signed-in user's company has in it. Use when the user asks how the data is organized, what is stored, or how tables relate. It returns no customer or order data: use answer_business_question for that.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            table: z.string(),
            your_rows: z.number().int().describe("Rows that belong to the user's company"),
            columns: z.array(z.object({ name: z.string(), type: z.string(), required: z.boolean() })),
            primary_key: z.array(z.string()),
            foreign_keys: z.array(z.object({ columns: z.array(z.string()), references: z.string().describe("The table it points to") })),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      const result = await attempt(() => forTenant(caller, (query) => describeSchema(query, caller.orgId)));
      if (!result.ok) return databaseError();
      const lines = result.value.map((t) =>
        [
          `${t.table} (${t.your_rows} rows): ${t.columns.map((c) => `${c.name} ${c.type}`).join(", ")}`,
          `  primary key: ${t.primary_key.join(", ")}`,
          ...t.foreign_keys.map((k) => `  foreign key: ${k.columns.join(", ")} -> ${k.references}`),
        ].join("\n"),
      );
      const intro = "org_id is the company that owns the row. It is part of every key, so rows of two companies can never be linked.";
      return { content: [{ type: "text", text: [intro, ...lines].join("\n") }], structuredContent: { tables: result.value } };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the tables",
      description:
        "Run the same question on the company's old sales spreadsheet and on the clean, normalized tables, and show where the answers differ and why. Use when the user asks why the spreadsheet was wrong, why a customer has two cities, or why normalization matters. For ordinary sales figures use answer_business_question, which reads only the clean tables.",
      inputSchema: z.object({
        question: z.enum(COMPARED_NAMES).default("revenue_by_city").describe("The question to run on both designs. Defaults to revenue_by_city."),
      }),
      outputSchema: z.object({
        question: z.enum(COMPARED_NAMES),
        differences: z
          .array(z.object({ name: z.string(), spreadsheet: z.number().nullable(), normalized: z.number().nullable() }))
          .describe("Revenue in PKR where the two designs disagree. null means that design has no such row."),
        same: z.number().int().describe("How many rows are equal in both designs"),
        anomalies: z.object({
          rows_with_several_products: z.number().int().describe("Spreadsheet rows a plain query can't add up, so their revenue is missing"),
          customers_with_two_cities: z.array(z.object({ customer: z.string(), cities: z.array(z.string()), correct_city: z.string() })),
          products_with_two_categories: z.array(z.object({ product: z.string(), categories: z.array(z.string()), correct_category: z.string() })),
          products_missing_from_spreadsheet: z.array(z.string()).describe("Products nobody has bought, which the spreadsheet has no place for"),
          customers_lost_if_one_order_is_deleted: z.array(z.string()),
        }),
      }),
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      const result = await attempt(() => forTenant(caller, (query) => compareDesigns(query, caller.orgId, question)));
      if (!result.ok) return databaseError();
      const { differences, same, anomalies: a } = result.value;
      const list = (items: string[]) => items.join("; ") || "none";
      const lines = [
        `${question}: ${differences.length} rows differ between the designs, ${same} are the same. Amounts in PKR.`,
        ...differences.map((d) => `${d.name}: spreadsheet ${d.spreadsheet ?? "no row"}, normalized ${d.normalized ?? "no row"}`),
        `Not in 1NF: ${a.rows_with_several_products} spreadsheet rows hold several products in one cell, so a plain query leaves out their revenue.`,
        `Update anomaly, customers with two cities because only some rows were changed: ${list(a.customers_with_two_cities.map((c) => `${c.customer} (${c.cities.join(" and ")}, now ${c.correct_city})`))}`,
        `Update anomaly, products with two categories: ${list(a.products_with_two_categories.map((p) => `${p.product} (${p.categories.join(" and ")}, now ${p.correct_category})`))}`,
        `Insert anomaly, products the spreadsheet can't hold because nobody has bought them: ${list(a.products_missing_from_spreadsheet)}`,
        `Delete anomaly, customers who would vanish with their only order: ${list(a.customers_lost_if_one_order_is_deleted)}`,
      ];
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: { question, ...result.value } };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with each person's name, email, role and joining date. Use when the user asks who is in their company or who has access. Only company admins may use it. It always covers the company the user connected with.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).default(50).describe("The most members to return, 1 to 100. Defaults to 50."),
      }),
      outputSchema: z.object({
        members: z.array(
          z.object({ name: z.string(), email: z.string(), role: z.string(), joined_at: z.string().describe("ISO 8601 in UTC") }),
        ),
        total_members: z.number().int().describe("How many members the company has, including any over the limit"),
      }),
      annotations: READ_ONLY,
    },
    async ({ limit }) => {
      // The description only asks the model to behave. This line is what enforces it.
      if (caller.role !== "admin") {
        return toolError(
          "403 Forbidden: only a company admin can list members, and your role is member. Trying again won't help. Ask an admin of your company.",
        );
      }
      const result = await attempt(() => listMembers(caller.orgId, limit));
      if (!result.ok) return toolError("The member list did not answer. Try again in a moment.");
      const { members, total } = result.value;
      const lines = members.map((m) => `${m.name} | ${m.email} | ${m.role} | ${m.joinedAt}`);
      return {
        content: [{ type: "text", text: [`Showing ${members.length} of ${total} members.`, ...lines].join("\n") }],
        structuredContent: {
          members: members.map((m) => ({ name: m.name, email: m.email, role: m.role, joined_at: m.joinedAt })),
          total_members: total,
        },
      };
    },
  );

  return server;
}

/** Result rows as "column: value" lines, for clients that read only the text. */
function asLines(rows: ResultRow[]): string[] {
  return rows.map((row) => Object.entries(row).map(([name, value]) => `${name}: ${value ?? "none"}`).join(" | "));
}

/** An error the model can read and act on, instead of a failed request. */
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

function databaseError() {
  return toolError("The sales database did not answer. Try again in a moment.");
}

/** Runs a database call. A mistake the model can fix is passed on. Any other error goes only to our logs. */
async function attempt<T>(call: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; fixable?: string }> {
  try {
    return { ok: true, value: await call() };
  } catch (error) {
    if (error instanceof OrderError) return { ok: false, fixable: error.message };
    console.error("Database call failed:", describeError(error));
    return { ok: false };
  }
}

// Created ONCE at module level. It holds no request data: each request brings its own
// caller in authInfo.
const mcpHandler = createMcpHandler(({ authInfo }) => buildServer(callerFrom(authInfo)), { route: "/mcp" });

export default {
  async fetch(request): Promise<Response> {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      // A browser app asks permission first (OPTIONS), and that request never has a token.
      if (request.method === "OPTIONS") return mcpHandler.fetch(request);
      return withCaller(request, (authInfo) => mcpHandler.fetch(request, { authInfo }));
    }
    // Sign-in, tokens and keys, and the documents that tell apps where to sign in.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return createAuth().handler(request);
    }
    if (request.method === "GET") {
      if (pathname === "/sign-in") return signInPage();
      if (pathname === "/select-company") return selectCompanyPage(request, createAuth());
      if (pathname === "/consent") return consentPage(request, createAuth());
      if (pathname === "/") {
        return new Response("Stockroom MCP server (step 06). MCP endpoint: /mcp (sign-in required)\n", {
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      }
    }
    return new Response("Not found\n", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
