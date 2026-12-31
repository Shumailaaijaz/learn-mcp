import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig(({ mode }) => ({
  // The second Cloudflare account, used from step 12 on. A deploy to any other account fails.
  accountId: "8b91abbe4b7a496e8381f7271386ed00",
  worker: {
    name: "learn-mcp-step-13",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-31",
    observability: { enabled: true },
    // Creates the Durable Object class on the first deploy, with a small SQLite database for each object.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      // The yearly sales report, as a job in saved steps (src/report-workflow.ts).
      SalesReport: exports.workflow({ name: "learn-mcp-step-13-generate-sales-report" }),
    },
    env: {
      // One object for each person in each company: their draft order and write limit (src/user-state.ts).
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-13", exportName: "UserState" }),
      // The tools start a run here, ask about it, and send it the approval (src/reports.ts).
      REPORTS: bindings.workflow({ name: "learn-mcp-step-13-generate-sales-report", worker: "learn-mcp-step-13", exportName: "SalesReport" }),
      // Users, companies, sessions and connected apps. Nothing else goes in here.
      AUTH_DB: bindings.d1({ id: "176334e4-e1f6-440c-9fa7-1f106af06e5e" }),
      // This server's public address. "development" is `npm run dev` on your computer.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-13.shumaila-stockroom-2.workers.dev",
      ),
      // Never written here. See .dev.vars.example.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Both databases are this step's own Neon branches (step-13): the shared one in the project
      // learn-mcp-2, the other in learn-mcp-enterprise. `npm run live:setup` makes these two Hyperdrive configs.
      // The sales data in Neon, reached through Hyperdrive as the limited connector role.
      // The ID is not a secret: the password is stored inside Hyperdrive. On your computer,
      // `npm run dev` connects to the dev branch with the address in .env instead.
      HYPERDRIVE: bindings.hyperdrive({ id: "df751ee5ec6544f98f68f15eb9ef0a38" }),
      // The enterprise company's own Neon project. The router in src/db.ts picks between the two.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "d8a4f69764214f6897c0c0c66d631ddb" }),
      // Workers AI makes the embeddings for search by meaning (src/embed.ts). It has no local
      // version, so `npm run dev` calls the real one, from the same free daily allowance.
      AI: bindings.ai({ dev: { remote: true } }),
      // "workers-ai" is the real model. Only the tests replace it, with "test".
      EMBEDDINGS: bindings.text("workers-ai"),
      // Copies of company settings (src/settings.ts). Every key starts with the company.
      SETTINGS_CACHE: bindings.kv({ id: "54290c0edcd644d3a87514edb1e77864" }),
      // Producer: bulk_import_orders puts batches of rows on this queue and answers at once.
      ORDER_IMPORTS: bindings.queue({ name: "learn-mcp-step-13-order-imports" }),
    },
    // Consumer: Cloudflare calls this same Worker's queue() handler with the waiting messages.
    // Queue names have the step number, so a later step's copy can't take this step's messages.
    triggers: [
      triggers.queue({
        name: "learn-mcp-step-13-order-imports",
        maxBatchSize: 2, // Messages in one call. Each has 50 rows, so at most 100 orders at a time.
        maxBatchTimeout: 5, // Seconds to wait for a second message before starting with one.
        maxConcurrency: 2, // Copies of the consumer at once, so an import can't flood Neon.
        maxRetries: 3, // New tries after the first one failed.
        retryDelay: 30, // Seconds before a new try, so a sleeping database has time to wake.
        deadLetterQueue: "learn-mcp-step-13-order-imports-dlq", // Where a message goes when every try failed.
      }),
      // The dead-letter queue has a consumer too. It marks the rows failed, so the import can finish.
      triggers.queue({
        name: "learn-mcp-step-13-order-imports-dlq",
        maxBatchSize: 10, // It writes one short statement for each message.
        maxBatchTimeout: 5,
        maxRetries: 20, // After this the message is gone, so it tries for about 10 hours.
        retryDelay: 1800,
      }),
    ],
  },
}));
