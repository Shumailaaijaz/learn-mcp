# Step 11 notes: Per-user state with Durable Objects

Live server: https://learn-mcp-step-11.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 5 · total 6

## What I built and how to run it

**From step 10 (copied, not new):** sign-in, companies and roles, the sales tools, the policy search, the widgets and the two skills.

**New in step 11:** a Durable Object called `UserState`, one for each person in each company. It holds a draft order and a count of write calls.

| Tool | What it does |
| --- | --- |
| `add_to_draft` | Adds products, the customer or the date, over as many messages as the user needs |
| `view_draft` | Shows the draft with today's prices |
| `clear_draft` | Takes off one product, or deletes the draft |
| `submit_draft` | Saves the draft as an order in Neon, then clears it |

- **One draft, one order:** each draft has an ID from the start, and Neon allows one order for each ID (migration 013). A repeated submit gets the first order back.
- **Write limit:** 20 calls in any 60 seconds, for all nine tools that write together. The error says how many seconds to wait.
- **Clean-up:** an alarm deletes a draft 24 hours after its last change. With no calls, the object leaves memory, its storage stays, and the alarm wakes it.
- **Still stateless:** `/mcp` uses `createMcpHandler`. The object belongs to the person and not to an MCP session, so a draft started in Claude is there in ChatGPT.

```bash
npm install
npm run dev              # builds the widgets, then runs the server locally
npm test
npm run deploy
```

The Hyperdrive configs and the sign-in secret are made once, in your own terminal, with `npm run live:setup`.

## Tenant isolation

The object's name is made from the company and the user in the sign-in token (`org:<orgId>:user:<userId>`), never from a tool's input. [TENANCY.md](TENANCY.md) has the details and the tests.

## Tested

[TESTING.md](TESTING.md) has the prompts and the results of 31 December 2026. In Claude, order #10001 (19,250 PKR) was built over three messages, and a second submit made no second order. In ChatGPT, order #10002 came to 10,080 PKR. Both are in Neon with the same totals. In each app, 20 of 30 quick `clear_draft` calls worked and 10 got "Rate limit reached". All 182 automatic tests pass.

## My decisions

**Where the draft order lives.** Yeh adhoora (draft) order Durable Object mein save rehna chahiye. Wajah:

- **Per-User Isolation & Strong Consistency:** Durable Object har user ke liye ek dedicated aur strongly consistent store hota hai, jahan multiple messages aur tool calls ke zariye draft order ko bina kisi data loss ya lag ke safely update kiya ja sakta hai.
- **Sahi Tool Ka Intikhab (Right Tool for the Job):** Workers KV mein data thodi der ke liye out-of-date ho sakta hai, aur Neon faqat final/pakke business records store karne ke liye hota hai. Is liye short-lived drafts ke liye server ke bilkul saath maujood Durable Object hi sab se munasib jagah hai.

**What a repeated submit does.**

1. **Kaise pata chale:** Har draft order ke paas shuru se ek unique Draft ID (ya Idempotency Key) hoti hai. Jab dobara `submit` ki request aati hai, toh server Neon database mein check karta hai aur dekhta hai ke iss `draft_id` wala order pehle se recorded hai.
2. **Server kya kare:** Naya duplicate order create karne ke bajaye, server purani order confirmation wapas bhej dega aur Durable Object se draft ko clear kar dega.

## Practice

Practice: 1 A, 2 D, 3 A, 4 A, 5 B, 6 D, 7 C, 8 D, 9 D, 10 A, 11 B, 12 C, 13 D, 14 A, 15 D

Marked with the README's key: 15 of 15.

## Reflection

- What I learned: Cloudflare Durable Objects ke zariye per-user state (draft orders aur rate limits) manage karna seekha, aur stale drafts ko saaf karne ke liye automated 24-hour alarms set kiye.
- What was hard, and how I got past it: User IDs ke zariye strict multi-tenant isolation aur exact rate-limit counters maintain karna mushkil tha; isay token-based naming (`org:<orgId>:user:<userId>`) aur automated unit tests se hal kiya.
- What I will learn next on my own: Step 12 mein Cloudflare Queues ke zariye background jobs, asynchronous processing, aur retry mechanisms build karna seekhna chahungi.
