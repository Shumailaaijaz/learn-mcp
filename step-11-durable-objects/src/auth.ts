/** Better Auth inside this Worker, with D1 as its database. */
import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";
import { fetchClientMetadata, isTrustedClientUrl } from "./cimd-fetch";
import { ensureCompany, findRole, listCompanies } from "./companies";

/**
 * Called once per request. A Worker may not reuse one request's database work in
 * another request, so a shared instance could make later requests hang.
 */
export function createAuth() {
  return betterAuth(
    authOptions({
      baseURL: env.BETTER_AUTH_URL,
      secret: env.BETTER_AUTH_SECRET,
      database: env.AUTH_DB,
      ensureCompany,
      listCompanies,
      findRole,
      fetchClientMetadata,
      isTrustedClientUrl,
    }),
  );
}
export type Auth = ReturnType<typeof createAuth>;
