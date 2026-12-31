# Tenancy decision record

A *tenant* is one company that uses Stockroom. One deployment serves them all, and none may ever see another's data.

Status: decided and built on 25 December 2026. The test results are at the end.

## The three ways to keep companies apart

| | Shared tables with row-level security | A schema per company | A database (Neon project) per company |
| --- | --- | --- | --- |
| **Isolation** | Postgres hides other companies' rows, even if a query forgets its filter. It depends on correct policies and on the right company being set | The connection's schema setting decides. A forgotten filter reads whichever schema is set | Strongest. The connection reaches one company's database only |
| **Cost** | Lowest: a new company is a few more rows | A full set of tables per company. Neon says it saves neither cost nor work compared with many databases | One more database to run and look after. On Neon an idle one costs almost nothing, because it scales to zero |
| **Migrations** | Run once | Run once per schema | Run once per database, and one can fail while the others succeed |
| **Noisy neighbours** | One company's heavy query can slow everyone | Still one shared computer, and thousands of schemas slow Postgres's own catalog | None: each project has its own compute |
| **Backups** | Restoring rewinds every company together. One company's rows must be picked out by hand | Same problem: Neon restores a branch, not a schema | One company can be restored without touching the others |
| **Compliance** | Everyone is in one region | Everyone is in one region | Each project can be in the region the contract asks for |

