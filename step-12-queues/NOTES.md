# Step 12 notes: Background imports with Queues

Live server: https://learn-mcp-step-12.shumaila-stockroom-2.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 6 · total 7

## What I built and how to run it

**From step 11 (copied, not new):** sign-in, companies and roles, the sales tools, the policy search, the widgets, the two skills, and the draft order with its write limit.

**New in step 12:** a company admin can import up to 500 old orders from CSV text. The tool answers at once, and the rows are saved in the background.

| Part | What it does |
| --- | --- |
| `bulk_import_orders` | Checks the header and the size, notes the import in Neon, puts the rows on a queue in messages of 50, and returns an import ID |
| The consumer | Checks who asked, then each row, and saves the good ones at the price in the file. A bad row gets a reason |
| The dead-letter queue's consumer | Gives a reason to the rows of a message that failed every time, so the import still finishes |
| `get_import_status` | Rows saved, rows failed grouped by problem with example rows, and whether it has finished |

- **A message that comes twice makes no second order:** each row's result is saved together with its order, under the import ID and row number.
- **A file that is sent twice makes no second order either:** `order_ref`, the company's own order number, is unique for each company.
- **One row is one order of one product.** An invoice with two products needs two order_refs, such as INV-1001-A and INV-1001-B.
- **What is tried again:** only errors that may pass, such as a database that doesn't answer. A bad row, a person who lost the right, and a message that fits no import are not.

```bash
npm install
npm run dev              # builds the widgets, then runs the server locally
npm test
npm run deploy
```

The Hyperdrive configs and the sign-in secret are made once, in your own terminal, with `npm run live:setup`. This step runs on a second Cloudflare account, because the first one has no room for more Hyperdrive configs.

## When clients support file uploads

Today the CSV is text inside the tool call, so it goes through the model and has to stay small: 500 rows and 100 KB. MCP's File Uploads extension is still a draft. With it, `bulk_import_orders` would first give the client a pre-signed address in Cloudflare R2, under a key that starts with `org:<orgId>:`, and the file would go there directly. The tool would then take the upload's ID in place of the CSV, check that the key belongs to the caller's company, and read the file from R2. The queue, the consumer and the status would stay as they are.

## Tenant isolation

Every message carries the company and the user from the sign-in token, and no role. The consumer checks that the import belongs to them, and looks up the role again before each group of 10 rows. [TENANCY.md](TENANCY.md) has the details and the tests.

## Tested

[TESTING.md](TESTING.md) has the prompts, the sample files and the results. All 216 automatic tests pass.

## My decisions

**Where the price comes from: the file.** Pichhle saal ke orders tareekhi business records (historical financial transactions) hotay hain. Agar hum aaj ke catalog ki mehngi qeemat lagayein ge, toh pichhle saal ki asal sales revenue, accounting audit, aur customer invoices ka record bilkul ghalat ho jaye ga. Is liye order create karte waqt historical data ki qeemat hamesha CSV file se hi li jaati hai.

**Who may import: only an admin.** Daily routine ka ek single order banana ek regular sales activity hai jo Step 6 ke mutabiq har team member kar sakta hai. Lekin Bulk Import hazaaron records ko ek saath database mein insert karta hai. Yeh ek high-impact aur sensitive operation hai jo pure store ke data, catalog, aur financial reports ko mutassir kar sakta hai. Is liye security aur authorization (Least Privilege Principle) ke tehat Bulk Import ko strictly Admin / Owner role tak hi mehdood rakha jata hai.

**A file with a few bad rows: save the good ones.**

1. **Business Ka Kaam Nahi Rukta:** 97 sahi orders foran database mein save ho jaate hain aur business processing shuru ho jaati hai. Agar poori file reject kar di jaye toh 3 choti ghaltiyon ki wajah se 97 sahi business orders bhi ruk jayein ge.
2. **Waqt Aur Mehnat Ki Bachat:** Customer ko dobara poori 100 rows ki file nahi bhejni parhti. User `get_import_status` se specific failed rows ke reasons dekh kar sirf un 3 ghalat rows ko sahi karke re-submit kar sakta hai.

**An admin who is removed while the import runs: the rest stops, and what is saved stays.**

1. **Baqi 300 rows kyun ruk jayein:** Jab admin ko nikal diya gaya, toh us ki permissions khatam ho gayin. Agar system 300 rows banne deta, toh ek aise shakhs ke naam par database mein nayi entries banti rehtin jo company ka hissa hi nahi raha.
2. **Pehle se save 200 rows kyun rahein:** Pehli 200 rows us waqt save hui thin jab banda authorized admin tha. Woh valid business transactions hain. Unhein delete karne se sahi record mit jaye ga aur accounting kharab hogi.

**300 failed rows: grouped by problem.** Sirf "300 fail" kehne se user ko pata nahi chalega ke ghalati kya hai. Jabki wajah group karne se user ko foran samajh aa jata hai ke 280 rows mein customer name ki ghalati hai aur 20 rows mein date format ki. Har wajah ke saath 2-3 sample row numbers dene se user file khol kar foran pehchaan sakta hai ke kaun sa data sahi karna hai.

## Practice

Practice: 1 B, 2 B, 3 C, 4 D, 5 B, 6 B, 7 C, 8 A, 9 D, 10 B, 11 A, 12 D, 13 A, 14 B, 15 C

Marked with the README's key: 11 of 15.

## Reflection

- What I learned: Cloudflare Queues ke zariye heavy data imports ko batching, at-least-once delivery, retries aur Dead-Letter Queues (DLQ) ke sath background mein asynchronous process karna seekha.
- What was hard, and how I got past it: User ki permissions mid-import revoking check (runtime authority) aur idempotent consumer writes (`import_id` + `row_number`) implement karna mushkil tha; isay token-based tenant envelope aur database security checks se hal kiya.
- What I will learn next on my own: Step 13 mein Cloudflare Workflows ke zariye multi-step stateful workflows aur durable jobs build karna seekhna chahungi.
