# Step 06 notes: Production Data Tools on Neon

Live server: https://learn-mcp-step-06.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 4 · total 5

## What I built and how to run it

**From step 5 (copied, not new):** sign-in, companies and roles, the sales tables, and the tools `answer_business_question`, `describe_schema`, `compare_designs` and `list_company_members`.

**New in step 6:**

- `list_orders`: orders newest first, one page at a time, with filters for dates, customer and product.
- `get_sales_summary`: totals by month, product or customer.
- `create_order`: the first tool that writes. It saves an order and its lines together, or nothing.
- The server reaches Neon through **Hyperdrive**, as a limited role that can't change the tables.
- **Row-level security:** Postgres itself shows each company only its own rows.
- `customer_past_cities`: the city a customer left, so old reports by city stay right.

```bash
npm install
cp .env.example .env               # then put in the two Neon connection strings
cp .dev.vars.example .dev.vars     # then put in a random secret
npm run migrate:local              # sign-in tables, on this computer
npm run db:migrate -- dev          # sales tables, on the dev branch
npm run db:connector               # gives the limited role a password on the dev branch
npm run typecheck
npm test                           # makes its own Postgres database, and deletes it afterwards
npm run dev                        # http://localhost:5173
npm run migrate:remote             # before the first deploy
npm run db:migrate -- step06
npm run live:setup                 # once: Hyperdrive and the sign-in secret, no password shown
npm run deploy
npm run db:seed -- step06 <company ID>   # the ID is in D1, table "organization"
```

`live:setup` needs a Worker named `learn-mcp-step-06` to exist, so a small placeholder was deployed first. Then the Hyperdrive ID goes into `cloudflare.config.ts`.

## Branches and roles

| Neon branch | Used by |
| --- | --- |
| `step-06` | the live server, through Hyperdrive |
| `step-06-dev` | `npm run dev` and the tests |

| Role | Can | Can't |
| --- | --- | --- |
| Owner (`neondb_owner`) | run migrations and copy in the demo sales | `TRUNCATE` a business table |
| Connector (`stockroom_connector`) | read, add and change business rows | delete rows, change tables, skip row-level security |

The connector is made in a migration, because a role made in the Neon Console gets `BYPASSRLS`, which skips every policy. The migration also reads `rolbypassrls` and stops if the role has it. The work-checker flags that line as a grant of `BYPASSRLS`, but it is the opposite: `test/isolation.test.ts` checks that the role doesn't have it.

## Why pooling, and why no query cache

Opening a Postgres connection takes several trips to the database, and Postgres allows only so many at once. Hyperdrive keeps some open near the database and lends one to each transaction.

Its query cache is off. The cache looks at the text and values of a query, and doesn't see which company was set in the transaction. Two companies could send the same query, and the second could get the first one's rows.

## How a company's rows stay apart

1. The company comes only from the signed token.
2. `forTenant` in `src/db.ts` opens a transaction and sets `app.tenant_id` for that transaction only.
3. Every query also asks for its own `org_id`.
4. The policies compare each row with `app.tenant_id`: `USING` for rows that are read, `WITH CHECK` for rows that are written. With no company set, nothing matches.

"Not found" is the same text whether a customer doesn't exist or belongs to another company. Logs keep only an error's code and the names of the table and rule.

## Which check catches which bug

Both checks are in `test/isolation.test.ts`. The tests plant each bug, see it caught, and take it out again.

| Planted bug | Data matrix | Query check |
| --- | --- | --- |
| 1. A policy with `WITH CHECK (true)` | **Catches it:** a row can be written for another company | Doesn't look at policies |
| 2. A query outside `forTenant` | **Catches it:** even the company's own order is missing | Doesn't look at this |
| 3. A query with no `org_id` filter | Can't: row-level security still hides the other rows, so the answer is right | **Catches it:** as a role that skips row-level security, the answer changes |

- **Data matrix:** acts as one company, through the limited role, on every table with an `org_id` and on every tool.
- **Query check:** runs each tool's queries with row-level security on, and again as the owner, who skips it. The answers must be the same.

## Tested in Claude and ChatGPT

25 December 2026, on the live server:

- **Claude:** the latest five orders and then the next five, with none repeated (`claude-2.png`), November 2026 by product (352,210 PKR in total), and a new order for Karachi Foods, #10001 for 8,700 PKR (`claude.png`). The order and its two lines are in Neon, with the catalog prices.
- **ChatGPT:** signed in with the same account, so it works on the same company. It paged through the same list, now with Claude's order on top (`chatgpt-2.png`), and recorded order #10002 for Lahore Traders, 8,020 PKR (`chatgpt.png`).
- **Through Hyperdrive:** this query on the `step-06` branch lists the open connections. Each one is named `Cloudflare Hyperdrive` and uses the limited role.

```sql
SELECT usename, application_name, state FROM pg_stat_activity WHERE usename = 'stockroom_connector';
```

## Known limits

- No tool records a move to a new city yet. The two moves in the table come from the spreadsheet: the first order that shows the new city counts as the moving date.
- `create_order` can't tell a repeated call from a second real order. If the answer gets lost, it says to check `list_orders` first.

## My decisions

Har member ko permission dein (Aise hi rakhein): Sales reps aur team members ko fast processing ke liye khud orders write karne ki access honi chahiye taakay admin bottleneck na bane aur daily business operations smooth rahain.

## Practice

Practice: 1 B, 2 C, 3 A, 4 D, 5 A, 6 C, 7 D, 8 C, 9 C, 10 B, 11 A, 12 D, 13 D, 14 B, 15 C

## Reflection

- What I learned: Cloudflare Hyperdrive ke zariye connection pooling, Postgres Row-Level Security (RLS) se multi-tenant data isolation, aur transactional create_order write tool banana seekha.
- What was hard, and how I got past it: Postgres RLS policies enforce karna aur pooled connections mein tenant data leaks ko rokna mushkil tha, jise forTenant(ctx, fn) transaction helper, NOBYPASSRLS roles, aur Hyperdrive query configuration se hal kiya.
- What I will learn next on my own: Step 07 mein multi-tenant MCP servers, isolated data stores, aur multi-tenant architectures ko scale karne ki advanced techniques seekhna chahungi.
