# Testing the bulk import (step 12)

Live server: `https://learn-mcp-step-12.shumaila-stockroom-2.workers.dev/mcp`

One company with the 150 demo orders. The two sample files have old orders at the prices of that time, and a few rows that are wrong on purpose.

| File | For | Rows | A right answer | Wrong on purpose |
| --- | --- | --- | --- | --- |
| [samples/old-orders-claude.csv](samples/old-orders-claude.csv) | Claude | 10 | 7 saved, 3 failed | Row 4: the customer's name is misspelled. Row 6: the date is 15/05/2024. Row 9: the quantity is -3 |
| [samples/old-orders-chatgpt.csv](samples/old-orders-chatgpt.csv) | ChatGPT | 8 | 6 saved, 2 failed | Row 4: there is no Green Tea 1kg. Row 7: the date is in 2029 |

Rows are numbered as in a spreadsheet: the header is row 1.

## Prompts

1. `Use step-12-stockroom. Import these old orders with bulk_import_orders. Pass the text exactly as it is and don't fix anything:` and then the text of the file.
2. After about 30 seconds: `Check the import status. How many rows are saved, and which rows failed and why?`

## The queues

```bash
npx cf queues list                         # the IDs of the two queues
npx cf queues metrics get <queue ID>       # what is waiting
```

## Results

| Client | Result | Date |
| --- | --- | --- |
| Claude (claude.ai) | Import `3bdb1561…`: 7 saved, 3 failed, rows 4, 6 and 9 with the right reasons (`claude.png`, `claude-2.png`) | 2026-12-31 |
| ChatGPT (custom MCP server) | Import `f0d627e4…`: first 8 rows queued and none saved (`chatgpt.png`), then 6 saved and 2 failed, rows 4 and 7 (`chatgpt-2.png`) | 2026-12-31 |

In Neon there are 13 new orders, each with the date, customer, product, quantity and price of its row in the file, and 163 orders in all. Afterwards `cf queues metrics get` showed a backlog of 0 for the import queue and 0 for the dead-letter queue.
