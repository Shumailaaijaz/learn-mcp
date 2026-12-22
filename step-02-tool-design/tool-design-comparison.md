# One tool, designed badly and well

Both tools save a note about a customer. The bad one is `process` in [src/bad-example.ts](src/bad-example.ts), which is never part of the live server. The good one is `create_note` in [src/index.ts](src/index.ts).

The model never reads our code. It sees only a tool's name, description and input schema, so those decide whether it calls the tool correctly.

| | Bad: `process` | Good: `create_note` | Why the good one is called correctly more often |
|---|---|---|---|
| **Name** | Could mean anything | Says the action and the thing | It uses the user's own word, "note". Some clients search tool names for the user's words, so `process` may never be found. |
| **Description** | None | Says what it does, when to use it, and that it can't change an existing note | The model can tell it apart from `list_notes`, `get_note` and `delete_note`. |
| **Main input** | `data`, of any kind | `account` and `body`, both required, with length limits and examples | The model knows which fields to fill in. With `data` it has to guess the field names our code expects. |
| **Choices** | `type`, any text | `tag`, one of five fixed values, each explained | The model can't invent "pricing" one day and "quote" the next, so filtering by tag works. |
| **Wrong input** | Accepted, then crashes with a message such as "Cannot read properties of undefined" | Refused before our code runs, with the field that is wrong | The model can correct that field and try again. |
| **Result** | `ok` | The note's ID, as text and as structured content | The model can read or delete that note next. |
| **Hints** | None | Not read-only, not destructive | Claude or ChatGPT can decide when to ask the user first. |

## Example

A sales rep says: "Note that Ali at Karachi Foods wants a price list on Friday."

- **Good:** `create_note` with `account: "Karachi Foods"`, `body: "Ali wants a price list on Friday."` and `tag: "price_request"`.
- **Bad:** the model may skip `process`, because nothing says it saves notes. If it does call it, it might send `data: "Ali wants a price list"`. The schema accepts that, and then the code crashes because it expected `data.customer.name`.

This comparison is reasoning from the two designs, not a measurement. The test prompts for this step, in Claude and ChatGPT, show how the good tools do in practice.
