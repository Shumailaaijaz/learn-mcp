import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-06",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-24",
    observability: { enabled: true },
    env: {
      // Users, companies, sessions and connected apps. Nothing else goes in here.
      AUTH_DB: bindings.d1({ id: "5923fb08-024c-4b25-a541-9edcb118f91e" }),
      // This server's public address. "development" is `npm run dev` on your computer.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-06.shumaila-stockroom.workers.dev",
      ),
      // Never written here. See .dev.vars.example.
      BETTER_AUTH_SECRET: bindings.secret(),
      // The sales data in Neon, reached through Hyperdrive as the limited connector role.
      // The ID is not a secret: the password is stored inside Hyperdrive. On your computer,
      // `npm run dev` connects to the dev branch with the address in .env instead.
      HYPERDRIVE: bindings.hyperdrive({ id: "9a2db6a00fd04b1596c653182ef3cb6a" }),
    },
  },
}));
