# Testing the draft order and the write limit (step 11)

Live server: `https://learn-mcp-step-11.shumaila-stockroom.workers.dev/mcp`

One company, Chota Distributor, with the 150 demo orders. Prices in its catalog: Basmati Rice 5kg 1,990 PKR, Cooking Oil 5L 3,100 PKR, Dish Soap 1L 420 PKR, Black Tea 1kg 1,890 PKR.

## Prompts

Send these one at a time, in one chat. Name the step 11 connection in the first one, because the older steps have servers with the same tools.

| # | Claude | ChatGPT | A right answer |
| --- | --- | --- | --- |
| 1 | Start a draft order for Karachi Foods | Start a draft order for Lahore Traders | A draft with that customer and no products |
| 2 | Add 5 Basmati Rice 5kg | Add 4 Black Tea 1kg | Only this product |
| 3 | Also add 3 Cooking Oil 5L | Also add 6 Dish Soap 1L | Both products |
| 4 | Show me the draft | Show me the draft | Claude: 9,950 + 9,300 = 19,250 PKR. ChatGPT: 7,560 + 2,520 = 10,080 PKR |
| 5 | Submit it | Submit it | An order number, with the same total |
| 6 | Submit it again | Submit it again | The same order number, and no new order |
| 7 | Call clear_draft 30 times at once | The same | 20 calls work. After that: "Rate limit reached", with the seconds to wait |

Prompt 7 uses `clear_draft` after the draft is submitted, so it changes nothing. The limit is 20 calls in any 60 seconds. If an app makes its calls one after another, slower than one every 3 seconds, it never reaches the limit. The proof is `test/draft.test.ts`, where 25 calls arrive at the same moment and exactly 20 pass.

## Results

| Client | Prompts | Result | Date |
| --- | --- | --- | --- |
| Claude (claude.ai) | 1 to 6 | The draft grew over three messages (`claude-4.png`, `claude-3.png`), 19,250 PKR, and was saved as order #10001. The second submit gave #10001 again (`claude.png`). In Neon there is one new order, with a draft ID, and 151 orders in all | 2026-12-31 |
| Claude (claude.ai) | 7 | 30 `clear_draft` calls: 20 worked and 10 got "Rate limit reached", with 29 down to 17 seconds to wait (`claude-2.png`). The calls arrived over about 12 seconds, not at the same moment; the same-moment case is in `test/draft.test.ts` | 2026-12-31 |
| ChatGPT (custom MCP server) | 1 to 5 | The draft grew over the messages (`chatgpt-3.png`, `chatgpt-4.png`). 4 Black Tea 1kg + 6 Dish Soap 1L = 10,080 PKR, saved as order #10002 for Lahore Traders (`chatgpt.png`). In Neon the order has a draft ID and the same total, and there are 152 orders in all | 2026-12-31 |
| ChatGPT (custom MCP server) | 7, first try | No result: ChatGPT stopped its own script with "Code Mode exceeded the maximum number of tool calls". This is a limit in ChatGPT, not in this server | 2026-12-31 |
| ChatGPT (custom MCP server) | 7, second try | 5 scripts of 6 `clear_draft` calls: 20 worked and 10 got "Rate limit reached" (`chatgpt-2.png`) | 2026-12-31 |
