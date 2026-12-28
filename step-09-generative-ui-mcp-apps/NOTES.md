# Step 09 notes: Generative UI with MCP Apps

Live server: https://learn-mcp-step-09.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 5 · total 6

## What I built and how to run it

**From step 8 (copied, not new):** sign-in, companies and roles, the sales tables and tools, and the policy search.

**New in step 9:** three React widgets that open inside the chat.

| Widget | Opened by | What it does |
| --- | --- | --- |
| Orders table | `list_orders` | Shows the orders. Next and Previous call `list_orders` again for another page |
| Sales chart | `get_sales_summary` | Columns for months, bars for products or customers |
| Order form | `open_order_form` (new, reads only) | Save order calls `create_order` from inside the widget |

- **One file for each widget:** `npm run build:widgets` puts the React code and the styles into one HTML page, which the server offers as a `ui://` resource. `dev`, `test` and `deploy` run it first.
- **Standard APIs only:** `@modelcontextprotocol/ext-apps`, with nothing that only Claude or only ChatGPT has.
- **How the form saves:** the widget asks the chat app to call `create_order`, and the app sends the call to the server. The server checks the user and their company again, as for any other call. Then the widget tells the model which order was saved.
- **Without screens:** every tool also returns text, so it still works in an app that shows no widgets.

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

## Tested in Claude and ChatGPT

28 December 2026, on the live server, on the web and in the light theme, as Chota Distributor unless it says otherwise. The full checklist, with the tests we haven't run, and what differs between the two apps, is in [TESTING.md](TESTING.md).

- **Claude:** the orders table (`claude.png`), the sales chart (`claude-2.png`), and order #10003 saved with the form (`claude-3.png`).
- **ChatGPT:** the orders table (`chatgpt.png`), the sales chart (`chatgpt-2.png`), and order #10004 saved with the form (`chatgpt-3.png`).
- **The other company:** connected to Claude as Bara Retailer, the table showed 150 orders, without #10003 and #10004 (`claude-4.png`).
- **In Neon:** both orders are there once, and only for Chota Distributor.
- **Asking first:** neither app asked for approval on Next or Save order.
- **A mistake the test found:** with more than 12 months of sales, the chart left out the newest month unless the model asked for more rows. Now the latest months are kept, and a test checks it.

## Tenant isolation

A widget holds no company ID and has no rights of its own. Every tool that it calls takes the company from the sign-in token and checks the membership again. The cross-tenant tests cover the new tool and the calls that the widgets make. `TENANCY.md` has the details, under "What step 9 adds".

## My decisions

- **Step 9 ke liye Neon ki nayi branch nahi banayi:** Claude ne `step-09` branch banane ka kaha tha. Main ne mana kiya, kyunke is step mein sirf interactive table, chart aur form banane thay. Is liye step 9 step 8 ke databases istemal karta hai, aur koi branch delete nahi karni pari. Jab tak step 9 grade na ho, step 8 ke databases aur branches delete nahi karne.

## Practice

Practice: 1 B, 2 C, 3 B, 4 B, 5 C, 6 C, 7 B, 8 B, 9 A, 10 D, 11 D, 12 C, 13 B, 14 C, 15 A

Marked with the README's key: 15 of 15.

## Reflection

- What I learned: Chat ke andar saaday text ya plain tables ki bajaye interactive React screens (widgets) dikhana seekha. Teeno main screens banayein: ek Orders Table, ek visual Sales Chart, aur ek Order Form jahan se user chat mein hi naya order submit kar sakta hai. Yeh screens aisi banayi gayi hain jo Claude aur ChatGPT dono ke chat window ke andar bina kisi web app ke direct render hoti hain.
- What was hard, and how I got past it: Model ko yeh samajhana mushkil tha ke user ke dekhe gaye sawal par kaun si screen (table, chart, ya form) dikhani hai, aur yeh confirm karna ke widget dono major clients (Claude & ChatGPT) mein sahi chale. Hal: tool aur widget ki descriptions ko bilkul saaf aur clear likha taakay model sahi screen select kare, aur standard MCP Apps SDK (`@modelcontextprotocol/ext-apps`) ka istemal kiya taakay dono clients mein screen easily render ho sake. Claude ko yeh samjhana bhi mushkil tha ke is step mein Neon ki nayi branch nahi banani. Phir main ne samjhaya to wo samajh gaya.
- What I will learn next on my own: Step 10 mein hum AI model ko mazeed intelligent workflows aur specialized capabilities dene ke liye Skills over MCP seekhenge.
