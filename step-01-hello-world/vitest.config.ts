// Runs the tests inside the real Workers runtime (workerd), using this step's
// wrangler.jsonc, so the test exercises exactly the Worker we deploy.
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  // The first request in a fresh workerd loads the MCP SDK and Zod, which can take
  // several seconds, so the default 5s limit is too tight for 20 concurrent calls.
  test: { testTimeout: 30_000 },
});
