# Testing the yearly report (step 13)

Live server: `https://learn-mcp-step-13.shumaila-stockroom-2.workers.dev/mcp`

One company with the 150 demo orders.

## Prompts

1. `Use step-13-stockroom. Start the yearly sales report for 2026 and give me the run ID.`
2. `Check the status of that report and show me the main figures.`
3. `I have seen the figures and I approve this report. Approve it, then check that it is published.`

A right answer: a run ID at once, then `waiting` with the figures, then `published`. In the second client the same prompts make a new report, because the first one is finished. If the last check still says `waiting`, check once more after a few seconds.

## Watching a run

```bash
npx cf workflows instances list --workflow-name learn-mcp-step-13-generate-sales-report
npx cf workflows instances get <run ID> --workflow-name learn-mcp-step-13-generate-sales-report
```

The second command shows every step, how many tries it took and what it returned.

## A step that fails

`test/reports.test.ts` plants failures in a real run:

| Planted | What happens |
| --- | --- |
| "read orders, page 1" fails twice | The third try works. "prepare" is not run again, and the totals are right |
| "save the draft" fails every time | The report ends as `failed` with a reason, and a new one can be started |
| Nobody approves for 3 days | The report ends as `expired` |
| "publish" fails once, and the approver is demoted before the next try | The report ends as `refused`, and is not published |

## Results

| Client | Result | Date |
| --- | --- | --- |
| Claude (claude.ai) | Run `433749e9-e031-4d5d-aea8-b5cac7504a70`: started, waited with the figures (PKR 4,018,740 from 137 orders), approved and published. Neon says `published` and Cloudflare says `complete` | 31 December 2026 |
| ChatGPT (custom MCP server) | Run `8da95d2e-f5c1-4dfb-abd3-921190623794`: a new report, the same figures as in Claude, approved and published. Neon says `published` | 31 December 2026 |

**A status that lags for a moment.** In ChatGPT, the first check right after the approval still said `waiting`, and the next one said `published`. `approve_report` only sends the approval to the run and doesn't wait for it. The status changes when the run has woken up, checked both people again and saved the report. In this run the last step took 0.3 seconds once the approval had arrived.
