// Runs the tests inside the real Workers runtime (workerd), using this step's
// cloudflare.config.ts, so the test exercises exactly the Worker we deploy.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async ({ inject }) => ({
      config: true,
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "http://localhost",
          BETTER_AUTH_SECRET: "test-only-secret-that-is-never-deployed",
          // Only for the tests' own look behind the server. The server never gets it.
          OWNER_URL: inject<string>("ownerUrl"),
          ENTERPRISE_OWNER_URL: inject<string>("enterpriseOwnerUrl"),
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
        // Throwaway Postgres databases that test/global-setup.ts makes for this run, as a
        // role with the connector's rights.
        hyperdrives: {
          HYPERDRIVE: inject<string>("connectorUrl"),
          HYPERDRIVE_ENTERPRISE: inject<string>("enterpriseConnectorUrl"),
        },
      },
    })),
  ],
  test: {
    // One Workers runtime for all files: starting one takes a minute on a slow laptop,
    // and Vitest gives up after that. The files share D1, so each uses its own people.
    isolate: false,
    fileParallelism: false,
    globalSetup: ["./test/global-setup.ts"],
    setupFiles: ["./test/setup.ts"],
    // The first request in a fresh workerd loads the MCP SDK and Zod, which can take
    // several seconds, and each sign-in hashes a password on purpose slowly.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
