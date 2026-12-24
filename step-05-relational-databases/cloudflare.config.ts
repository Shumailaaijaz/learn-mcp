import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-05",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-23",
    observability: { enabled: true },
    env: {
      // Users, companies, sessions and connected apps. Nothing else goes in here.
      AUTH_DB: bindings.d1({ id: "b690543d-d3a2-46c0-b365-f1e22c88ad00" }),
      // This server's public address. "development" is `npm run dev` on your computer.
      BETTER_AUTH_URL: bindings.text(
        mode === "development" ? "http://localhost:5173" : "https://learn-mcp-step-05.shumaila-stockroom.workers.dev",
      ),
      // Never written here. See .dev.vars.example.
      BETTER_AUTH_SECRET: bindings.secret(),
      // The Neon connection string for the sales data. It holds a password.
      DATABASE_URL: bindings.secret(),
    },
  },
}));
