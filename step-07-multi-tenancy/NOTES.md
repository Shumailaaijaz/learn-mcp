# Step 07 notes: Multi-Tenant MCP Servers and Databases

Live server: https://learn-mcp-step-07.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2 · at home 3 · total 5

## What I built and how to run it

**From step 6 (copied, not new):** sign-in, the sales tables and tools, Hyperdrive and row-level security.

**New in step 7:**

- **Tenant context** (`src/tenant.ts`): company, user, role and tier, worked out once per request from the token.
- **Tenant router** (`src/db.ts`): small companies share one Neon database, and an enterprise company has its own Neon project. No tool knows which.
- **Company tools:** `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member` and `remove_member`. The last three are for admins.
- **An invitation page**, where the invited person joins.
- **`test/tenancy/`:** tests that try to get from one company to the other.

The comparison of the isolation models, the decision, the limits and the test results are in [TENANCY.md](TENANCY.md).

```bash
npm install
cp .env.example .env               # then put in the three Neon connection strings
cp .dev.vars.example .dev.vars     # then put in a random secret
npm run migrate:local              # sign-in tables, on this computer
npm run db:migrate -- dev          # both dev databases
npm run db:connector               # gives the limited role a password on the dev branch
npm run typecheck
npm test                           # makes its own databases, and deletes them afterwards
npm run dev                        # http://localhost:5173
npm run migrate:remote             # before the first deploy
npm run db:migrate -- live         # every company's database
npm run live:setup                 # once: two Hyperdrive configs and the sign-in secret
npm run deploy
npm run db:tier -- live <company ID> enterprise    # gives a company its own database
npm run db:seed -- live <shared or enterprise> <company ID>
```

To run parts of the tests at the same time, give each part its own name: `TEST_PART=a npx vitest run test/tenancy` in one terminal, `TEST_PART=b ...` in another.

## A bug the tests found

The first version of `invite_member` and `remove_member` started Better Auth before checking the role. When a member was refused, the request ended while Better Auth was still starting, and later requests hung. Now the role is checked first, and Better Auth starts only for an admin.

## Tested in Claude and ChatGPT

26 December 2026, on the live server, with two accounts. Chota Distributor is on the shared tier, and Bara Retailer has its own Neon project. Both started with a copy of the same 150 demo orders.

- **Claude, as Chota Distributor:** 150 orders (`claude.png`).
- **Claude, as Bara Retailer:** a new order, #10001 for Retailer Head Office, 199,000 PKR, and then 151 orders (`claude-2.png`). In Neon, that order is only in the retailer's own database.
- **One person in two companies:** Bara Retailer's admin invited the owner of Chota Distributor, who joined with the link. On connecting again, the "Choose a company" page showed both companies, and the choice worked.
- **As a member of Bara Retailer:** the sales threshold change did not happen (`claude-3.png`). It is still 100,000 in the database. The screenshot doesn't show whether the server refused the call or Claude never made it. The server's own refusal is proved by `test/tenancy/settings.test.ts`.
- **Back as Chota Distributor:** no order for Retailer Head Office is found (`claude-4.png`).
- **ChatGPT, as Chota Distributor:** 150 orders. ChatGPT says it checked all of them, and #10001 for Retailer Head Office is not there (`chatgpt.png`).
- **ChatGPT, as Bara Retailer:** 151 orders, with #10001 on top (`chatgpt-2.png`).
- **A surprise in ChatGPT:** the second connection opened Bara Retailer without a sign-in page, because Chrome was still signed in as the retailer. After clearing the site's cookies, it connected to Chota Distributor. The reason is under "Known limits" in [TENANCY.md](TENANCY.md).

**Which database each company's queries reached:** run this in Neon's SQL Editor, on the `step-07` branch of `learn-mcp` and again in `learn-mcp-enterprise`. Only the second one has the order for Retailer Head Office.

```sql
SELECT o.order_id, c.name FROM orders o JOIN customers c USING (org_id, customer_id) WHERE c.name = 'Retailer Head Office';
SELECT DISTINCT usename, application_name FROM pg_stat_activity WHERE usename = 'stockroom_connector';
```

## My decisions

Chhoti companies ke liye shared database with RLS kharcha kam rakhta hai, jabke bare enterprise customer ko dedicated database milne se un ka data completely isolated aur compliant rehta hai.

## Practice

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C, 11 A, 12 B, 13 D, 14 A, 15 D

## Reflection

- What I learned: Multi-tenant architecture (Pool vs Silo), token-only tenant resolution, dynamic Tenant Router, aur cross-tenant test suite banana seekha.
- What was hard, and how I got past it: ChatGPT testing ke dauran connector ghalat company se jur gaya, kyunke browser mein retailer ka account signed in tha aur us ki purani permission yaad thi. Main ne us site ka sign-in hata kar apne account se dobara connect kiya, phir 150 orders dekh kar tasdeeq ki.
- What I will learn next on my own: Step 08 mein pgvector ke zariye semantic search, vector embeddings, aur source-grounded answers (cite or abstain) seekhna chahungi.
