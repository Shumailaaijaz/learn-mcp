// Runs the tests inside the real Workers runtime (workerd), using this step's
// cloudflare.config.ts, so the test exercises exactly the Worker we deploy.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "http://localhost",
          BETTER_AUTH_SECRET: "test-only-secret-that-is-never-deployed",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
    // The first request in a fresh workerd loads the MCP SDK and Zod, which can take
    // several seconds, and each sign-in hashes a password on purpose slowly.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
