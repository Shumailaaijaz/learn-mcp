import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "learn-mcp-step-03",
    entrypoint: "src/index.ts",
    // The day this step was created (UTC). Node.js compatibility is on by default
    // for dates from 2026-08-04, so no extra flag is needed.
    compatibilityDate: "2026-12-22",
    observability: { enabled: true },
    env: {
      // Where the notes are stored.
      NOTES: bindings.kv({ id: "822acf2db9a64b51a4e49170cd79f754" }),
    },
  },
});
