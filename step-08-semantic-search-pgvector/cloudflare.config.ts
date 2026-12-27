import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-08",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-26",
    observability: { enabled: true },
    env: {
      // Users, companies, sessions and connected apps. Nothing else goes in here.
      AUTH_DB: bindings.d1({ id: "bf53f7bb-3c60-4185-9c08-d536d20c1477" }),
      // This server's public address. "development" is `npm run dev` on your computer.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-08.shumaila-stockroom.workers.dev",
      ),
      // Never written here. See .dev.vars.example.
      BETTER_AUTH_SECRET: bindings.secret(),
      // The sales data in Neon, reached through Hyperdrive as the limited connector role.
      // The ID is not a secret: the password is stored inside Hyperdrive. On your computer,
      // `npm run dev` connects to the dev branch with the address in .env instead.
      HYPERDRIVE: bindings.hyperdrive({ id: "e81ee85da2b34992817247b6b2111482" }),
      // The enterprise company's own Neon project. The router in src/db.ts picks between the two.
      HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: "0f63389e548542a9810206da8d52ffa7" }),
      // Workers AI makes the embeddings for search by meaning (src/embed.ts). It has no local
      // version, so `npm run dev` calls the real one, from the same free daily allowance.
      AI: bindings.ai({ dev: { remote: true } }),
      // "workers-ai" is the real model. Only the tests replace it, with "test".
      EMBEDDINGS: bindings.text("workers-ai"),
      // Copies of company settings (src/settings.ts). Every key starts with the company.
      SETTINGS_CACHE: bindings.kv({ id: "1172cb9089d74a5f887972a8fa09b9ed" }),
    },
  },
}));
