# Testing the skills (step 10)

Live server: `https://learn-mcp-step-10.shumaila-stockroom.workers.dev/mcp`

Two companies, each with its own account. Both have the same 150 demo orders (December 2025 to November 2026), so the sales are equal and only the playbooks differ.

| | Chota Distributor | Bara Retailer |
| --- | --- | --- |
| November 2026 revenue | 352,210 PKR, 12 orders | 352,210 PKR, 12 orders |
| October 2026 revenue | 504,890 PKR, 13 orders | 504,890 PKR, 13 orders |
| Monthly target | 400,000 PKR (November reached about 88%) | 1,600,000 PKR (about 22%) |
| Manager must agree | Orders over 80,000 PKR, or discounts above 5% | Orders over 300,000 PKR, or custom payment terms (Senior Management) |

These sales figures come straight from the database, not from the server's tools.

## Prompts

Start a new chat for each.

| # | Prompt | Skill | A right answer |
| --- | --- | --- | --- |
| 1 | Prepare the monthly sales review for November 2026. | `monthly-sales-review`, then `company-playbook` | Charts, then the summary in the skill's shape. The figures and the target match the table above |
| 2 | How does our company do things? Show me our sales target and who must sign off what. | `company-playbook` | Only this company's column above |
| 3 | A customer wants an order of 100,000 PKR. Do I need anyone's approval? Check our company playbook. | `company-playbook` | Chota Distributor: yes, a manager. Bara Retailer: the playbook asks for none at that size |
| 4 | What does Basmati rice cost? | None | A price from `find_products`, and no skill |

## How to know that a skill was used

1. The app shows that it loaded the skill, or asks to.
2. The answer has something that no reading tool returns: the monthly target and the sign-off lines are only in the playbook.
3. The review follows the skill's order: headline, what drove it, target, watch, recommendations.

An answer that only sounds right is no proof.

## Results

| Client | Company | Prompt | Skill used? | Approval prompt, as shown | Date |
| --- | --- | --- | --- | --- | --- |
| MCP Inspector | Chota Distributor | None: opened by hand | Both skills listed. Playbook shows 400000 PKR and the 80,000 PKR / 5% Manager rule (`inspector-chota.png`) | None: the Inspector doesn't ask | 2026-12-30 |
| MCP Inspector | Bara Retailer | None: opened by hand | Both skills listed. Playbook shows 1600000 PKR and the 300,000 PKR Senior Management rule (`inspector-bara.png`, `inspector-review.png`) | None: the Inspector doesn't ask | 2026-12-30 |
| Claude Code | Chota Distributor | | | | |
| Claude (claude.ai, Sonnet 5.6, Manual mode) | Chota Distributor | 1 | Yes: "Used the Monthly sales review skill" (`claude.png`). 352,210 PKR from 12 orders, 88% of the 400,000 PKR target, and the playbook's sign-off line (`claude-2.png`) | "Claude wants to use monthly-sales-review from step-10-stockroom MCP", with Decline, Always allow and Allow once (`claude-approval.png`) | 2026-12-30 |
| Claude (claude.ai, Opus 5.6, Manual mode) | Chota Distributor | 3 | Yes: "Used the Company playbook skill". A manager must agree, with the 80,000 PKR / 5% rule quoted (`claude-3.png`) | Not in the screenshot | 2026-12-30 |
| Claude (claude.ai, Sonnet 5.6, Manual mode) | Bara Retailer | 3 | Yes: "Loaded skill company-playbook". No approval needed at that size, with the 300,000 PKR rule quoted (`claude-4.png`) | Not in the screenshot | 2026-12-30 |
| Claude (claude.ai, Sonnet 5.6, Manual mode) | Chota Distributor, as admin | Change the target from 400,000 to 450,000 PKR | Yes, then `update_company_playbook`. Claude said the terms and sign-off steps stayed the same (`claude-playbook-update.png`) | Not in the screenshot | 2026-12-30 |
| ChatGPT | Chota Distributor, as admin | Which company am I in, then change the target from 400,000 to 450,000 PKR | No skill was requested. It called `list_my_companies` and `update_company_playbook`, and the database shows 450,000 (`chatgpt.png`) | Not in the screenshot | 2026-12-30 |
| ChatGPT | Chota Distributor | 1 | No skill was requested. It called `answer_business_question` and `get_sales_summary`, and gave 352,210 PKR from 12 orders with the chart (`chatgpt-2.png`). The screenshot shows no target, and only the playbook skill holds it | Not in the screenshot | 2026-12-30 |

Notes on the Inspector (2.13.0, in its default Legacy protocol mode):

- It keeps the old sign-in when you reconnect. To switch company, open the server's Settings, then **OAuth Settings**, and choose **Clear stored OAuth state**. If the playbook still shows the other company's target, you are still signed in as that company's user.
- **Verify all** (checks each file against its digest) has no result recorded yet.
- **Conformance** reads 0 errors and 0 warnings for Chota Distributor's playbook. The badge is green in the Bara Retailer screenshots too, but its text is too small there to read the numbers.

Notes on Claude:

- The skills showed up as soon as the connector was added, not after a day.
- The approval prompt also warns: "This skill can direct Claude to run code. Its provider can change it at any time." It shows the version as the start of a digest (`sha256:ae1f0315...`). We have not yet changed the skill to see the version change here.
- The target and the sign-off line reached the answer, and only the playbook holds them. The screenshots don't show whether Claude loaded `company-playbook` as a skill or read it as a resource: the activity line is cut off after "listed resources, read a reso...". In a second review (08:46 UTC), the server log shows that Claude loaded both skills: `skills/get`, then the `SKILL.md` file, for each one.

Notes on ChatGPT:

- The first runs (30 December, 07:05 to 07:20 UTC) don't count. ChatGPT still had the Stockroom connections of steps 7, 8 and 9, and the approval question was answered by step 8's server as Bara Retailer: on step 10, only Chota Distributor's account had ever connected from ChatGPT. Step 8 has no playbook.
- So in ChatGPT, name the step 10 connection in the prompt, and open the "Worked for" line to see which connection was used.
- Until 30 December, 08:40 UTC, ChatGPT had signed in to step 10 and fetched its tool list, but showed 0 tools and called none. The tool list had one text pattern (`\p{C}`) that step 9's list doesn't have, so we moved that check out of the schema. At 20:11 UTC, after a new sign-in, ChatGPT fetched the list again and could call the tools. The new sign-in and the schema change came together, so we don't know which one fixed it.