Sources: [Neon: multitenancy](https://neon.com/docs/guides/multitenancy), and book lessons [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/) and [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/). The two disagree on the default: Neon prefers a project per customer, and the book starts everyone in shared tables.

## Decision

| Tier | Who | Where the data lives |
| --- | --- | --- |
| `shared` (default) | Stockroom's many small distributors | Shared tables on this step's own `step-13` branch, with row-level security |
| `enterprise` | The large retailer that insists on its own database | Its own Neon project, with its own Hyperdrive config |

- **Why shared by default:** the small distributors pay little and their data is small. One set of tables means one migration and one thing to watch.
- **When a company moves to `enterprise`:** only for a reason we can write down, such as a contract that names a region, a size that slows the others, or its own backup schedule.
- **Why not a schema per company:** it has most of the work of separate databases, and still shares one computer and one restore.
- **Why a separate Neon project, not a second database on the same branch:** a second database would share the compute and the restore, which is what this customer pays to avoid.
- **Both tiers run the same migrations and the same policies.** The dedicated database keeps `org_id` and row-level security too, so if the router ever picks the wrong database, the caller sees no rows instead of someone else's.

## How a request finds its data

1. The company and the user come only from the verified token. No tool takes either as input.
2. The role is read from the membership table on every request, so a removal or demotion counts from the next call.
3. The tier is read from a `tenants` table (`org_id`, `tier`, `database_binding`) in the shared database. A company with no row there is `shared`.
4. The router opens a transaction on the right database and sets the company for that transaction only.
5. If a company is `enterprise` and its database binding is missing, the call fails. It never falls back to the shared database.

## Every place that touches company data

| Place | In step 6 | In step 7 |
| --- | --- | --- |
| 6 sales tools (`list_orders`, `get_sales_summary`, `create_order`, `answer_business_question`, `describe_schema`, `compare_designs`) | `forTenant` with the caller's company | Same, through the router. The tools won't know the tier |
| `list_company_members` | Reads D1, filtered by the caller's company | Same, with the new tenant context |
| Page cursor in `list_orders` | Holds a date and an order number, no company | Unchanged. The company still comes from the token, so another company's cursor only marks a place in your own list |
| Resources and prompts | None on this server since step 5 | Still none. A test fails if one is added without attacks of its own |
| Workers KV | Not used | Company settings, under `org:<orgId>:settings`, made with `tenantKey()` |
| Company settings | None. The currency (PKR) was fixed in the code | `company_settings`, in the company's own database with row-level security. Cached in KV for at most 5 minutes, and cleared on update |
| Members and invitations | None could be added | Written to D1 through Better Auth's adapter, always for the company in the token |
| Logs | Error code, table and rule names only | The company ID and a request ID, never row values |
| Error messages | A missing row and another company's row read the same | Same, and tested. `remove_member` does this for people too |
| Scripts (`db:migrate`, `db:seed`) | One database at a time, as the owner | `db:migrate -- live` migrates every tenant database, goes on if one fails, and says which |
| Later steps (Durable Objects, queues, Workflows, tasks, events) | Not built | `tenantObjectName()` and the `TenantEnvelope` type are ready. The envelope has no role, so later work must look it up again |

## What step 8 adds

| Place | How the company is kept apart |
| --- | --- |
| `policy_documents`, `policy_passages` | `org_id` in every key, and the same forced row-level security. The company and the embedding are on one row, so a search filters and measures the same rows |
| `search_sales_policy`, `find_products` | Through the router, for the company in the token. The question is embedded before the transaction, and nothing about the company goes to the model |
| `add_policy_document` | Admins only, checked on every call. It replaces a document of that company only |
| The vector index | One index for all companies in a database. `hnsw.iterative_scan` makes a search go on until it has enough of the caller's own rows. `test/policies.test.ts` shows it coming back short without that |
| Workers AI | Gets the text to embed: questions, rules and product descriptions. Cloudflare's page for bge-m3 says "Zero data retention" |
| `npm run embed` | One company at a time, as the owner, in one transaction |

## What step 9 adds

| Place | How the company is kept apart |
| --- | --- |
| Widget pages (`ui://stockroom/...`) | One page for every company, with no data in it. The rows come only in a tool's result |
| Calls from inside a widget | The host sends them like any other call, with the same sign-in. The tool checks the company again |
| `open_order_form` | Lists only the caller's own customers and products, through the router and row-level security |

**Step 9 had no Neon branch of its own.** It changed no table, so its server uses step 8's two databases through step 8's Hyperdrive configs. The sign-in database and the settings cache are its own, so every company here is a new one with a new ID, and row-level security keeps it apart from step 8's companies. The cost: both servers share one database, so an order made here is stored beside step 8's, under another company. To protect step 8, the scripts that change a database password or migrate the live databases are not in step 9.

## What step 10 adds

**Step 10 has its own Neon branches again.** It adds a table, so there is a `step-10` branch in both Neon projects, made from `step-08`, with Hyperdrive configs and a connector password of their own. Steps 8 and 9 keep running on `step-08`, which this step never changes. Only the tests and `npm run dev` share a branch with them (`step-08-dev`), and the tests make empty databases there and delete them afterwards.

| Place | How the company is kept apart |
| --- | --- |
| `monthly-sales-review` skill | One text for every company, with no company's data in it. It uses only tools that take the company from the token |
| `company_playbook` table | One row for each company, with the same forced row-level security, in the company's own database |
| `company-playbook` skill | Made on each request for the company in the token. Its address is the same for everyone and holds no company. A company with no playbook doesn't get the skill |
| `skills/list`, `skills/get` and the reads | Always `cacheScope: "private"`, also for the shared skill: the SDK takes one cache rule for the whole server |
| `update_company_playbook` | Admins only, checked on every call. Its texts are kept as data, and each is quoted on one line of the skill |
| Workers KV | Not used for the playbook. An old copy would not match the digest that the app checks |

**Checked on the live server, 30 December 2026.** In the Inspector, each company saw only its own playbook: 400,000 PKR for Chota Distributor and 1,600,000 PKR for Bara Retailer. In Claude, the same question about a 100,000 PKR order got "a manager must agree" for one and "no approval" for the other. `test/tenancy/playbook.test.ts` tries to get another company's playbook through `skills/list`, `skills/get` and `resources/read`, and gets nothing.

## What step 11 adds

**Step 11 has its own databases.** The free `learn-mcp` project had no branch left, so the shared database is a `step-11` branch in a second Neon project, `learn-mcp-2`, built from empty by the migrations. Migration 013 then added `orders.draft_id` to both databases. The enterprise company's database is a `step-11` branch in `learn-mcp-enterprise`, made from `step-10`. Both have Hyperdrive configs and a connector password of their own, so nothing here can change an earlier step. Only the tests and `npm run dev` still share the `step-08-dev` branch with steps 8 to 10.

**Each person has an object of their own.** `UserState` keeps a draft order and the write count, for one person in one company.

| Place | How it is kept apart |
| --- | --- |
| The object's name | `org:<orgId>:user:<userId>`, made by `tenantObjectName` from the verified token. No tool takes a name or an ID |
| The draft order | In that one object. Someone in two companies has two drafts, and colleagues don't see each other's |
| The write limit | Counted in the same object, so one person's script can't use up a colleague's 20 calls |
| `submit_draft` | Saves through the router and row-level security, like `create_order` |
| `orders.draft_id` | Unique for each company. Looking for a draft's order always asks for the caller's company too |

Membership is checked on every request, before the object is asked. So a person who was removed can't reach their draft any more, and the alarm deletes it a day after its last change. `test/tenancy/user-state.test.ts` tries the same user ID in two companies, a colleague, and calls that name the owner of the draft, and gets nothing.

## What step 12 adds

Step 12 runs on a second Cloudflare account, because the first one has no room for two more Hyperdrive configs. Its D1 database, KV namespace, Hyperdrive configs and queues are its own, and so are its two Neon branches, both called `step-12`. No earlier step shares any of them.

A bulk import is the first work that runs **after** the request that asked for it. Nobody's token is there any more, so the message has to say who it is for, and the consumer has to doubt it.

| Place | How it is kept to one company |
| --- | --- |
| A queue message | Carries the tenant envelope from step 7: company, user and request ID, made from the verified token. It has no role on purpose |
| The import | `imports` holds who started it, and in which company. The consumer goes on only when the message's company, user and import ID fit one row there. Otherwise it saves nothing |
| The person's right | Read again in D1 before each group of 10 rows. Someone who was removed or demoted stops the import: it is `refused`, with a reason. Rows saved before stay, and `refused` is final |
| The rows | Saved through the router (`forTenant`), so row-level security applies, and an enterprise company's rows go to its own database |
| The dead-letter queue | The same check of company, user and import. It saves no order. It only gives a reason to rows that have no result |
| `orders.order_ref` | Unique for each company, so two companies can both have an INV-1001 |
| `get_import_status` | Only imports the caller started, in the company they are connected to. A colleague's import and another company's get the same "no import with this ID" |

Both queues hold messages of every company together. That is safe because the queue decides nothing: only this Worker can write to it, and every message is checked against the database.

`test/import-consumer.test.ts` removes and demotes an admin in the middle of an import of 25 rows: 10 orders are saved and none after that. It also sends messages whose company, user and import don't belong together, to both queues, and nothing is written.

**What remains possible:** a removal that lands in the moment between the check and the save of the same 10 rows still lets those 10 through. Sign-in data is in D1 and orders are in Neon, so one transaction can't cover both.

## What step 13 adds

Step 13 has its own D1 database, KV namespace, Hyperdrive configs, queues and Workflow on the second Cloudflare account, and its own two Neon branches, both called `step-13`.

A report can wait three days between the request and its last step. In that time people can leave the company or lose their role, so nothing from the start of the run is trusted at the end.

| Place | How it is kept to one company |
| --- | --- |
| A Workflow run | Starts with the tenant envelope: company, user and request ID from the verified token. It has no role on purpose |
| Each step | Looks up again which database the company uses, and whether the person who started the report is still a member. If not, the report is `refused` and the run ends |
| The orders and the report | Read and saved through the router (`forTenant`), so row-level security applies, and an enterprise company's report stays in its own database |
| `get_report_status`, `approve_report` | Look for the run in the caller's own company first. Another company's run ID gets the same words as one that doesn't exist, and nothing is asked of Cloudflare |
| The figures of a draft | Only for the person who started it and the company's admins. Everyone in the company sees them after publishing |
| The approval | Only an admin can send it. It holds who approved, and the last step looks that person up again right before it publishes: they must still be an admin, and the starter still a member |

`test/reports.test.ts` demotes the approver, removes the approver and removes the starter between the approval and the publishing. Each time the report ends as `refused` with a reason, and is not published.

**What remains possible:** a demotion that lands in the moment between the last check and the write still lets that report through. Sign-in data is in D1 and reports are in Neon, so one transaction can't cover both.

## Known limits

- **Invitations.** The server sends no email, so it can't check that a person owns an address. An invitation can be accepted only by a signed-in user whose email is verified and matches, and today nothing verifies an email. So an operator has to check the address another way and set `emailVerified` in D1 by hand. Email or single sign-on would replace that.
- **Connecting again can skip the sign-in and "Allow access?" pages.** If the browser is still signed in, and that person already allowed the same app for the same company, Better Auth reuses that permission. It happened when a second ChatGPT connection was made while Chrome was still signed in as the retailer: it opened the retailer's company. No data crossed over, because the connection gets only a company the signed-in person belongs to. But someone with two accounts can connect the wrong one, so they should check the company with `list_my_companies`. Clearing this site's cookies before connecting brings the sign-in page back. Someone with several companies always sees "Choose a company".
- **Restore.** Neon's free plan keeps 6 hours of history.
- **Settings can be stale.** After a change, a request served from another part of the world may see the old settings for up to a minute, because Workers KV copies take that long. Roles and tiers are never cached.
- **Changing tier moves no data.** `db:tier` refuses if the company still has customers or orders in the database it would leave.
- **An extra database call.** Every request first asks the shared database where the company's data is. That is the price of a change of tier counting at once.
- **Fixed time zone.** `create_order` still takes "today" in Pakistan for every company.

## Test results

In step 7, on 25 December 2026, on real Postgres databases, run in three parts at the same time: **118 of 118 tests pass**. One company is on the shared tier and one has its own database, and each acts against the other.

| Attack | Test | Result |
| --- | --- | --- |
| Every reading tool, with the other company's IDs in the input | `cross-tenant.test.ts` | Refused: only the caller's own data comes back |
| A guessed order ID, through the list cursor | `cross-tenant.test.ts` | Refused: it only marks a place in the caller's own list |
| Every writing tool aimed at the other company | `cross-tenant.test.ts` | Refused: nothing in the other company changed |
| Resource addresses and prompts | `cross-tenant.test.ts` | Refused: the server has none |
| A query with no `WHERE` clause, in both databases | `cross-tenant.test.ts` | Refused by row-level security |
| A company sent to the wrong database | `cross-tenant.test.ts` | Refused by row-level security: no rows |
| Switching to a company the user doesn't belong to | `cross-tenant.test.ts` | Refused |
| Access after removal, with a token that is still valid | `cross-tenant.test.ts`, `members.test.ts` | Refused on the next call, with 403 |
| An admin tool after a demotion | `tenant.test.ts` | Refused on the next call, with 403 |
| A KV key that imitates another company's | `tenant.test.ts`, `settings.test.ts` | Refused: each part of a key is encoded |
| An invitation used by someone else, or with an unconfirmed address | `members.test.ts` | Refused |
| An enterprise company whose database is missing | `router.test.ts` | Fails with 503, and never reads the shared database |

In step 8, on 26 December 2026, with the policy search added and all files run in one go: **140 of 140 tests pass**.

`test/isolation.test.ts` checks two companies that share a database, on all 13 tables with an `org_id`.

In step 12, on 31 December 2026, with the imports added and the files run in seven parts: **216 of 216 tests pass**.

In step 13, on 31 December 2026, with the reports added and the files run in parts: **233 of 233 tests pass**, after `test/policies.test.ts` was run a second time. Its test of the vector index failed once, and that code did not change in this step.
