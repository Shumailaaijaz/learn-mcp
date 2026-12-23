import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-04",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-22",
    observability: { enabled: true },
    env: {
      // Where the notes are stored.
      NOTES: bindings.kv({ id: "b37f033516be49caab5b0d1009dc9f21" }),
      // Users, companies, sessions and connected apps. Nothing else goes in here.
      AUTH_DB: bindings.d1({ id: "48a97c17-e2d4-4338-9182-8653cfd14bd1" }),
      // This server's public address. "development" is `npm run dev` on your computer.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-04.shumaila-stockroom.workers.dev",
      ),
      // Never written here. See .dev.vars.example.
      BETTER_AUTH_SECRET: bindings.secret(),
    },
  },
}));
