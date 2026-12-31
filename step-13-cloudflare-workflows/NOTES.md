# Step 13 notes: Durable jobs with Cloudflare Workflows

Live server: https://learn-mcp-step-13.shumaila-stockroom-2.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 1 · at home 3 · total 4

## What I built and how to run it

**From step 12 (copied, not new):** sign-in, companies and roles, the sales tools, the policy search, the widgets, the two skills, the draft order with its write limit, and the bulk import on a queue.

**New in step 13:** a yearly sales report that is made in saved steps, waits up to 3 days for an admin, and is then published to the whole company.

| Part | What it does |
| --- | --- |
| `start_sales_report` | Notes the report in Neon, starts a Workflow run and returns its run ID right away |
| `get_report_status` | The current step, the reason if it stopped, and the figures when they are ready |
| `approve_report` | Sends the approval to the waiting run. Only for an admin |
| The Workflow (`src/report-workflow.ts`) | Prepares, reads the year's orders in pages of 100, saves a draft, waits for the approval, checks both people again and publishes |

- **After a crash** the run starts again from the top, but finished steps give back their saved result and are not run again.
- **Every step may run twice.** The steps that read orders keep to the limits that the first step fixed. The steps that write move a report from one state to the next, and find nothing to do the second time.
- **While it waits, the run sleeps.** It uses no computer time, and a new deploy doesn't end the wait. After 3 days without an approval, the report is closed as `expired`.
- **The status is in Neon and not only at Cloudflare,** because the free plan forgets a finished run after 3 days, and Cloudflare doesn't tell the server which step a run is at.
- **Limits of the free plan that matter here:** 10 ms of computing in a step, 1,024 steps in a run and 3,000 steps a day. That is why a page has 100 orders.

```bash
npm install
npm run dev              # builds the widgets, then runs the server locally
npm test
npm run deploy
```

The Hyperdrive configs and the sign-in secret are made once, in your own terminal, with `npm run live:setup`. Like step 12, this step runs on my second Cloudflare account.

## Tenant isolation

Every run carries the company and the user from the sign-in token, and no role. Each step looks up the membership again, and the last step also checks that the approver is still an admin. Another company's run ID gets the same answer as one that doesn't exist. [TENANCY.md](TENANCY.md) has the details and the tests.

## Tested

[TESTING.md](TESTING.md) has the prompts and the results. All 233 automatic tests pass, run in parts. One older test of the policy search (the vector index, in `test/policies.test.ts`) failed once and passed when the file was run again. A vector index finds nearly the nearest rows, not always exactly the nearest.

## My decisions

**Who may start a report: every member.** Report shuru karna faqat aik background data analytics job trigger karna hai jo database se read karta hai. Iss se kisi business record mein tabdeeli nahi aati, iss liye access sab members ke paas hona chahiye.

**Who sees it: before publishing, the person who started it and the admins. After that, everyone in the company.** Jab tak report draft status mein hai, usay sirf relevant log hi review karein. Publish hone ke baad woh official company financial document ban jaati hai, iss liye poori team dekh sakti hai.

**An admin may approve their own report.** Chhoti companies mein aksar aik hi Owner ya Admin hota hai. Agar self-approval ko block kar diya jaye toh workflow kabhi complete nahi ho payega aur testing ke liye bhi doosra admin account banana parega.

**The wait: 3 days.** Agar 3 din tak Admin approval na de toh Workflow automatically timeout ho kar "Refused / Expired" mark ho jata hai taakay un-approved ya abandoned jobs system par bojh na banein.

**The year is the calendar year, and asking again returns a report that is on its way, but makes a new one after it has ended.** Purani report us waqt ke data ka aik fixed snapshot (static result) hoti hai. Agar baad mein naye ya purane orders bulk import ho jayein, toh nayi report run karne se hi woh naya data shaamil hoga aur accurate financial summary milegi. (My first choice was one report for each year. I changed it when I saw that orders imported later would never be in it.)

## Talk it through with my teacher

**The Worker crashes after 2 of the 4 steps. What happens?** Worker jab dobara start hoga, toh Workflow teesre (3rd) step se kaam dobara shuru karega. Cloudflare Workflows mein har mukammal hone wala step (`step.do`) apna result durable storage mein save kar leta hai. Crash hone par pehle se completed steps 1 aur 2 dobara execute nahi hotay, balkay job wahan se resume hoti hai jahan wo ruki thi.

**Why a Workflow and not the queue from step 12?** Queues (Step 12) bohot se azaad aur alag-alag kaam ke tukdon (jaise bulk CSV import ki thousands of rows) ko background mein process karne ke liye hoti hain. Workflows ek single, multi-stage long job ke liye hote hain jis mein tarteeb-war steps hotay hain, state ko save rakhna hota hai, aur insani manzoori (`step.waitForEvent`) ya waqt (`step.sleep`) ka intezar karna hota hai.

**What if the person who started it leaves the company before the report is published?** Report final stage par publish nahi hogi aur "Refused" status par radd ho jayegi. Final publish step chalne se pehle system live database mein re-check karta hai ke report start karne wala abhi bhi active member hai aur approve karne wala active admin hai ya nahi.

**And if only their role changes?** (Ali starts the report as an admin and becomes a sales rep. Sara, an admin, approves it.) Report publish hogi.

- Starter ka check (Ali): Aap ke faislay ke mutabiq, report shuru karne ki ijazat company ke har member ko hoti hai. Final publish ke waqt runtime authority check faqat yeh dekhta hai ke report shuru karne wala (Ali) abhi bhi company ka active member hai ya nahi. Chunki Ali role change hone ke bawajood company mein maujood hai, is liye yeh condition bilkul PASS ho jati hai.
- Approver ka check (Sara): Report ko approve karne wali Sara abhi bhi active Admin hai, jo ke publish karne ke liye zaroori condition hai.

(My first answer said that any lost role stops the report. I corrected it.)

## Practice

Practice: 1 A, 2 B, 3 A, 4 A, 5 C, 6 B, 7 D, 8 A, 9 B, 10 B, 11 A, 12 C, 13 D, 14 A, 15 B

Marked with the README's key: 13 of 15. To read again: 4 and 8.

## Reflection

- **What I learned:** Cloudflare Workflows ke zariye multi-stage durable execution, deterministic step naming, crash recovery, aur step.waitForEvent se human approvals handle karna seekha.
- **What was hard, and how I got past it:** Approval step par live runtime authority re-checks aur tenant isolation maintain karna mushkil tha; isay token-based envelopes aur database security checks se hal kiya.
- **What I will learn next on my own:** Step 14 mein standard MCP Tasks extension ke zariye long-running jobs ko standardize karna seekhna chahungi.
