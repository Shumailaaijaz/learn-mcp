// Runs the tests inside the real Workers runtime (workerd), using this step's
// cloudflare.config.ts, so the test exercises exactly the Worker we deploy.
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async ({ inject }) => ({
      config: true,
      // No test may reach Cloudflare, so they need no login and no network for Workers AI.
      remoteBindings: false,
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "http://localhost",
          EMBEDDINGS: "test", // The deterministic test embedder in src/embeddings.ts.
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
    // several seconds, and each sign-in hashes a password on purpose slowly. Every query also
    // crosses the internet to Neon (about 0.2 s each way and back), and some tests make dozens.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
