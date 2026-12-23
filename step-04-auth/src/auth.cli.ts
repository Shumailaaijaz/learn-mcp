/**
 * Used only by `npm run auth:generate`, never by the Worker. Better Auth's command
 * line tool can't open a D1 database, so this gives it the same settings with an
 * empty in-memory SQLite database, and it writes the SQL for our migration.
 */
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";

const notUsedHere = () => {
  throw new Error("Only the Worker can do this");
};

export const auth = betterAuth(
  authOptions({
    baseURL: "http://localhost:5173",
    secret: "only-for-generating-the-schema-not-a-real-secret",
    database: new DatabaseSync(":memory:"),
    ensureCompany: notUsedHere,
    listCompanies: notUsedHere,
    findRole: notUsedHere,
    fetchClientMetadata: notUsedHere,
    isTrustedClientUrl: notUsedHere,
  }),
);
