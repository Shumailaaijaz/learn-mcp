import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-11",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-30",
    observability: { enabled: true },
    // Creates the Durable Object class on the first deploy, with a small SQLite database for each object.
    exports: { UserState: exports.durableObject({ storage: "sqlite" }) },
    env: {
      // One object for each person in each company: their draft order and write limit (src/user-state.ts).
      USER_STATE: bindings.durableObject({ worker: "learn-mcp-step-11", exportName: "UserState" }),
      // Users, companies, sessions and connected apps. Nothing else goes in here.
      AUTH_DB: bindings.d1({ id: "5d93cb3a-4047-4747-b38f-736ab4eae8c8" }),
      // This server's public address. "development" is `npm run dev` on your computer.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-11.shumaila-stockroom.workers.dev",
      ),
      // Never written here. See .dev.vars.example.
      BETTER_AUTH_SECRET: bindings.secret(),
      // Both databases are this step's own Neon branches (step-11): the shared one in the project
      // learn-mcp-2, the other in learn-mcp-enterprise. `npm run live:setup` makes these two Hyperdrive configs.
      // The sales data in Neon, reached through Hyperdrive as the limited connector role.
      // The ID is not a secret: the password is stored inside Hyperdrive. On your computer,
      // `npm run dev` connects to the dev branch with the address in .env instead.
      HYPERDRIVE: bindings.hyperdrive({ id: "62f6549ffedc4daaabbd0718f35a4c63" }),
      // The enterprise company's own Neon project. The router in src/db.ts picks between the two.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "5b95b18f85e643a8b85c7de1ff5849cb" }),
      // Workers AI makes the embeddings for search by meaning (src/embed.ts). It has no local
      // version, so `npm run dev` calls the real one, from the same free daily allowance.
      AI: bindings.ai({ dev: { remote: true } }),
      // "workers-ai" is the real model. Only the tests replace it, with "test".
      EMBEDDINGS: bindings.text("workers-ai"),
      // Copies of company settings (src/settings.ts). Every key starts with the company.
      SETTINGS_CACHE: bindings.kv({ id: "dbb55ff2f0ad44e8bf2c6b50cd0b9387" }),
    },
  },
}));
