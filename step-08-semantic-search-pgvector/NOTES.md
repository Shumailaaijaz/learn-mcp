# Step 08 notes: Search by Meaning with pgvector

Live server: https://learn-mcp-step-08.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 6 · total 7
Defence video: https://youtu.be/FJ_JNOscX8I

## What I built and how to run it

**From step 7 (copied, not new):** sign-in, companies and roles, the tenant router, the sales tables and tools.

**New in step 8:**

- **pgvector in Neon** (migrations 010 and 011): policy documents, one passage for each rule with its line and embedding, and descriptions for the products.
- **`search_sales_policy`:** up to three rules from the company's own policies, each with document, line and similarity. Below the threshold it abstains.
- **`find_products`:** products by what they are for, or by name.
- **`add_policy_document`:** for admins. A new version replaces the old one.
- **Policies for two companies** (`policies/`): the highest discount is 5% for Chota Distributor and 12% for Bara Retailer.
- **A question set** (`evals/retrieval.json`) that fails the build when the search gets worse (`.github/workflows/step-08-retrieval.yml` in the repo root).

The setup is the same as in step 7. New commands:

```bash
npm run db:migrate -- live         # every company's database
npm run embed -- live <shared or enterprise> <company ID> <chota-distributor or bara-retailer>
npm run eval:retrieval             # the question set with the real model
EMBEDDINGS=test npm run eval:retrieval    # as CI runs it: no account, no Workers AI
```

## How the search avoids made-up answers and leaks

The policy files hold business rules only, for the sales team. How the search is kept safe is written here, because text about it in the policies would come back as a search result.

- **It cites.** Every rule comes back with its document, line and similarity, so a person can open the policy and check it.
- **It abstains.** When no rule reaches the threshold (0.59 with the real model), the tool returns `abstained: true` and no rules, so the model has nothing weak to build an answer on.
- **It can still go wrong.** The model writes the final sentence, and a rule can be close to a question without answering it. On the live data, "Do you offer free delivery?" brings back Chota Distributor's rule about cash on delivery (0.626). The citation is how a person catches that.
- **One company can't read another's rules.** Forced row-level security on `policy_documents` and `policy_passages` hides them, even from a query that forgets its filter. The company comes from the sign-in token. `TENANCY.md` has the details, under "What step 8 adds".

## Retrieval results

26 December 2026, twelve questions, six for each company.

| | Real model (bge-m3) | Test embedder (CI) |
| --- | --- | --- |
| Found in the top three | 10 of 10 | 10 of 10 |
| Abstained when it should | 2 of 2 | 2 of 2 |
| Threshold | **0.59** | 0.25 |
| Closest off-topic question | 0.569 ("Do you deliver on Sundays?") | 0.067 |
| Weakest right rule | 0.672 | 0.314 |

- **Why 0.59:** it lies between the two. Shorter questions, tried by hand, gave right rules from 0.60, so a higher threshold would lose some of them.
- **It really fails when it should:** with a threshold that is too high, 0 of 10 were found. With one passage for a whole document, 2 of 10. Both times the command ended with an error.
- **Search by words:** for product names with a size, such as "Garam Masala 200g", search by meaning found 1 of 3 and search by words 3 of 3. So `find_products` uses both. The policy search doesn't need it.

## The vector index and the cost

- **At this size Postgres doesn't use the index.** `EXPLAIN` shows it reading the company's 12 rules and sorting them, in about 0.2 ms. That is exact.
- **At 3,000 rules in one company it did use it**, in a trial that was undone. From there the search is approximate, so run the question set again when a company grows.
- **Storage:** an embedding takes 4,100 bytes, and its rule about 70. The trial's 3,012 passages took 17 MB, and their index 24 MB. That is about 14 MB for each thousand passages.
- **Workers AI:** bge-m3 costs 1,075 neurons for a million tokens, and 10,000 neurons a day are free. A thousand rules of this length are about 20,000 tokens (an estimate), so about 22 neurons, or $0.0002.

## Tested in Claude and ChatGPT

27 December 2026, on the live server, with two accounts. Chota Distributor is on the shared tier, and Bara Retailer has its own Neon project.

- **Claude, as Chota Distributor:** asked for the biggest "rebate", it answered 5 percent (Discounts, line 3), although the policy says "discount" (`claude.png`).
- **Claude, a question the policies don't cover:** how many holidays staff get. It said that no rule was close enough, and gave no number (`claude-2.png`).
- **Claude, as Bara Retailer:** the same rebate question gave 12 percent (Discounts, line 3), that company's own rule (`claude-3.png`).
- **ChatGPT, as Bara Retailer:** the rebate question gave 12 percent, quoting line 3 of Discounts (`chatgpt.png`). For staff holidays it said the policies have no such rule (`chatgpt-2.png`).
- **ChatGPT, a product by what it is for:** something to deep-fry pakoras in gave Cooking Oil 5L at 3,100 PKR (`chatgpt-3.png`).

## My decisions

- **Chota Distributor ki credit limit 200,000 ke bajaye 100,000 PKR:** Chota Distributor abhi new company hai, to 200,000 tak ka qarza company par bojh ho sakta hai. Is liye main ne limit kam karna munasib samjha.
- **Zyada permissions wala Cloudflare token nahi banaya:** is mein security risk tha. Is liye token ko sirf Workers AI ke liye read aur write permission di.

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D, 11 D, 12 C, 13 C, 14 A, 15 A

Marked with the README's key: 15 of 15. These answer the questions as they stood before the bootcamp replaced them (this step's README at commit 2cd1433), so the letters don't match the newer questions.

## Reflection

- What I learned: Neon Postgres par pgvector se semantic search, Cloudflare Workers AI (bge-m3) embeddings, document/line-number citations, aur similarity threshold se abstain karwana seekha.
- What was hard, and how I got past it: Claude mein company badalne mein mushkil hui, confusion ho gayi thi. Password alag rakhna tha, aur cookies delete karni thin taake pehla sign-in hat jaye.
- What I will learn next on my own: Step 09 mein Generative UI, interactive widgets, aur rich front-end MCP Apps build karna seekhna chahungi.
