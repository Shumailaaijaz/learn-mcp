# Step 04 notes: Adding Authorization with Better Auth and D1

Live server: https://learn-mcp-step-04.shumaila-stockroom.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 2 · total 3
Defence video: https://youtu.be/Mg_INvVNquM

## What I built and how to run it

**From step 3 (copied, not new):** the four notes tools, the `note://{id}` resource and the `summarize_notes` prompt.

**New in step 4:**

- Nobody can use `/mcp` without signing in. Better Auth runs the sign-in inside this Worker, and D1 keeps the users, companies and connected apps.
- Every user belongs to a company with a role. The first sign-in creates a personal company, with the user as its admin.
- Each user sees only their own notes. Every key in KV is `org:<orgId>:user:<userId>:note:<noteId>`.
- A new tool, `list_company_members`, works only for admins. A member gets a clear 403 message.
- Its own KV namespace (`learn-mcp-step-04-notes`) and D1 database (`learn-mcp-step-04-auth`).

```bash
npm install
cp .dev.vars.example .dev.vars   # then put your own random secret in it
npm run migrate:local
npm run typecheck
npm test
npm run dev                      # http://localhost:5173
npm run migrate:remote           # before the first deploy
npm run deploy
```

## How one call works

1. Claude calls `/mcp` without a token. The server answers 401 with the address of its sign-in details.
2. Claude opens the sign-in page. The person signs in, chooses a company if they have several, and presses Allow.
3. Claude gets a token. It is signed by our server, works only for this `/mcp` address, and holds the user ID and the company ID.
4. On every call, `src/caller.ts` checks the token, then looks up the person's role in D1.
5. The tool gets the caller from there. No tool takes a user ID or company ID as input.

## My decisions

Sign-in email aur password se rakhungi, Google/GitHub se nahi, kisi teesri company par depend nahi karna chahti.

## How Claude and ChatGPT identify themselves

Checked against the live server on 22 December 2026: both use a Client ID Metadata Document, so neither has to register first.

| App | Its document |
| --- | --- |
| Claude | https://claude.ai/oauth/mcp-oauth-client-metadata |
| ChatGPT | https://chatgpt.com/oauth/client.json |

The server fetches these documents only from `claude.ai` and `chatgpt.com`, because fetching any address a stranger gives is risky. Other apps use Dynamic Client Registration, the older way, which stays on as a fallback.

## Tested in Claude and ChatGPT

23 December 2026, with one account in both apps:

- **Claude:** signing in (`claude-sign-in.png`), saving a note and listing it (`claude.png`), and `list_company_members` as admin (`claude-2.png`, email covered).
- **ChatGPT:** allowing access (`chatgpt-sign-in.png`, email covered), then listing the note that was saved from Claude (`chatgpt.png`). The connector is picked with `@`.
- In Claude the first list came back empty and the note appeared about a minute later, because KV lists can be up to a minute behind.

## Security review

| Checked | Result |
| --- | --- |
| Tokens | Signature, issuer, expiry and address are checked on every call. A changed token gets 401 (tested) |
| Role and membership | Read from D1 on every call. A removed member gets 403 at once and can't renew their token (tested) |
| Redirect addresses | Only the exact address an app registered. The consent page shows where the browser will return (tested) |
| Metadata fetcher | Refuses 301, 302, 303, 307 and 308, and lets 304 through (tested) |
| Secrets | `BETTER_AUTH_SECRET` is stored in Cloudflare, and `.dev.vars` is git-ignored |
| Password guessing | Sign-in tries are limited, and counted in D1 (tested) |
| List-changed messages | Removed. They went to every open connection, so one company could tell when another saved a note |

**Known limits:** emails are not verified yet, so invitations can't be accepted, and there is no password reset. Anyone can create an account, but they only get their own empty company.

## Practice
1.B, 2.c, 3.D, 4.A, 5.B, 6.C, 7.A, 8.D, 9.C, 10.A, 11.B, 12.D, 13.c, 14.B, 15.A


## Reflection

- What I learned: Server ne mujhe dono jagah, yani Claude mein aur ChatGPT mein, ek hi user ke taur par pehchan liya.
- What was hard, and how I got past it: Maine Claude par login ka screenshot nahi liya tha, jo ke zaroori tha. Phir login page ki cache file delete ki, connector ko disconnect kiya, phir dobara connect kar ke image li.
- What I will learn next on my own: Aage relational database seekhna hai.
