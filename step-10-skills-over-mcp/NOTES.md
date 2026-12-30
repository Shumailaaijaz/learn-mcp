# Step 10 notes: Skills over MCP

Live server: https://learn-mcp-step-10.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 5 · total 6
Defence video: https://youtu.be/tm6x4mBGlu8

## What I built and how to run it

**From step 9 (copied, not new):** sign-in, companies and roles, the sales tables and tools, the policy search and the three widgets.

**New in step 10:** the server offers two skills, which an app loads only when a task needs them.

| Skill | Who gets it | What it holds |
| --- | --- | --- |
| `monthly-sales-review` | Every company, the same text | How to prepare a month's review: which tools to call, in which order, and the shape of the summary. Its files are in `skills/` |
| `company-playbook` | Only the signed-in user's company | The monthly target, product terms and sign-off steps, made from the company's own row in Neon |

- **`update_company_playbook` (new tool):** a company admin changes the playbook with it. A member gets a 403.
- **The SDK's part:** it answers `skills/list`, `skills/get` and the file reads, and makes the digests.
- **Our part:** which skills each caller may see, and that no shared cache may keep an answer (`private`).
- **When a playbook changes, its digest changes too,** so the app can tell that it is a new version.
- **Tool descriptions:** the advice on using the company settings with other tools moved out of `get_company_settings` into the review skill.

```bash
npm install
npm run dev              # builds the widgets, then runs the server locally
npm test
npm run deploy
```

The secret is set once, in your own terminal. Paste the value only at the prompt:

```bash
npx cf workers secrets update BETTER_AUTH_SECRET
```

## Tested in the Inspector, Claude and ChatGPT

30 December 2026, on the live server. The prompts, the expected answers and the approval prompt are in [TESTING.md](TESTING.md).

- **MCP Inspector:** both skills are listed for both companies, and each company sees its own playbook (`inspector-chota.png`, `inspector-bara.png`, `inspector-review.png`).
- **Claude, the review:** it asked before loading the skill (`claude-approval.png`), then gave the charts (`claude.png`) and the summary with the right sales and target (`claude-2.png`).
- **Claude, the same question from two companies:** "A customer wants an order of 100,000 PKR. Do I need anyone's approval?" Chota Distributor got yes, a manager (`claude-3.png`). Bara Retailer got no (`claude-4.png`).
- **The admin tool in Claude:** as Chota Distributor's admin, the target went from 400,000 to 450,000 PKR and nothing else changed (`claude-playbook-update.png`).
- **ChatGPT:** signed in as Chota Distributor's admin, it called `list_my_companies` and then `update_company_playbook`, and the target went from 400,000 to 450,000 PKR (`chatgpt.png`), then back to 400,000. The November 2026 review gave the same sales as Claude's, 352,210 PKR from 12 orders, with the chart (`chatgpt-2.png`). The server log and the database agree. Earlier that day it had shown 0 tools for this server. It worked after we took one text pattern out of a tool's schema and I connected again, so we can't say which of the two fixed it.
- **A trap we found:** with the connections of several steps on, ChatGPT answered from an older step's server. So the prompt must name the step 10 connection.

## Client support for skills

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), which the community keeps, on 30 December 2026:

- **Claude:** its Skills cell is empty, but [Claude's own docs](https://claude.com/docs/connectors/building/skills) say it supports them, and they worked in our test. They showed up as soon as the connector was added.
- **ChatGPT:** "Partial". In our test the tools and the chart worked, but ChatGPT didn't load the skills: the server log shows no `skills/list`, `skills/get` or skill file request from it, even for the monthly review. So it answered from the tools alone, without the playbook.

## Tenant isolation

The company comes from the sign-in token, never from a skill's address. The playbook is read inside a transaction that can only see that company's row. The shared skill names no company. The tests ask for another company's playbook through `skills/list`, `skills/get` and `resources/read`, and get nothing. `TENANCY.md` has the details.

## My decisions

- **Mera faisla:** Hum ne kaam karne ka tareeqah (playbook / instructions) tools ke andar thoosne ke bajaye alag se Skills ki shakal mein rakha hai.
- **Wajah:** Is se AI par faaltu bojh nahi parta, AI sirf zaroorat ke waqt hi instructions parhta hai, aur har company ke private rules doosri company se bilkul safe aur alag rehte hain.
- **Bara Retailer ki limit:** Mera faisla ye bhi tha ke main ne Bara Retailer ki limit 320,000 se 300,000 kar di thi, taake round figure mein aa jaye.

## Practice

Practice: 1 D, 2 C, 3 C, 4 D, 5 B, 6 C, 7 B, 8 B, 9 C, 10 D, 11 B, 12 C, 13 A, 14 A, 15 D

Marked with the README's key: 13 of 15.

## Reflection

- What I learned: Skills over MCP extension ka istemal, server-side packaged playbooks banana, progressive disclosure, client-side skill approval flow, aur admin-edited text ko Prompt Injection se bachana seekha.
- What was hard, and how I got past it: Aik mushkil ChatGPT par aayi: connector ne kaafi mushkil se tool ko pehchan kar use kiya. Kai baar disconnect kiya, phir connect kiya, refresh kiya, phir jaa kar ChatGPT ne tools use karna shuru kiye. Admin ke update kiye hue playbook text ko Prompt Injection attack se bachana aur per-company private cache scoping enforce karna bhi mushkil tha. Isay admin text ko pure data/quotes format mein render karke aur `cacheScope: "private"` se hal kiya, jis mein company token se aati hai.
- What I will learn next on my own: Step 11 mein Durable Objects ke zariye Per-User State management aur persistent user sessions handle karna seekhna chahungi.
