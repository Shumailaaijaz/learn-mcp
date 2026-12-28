# Testing the widgets in Claude and ChatGPT

Write the result in the last columns: OK, or what you saw. "Desktop" is Claude Desktop, and "Web" is claude.ai. Do it as Chota Distributor, or any company that has the 150 demo orders. An empty cell means that we haven't run that test there.

## 1. Rendering: does the right screen appear?

| # | Prompt | You should see | Web | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | Show me the orders from November 2026. | Orders table: number, date, customer, products, total. 12 orders, so no Next button | OK, 28 December, light theme (the prompt named the server) | | |
| 2 | How are our sales going month by month? | Sales chart with a column for each month | OK, 28 December, light theme: 12 months, 4,378,160 PKR, the same total as the orders table. November is 352,210 PKR, as in test 1 | | OK, 28 December, light theme: 13 months, 4,379,420 PKR. The chart is right, but ChatGPT's own text called February (276,130) the lowest month. It is March (272,260), checked in Neon |
| 3 | What are our best-selling products? | Sales chart with bars, highest first | | | |
| 4 | I want to add a new order. | Empty order form | OK, 28 December, light theme | | OK, 28 December, light theme |
| 5 | New order for Karachi Foods, dish soap. | Order form with the customer chosen, and the product chosen or named as "Not in the list" | | | |
| 6 | What is our revenue by city? | Text only, no screen | | | |

## 2. Theming

| # | Do this | You should see | Web | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 7 | Set the app to light, then to dark, with a table, a chart and a form open | All text easy to read in both, and no white box in dark | | | |
| 8 | Make the window as narrow as a phone | The table scrolls sideways inside its own box, and nothing is cut off | | | |

## 3. Tool callbacks: the widget calls the server through the host

| # | Do this | You should see | Web | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 9 | Ask: Show me all our orders. In the table press Next, then Previous | Older orders, then the first page again. Write down whether the app asks you to approve the call | Next: OK, 28 December, 1 to 20 then 21 to 40 of 150. The prompt didn't name the server, and Claude picked the table itself. Claude asked for approval once at the start, not on Next. Previous: not checked yet | | Table: OK, 28 December, Free plan, light theme: 151 orders worth 4,379,420 PKR, with #10003 on top. Next: OK, 51 to 100 of 151, and ChatGPT didn't ask. Previous: not checked yet |
| 10 | In the order form choose a customer, one product and a quantity, and press Save order **once** | A receipt with an order number. Write down whether the app asks first | OK, 28 December: #10003, Karachi Foods, 3 x Dish Soap 1L, 1,260 PKR. Claude asked when it opened the form (Allow once), not on Save order. In Neon the order is there once, for Chota Distributor only | | OK, 28 December: #10004, Karachi Foods, 2 x Dish Soap 1L, 840 PKR. No question on Save order. In Neon it is there once, for Chota Distributor only |
| 11 | Then ask: What did I just save? | The same order number. If the model doesn't know, the app didn't pass on the widget's message | OK, 28 December: #10003 with the right customer, product and total. Claude also called list_orders, so this alone doesn't prove that the widget's message arrived | | OK, 28 December: #10004, with the right customer, total and date, as text and without a table |
| 12 | Ask: Show me the latest orders. | The new order at the top, once | | | |
| 13 | Close the chat and open it again | The receipt, or an empty form if the app doesn't keep a widget's state. Don't save again | | | |

## 4. Error and empty states

| # | Do this | You should see | Web | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 14 | Show me orders from customer Nobody At All. | "No orders match." | | | |
| 15 | In the form, clear the quantity | "Quantities are whole numbers…", and Save order is off | | | |
| 16 | New order for Moon Traders, 2 Moon Dust. | The form opens and says that both names are not in the list, or the chat says that they don't exist. Nothing is saved | | | |
| 17 | Open a table, turn off the internet, press Next | "The next page did not load", and Next works again when the internet is back | | | |

## 5. Tenant isolation

| # | Do this | You should see | Web | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 18 | Connect as the other company and repeat 1 and 4 | Only that company's orders, customers and products | Table: OK, 28 December, as Bara Retailer: 150 orders worth 4,378,160 PKR, without #10003 and #10004, which Chota Distributor had saved before. Claude named the company, "Bara Retailer", and Next worked: 21 to 40 of 150. Form: not opened | | |

## What differs between the clients

Checked against the docs on 28 December 2026. Nothing here has been confirmed by our own test until the last column says so.

| Topic | Claude | ChatGPT | Our test |
| --- | --- | --- | --- |
| Approval when a widget calls a tool | The user [isn't asked](https://claude.com/docs/connectors/building/mcp-apps/app-tools) when a view calls its own server's tools. So Save order saves at once | The [page we read](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt) doesn't say | Claude web: asked when the model opened the table and the form, not on Next or Save order. ChatGPT web: didn't ask on Next or Save order |
| Telling the model what happened in a widget | Not covered in the pages we read | `ui/update-model-context`, which our form uses, is the [recommended way](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt) | Both knew the order. ChatGPT also showed a "Context" chip in the message box after the save, probably our form's message. Claude showed none, and called list_orders to answer |
| Opening an old chat again | A view [starts from its HTML again](https://claude.com/docs/connectors/building/mcp-apps/app-tools), so the form may be empty | It has a widget state of its own, through an API that only ChatGPT has. We don't use it, so the form may be empty | |
| A changed widget after a deploy | Not covered in the pages we read | It is advised to [treat the `ui://` address as a cache key](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt), so an old page may stay until the address changes | |
| Colours and fonts from the app | Not covered in the pages we read | Not covered in the pages we read. Our widgets have their own colours to fall back on | |
| Orders on a page | Not covered in the pages we read | Not covered in the pages we read | Claude showed 20, our default. ChatGPT showed 50, the most we allow, so the model must have asked for 50 |

If a changed widget still looks old, refresh the connector or connect again, and start a new chat.
