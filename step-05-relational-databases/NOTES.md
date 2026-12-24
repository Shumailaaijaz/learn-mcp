# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 2 · at home 3 · total 5

## What I built and how to run it

**From step 4 (copied, not new):** sign-in with Better Auth and D1, companies and roles, and `list_company_members`.

**New in step 5:**

- The server reads a sales database in Neon Postgres. D1 keeps only the sign-in data.
- Four numbered migrations load a messy sales spreadsheet and turn it into five clean tables.
- Three read-only tools: `answer_business_question` (ten named questions), `describe_schema` and `compare_designs`. The model never writes SQL.
- The notes tools, resource and prompt are gone. They still work on the step 4 server.
- Its own D1 database (`learn-mcp-step-05-auth`) and Neon branches (`step-05` for the live server, `step-05-dev` for experiments and tests).

```bash
npm install
cp .env.example .env               # then put in the two Neon connection strings
cp .dev.vars.example .dev.vars     # then put in a random secret and the dev connection string
npm run migrate:local              # sign-in tables, on this computer
npm run db:migrate -- dev          # sales tables, on the dev branch
npm run typecheck
npm test                           # makes its own Postgres database, and deletes it afterwards
npm run dev                        # http://localhost:5173
npm run migrate:remote             # before the first deploy
npm run db:migrate -- step05
npm run secrets                    # once: stores the two secrets in Cloudflare
npm run deploy
npm run db:seed -- step05 <company ID>   # the ID is in D1, table "organization"; copies the demo sales into one company
```

## Words used here

| Word | Meaning | Example here |
| --- | --- | --- |
| Table and row | A table holds one kind of thing. A row is one of them | `customers`; Karachi Foods is one row |
| Primary key | The columns that identify one row | `(org_id, customer_id)` in `customers` |
| Foreign key | Columns that point to a row in another table | `(org_id, customer_id)` in `orders` points to `customers` |

## From the spreadsheet to 3NF

`staging.flat_sales` has 311 rows for 150 orders. Every row repeats the customer's name, email and city, and the product's name, category and price. That causes three kinds of trouble:

- **Update anomaly:** Karachi Foods moved to Hyderabad, but only some of its rows were changed, so it has two cities.
- **Insert anomaly:** a new product, Olive Oil 1L, can't be recorded until someone buys it, because every row needs an order.
- **Delete anomaly:** Gilgit Organics ordered once. Delete that order, and the customer is gone too.

### 1NF: one value per cell (`002_first_normal_form.sql`)

- **Broken by:** `product_name`, `category_name`, `unit_price` and `quantity`. Six rows hold lists, such as `Mango Juice 1L, Turmeric 500g` with the prices `320, 480`.
- **Fix:** one row per product on an order. The 311 rows become 321. The key is `(org_id, order_id, product_name)`, and prices become real numbers.

### 2NF: every column depends on the whole key (`003_second_normal_form.sql`)

- **Broken by:** `order_date` and the customer columns, which depend only on the order, and `category_name`, which depends only on the product.
- **Fix:** separate tables for orders, products and order lines. Only `quantity` and `unit_price` need both parts of the key.
- Green Tea 250g was filed under both `Drinks` and `Beverages`. The newest order decides: `Beverages`.

### 3NF: no column depends on another non-key column (`004_third_normal_form.sql`)

- **Broken by:** `customer_name` and `customer_city` in the orders table. They depend on the customer's email, not on the order.
- **Fix:** a `customers` table with one row per customer, using the city from the newest order. Orders point to it by key.
- `categories` also gets its own table. Strictly, 3NF doesn't need that, but it gives each category one spelling.

### The copy kept on purpose

`order_items.unit_price` looks like a repeat of `products.price`, but it is a different fact: the price on the day of the sale. If the catalog price changes tomorrow, last year's revenue must stay the same (tested).

### The company in every key

`org_id` is part of every primary key and every foreign key. An order line of one company can't point at another company's order, because Postgres refuses it (tested).

## ER diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "is sold in"
    categories ||--o{ products : groups
    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "unique in a company"
        text city
    }
    categories {
        text org_id PK
        int category_id PK
        text name "unique in a company"
    }
    products {
        text org_id PK, FK
        int product_id PK
        int category_id FK
        text name "unique in a company"
        numeric price "today's price"
    }
    orders {
        text org_id PK, FK
        int order_id PK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        int order_id PK, FK
        int product_id PK, FK
        int quantity
        numeric unit_price "price on the day of sale"
    }
```

## Tested in Claude and ChatGPT

24 December 2026, on the live server:

- **Claude:** the design of the database (`claude-2.png`), the best three customers of November (`claude.png`), and why Karachi Foods had two cities. The spreadsheet gave Karachi 972,550 PKR and Hyderabad 951,215. The clean tables give Hyderabad 1,405,045 and Karachi 604,575.
- **ChatGPT:** signed in with the same account, so it reads the same company. It gave the same three customers and amounts (`chatgpt.png`) and the same five tables (`chatgpt-2.png`).

**Known limits:** the server connects as the database owner, so only its own SQL and read-only transactions protect the data. Step 6 adds a limited role, row-level security and Hyperdrive. A customer's old city is not kept, so past orders count under the new one.

## My decisions

Purana shehar bhi mehfooz rakhein: Taakay purani sales reports ki historical accuracy kharab na ho, chahay is ke liye audit/history table alag se banana paraye.

**Status:** this is decided but not built yet. This version keeps only the customer's newest city. The city history table is separate work, to come in a later step.

## Practice
Practice: 1 C, 2 A, 3 D, 4 B, 5 A, 6 C, 7 B, 8 D, 9 A, 10 C, 11 D, 12 C, 13 B, 14 B, 15 A


## Reflection

- What I learned: Neon Postgres database ko Cloudflare Worker se connect karke sales data ko 1NF, 2NF, 3NF mein normalize karna aur org_id ke zariye tenant security seekhi.
- What was hard, and how I got past it: Database normalize karne ke baad purani sales prices maintain karna mushkil tha, jise order_items mein unit_price ki intentional copy rakh kar hal kiya.
- What I will learn next on my own: Step 06 mein Cloudflare Hyperdrive connection pooling, write tools, aur database Row-Level Security (RLS) seekhna chahungi.
