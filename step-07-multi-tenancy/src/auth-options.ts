/**
 * Better Auth's settings. auth.ts uses them in the Worker, and auth.cli.ts uses
 * them to generate the database tables, so the two can't drift apart.
 */
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError } from "better-auth/api";
import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { adminAc, memberAc } from "better-auth/plugins/organization/access";
import type { Company, Role } from "./companies";

/** The token claim that holds the company. The full URL keeps it apart from standard claims. */
export const ORG_CLAIM = "https://stockroom.example/org_id";

export interface AuthSettings {
  /** This server's public address, such as https://learn-mcp-step-07.<subdomain>.workers.dev */
  baseURL: string;
  /** Signs cookies and encrypts the private key that signs tokens. */
  secret: string;
  database: BetterAuthOptions["database"];
  ensureCompany(userId: string): Promise<string>;
  listCompanies(userId: string): Promise<Company[]>;
  findRole(orgId: string, userId: string): Promise<Role | null>;
  fetchClientMetadata(input: string | URL | Request, init?: RequestInit): Promise<Response>;
  isTrustedClientUrl(url: string): boolean;
}

export function authOptions(settings: AuthSettings) {
  const { baseURL, secret, database, findRole } = settings;
  return {
    baseURL,
    secret,
    database,
    // Without this, jwt() would also hand out tokens for browser sessions, signed
    // with the same key as the access tokens that open /mcp.
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // Slows down password guessing. Counted in D1, because a Worker's memory isn't shared.
    rateLimit: { enabled: true, storage: "database" },
    // Cloudflare sets this header itself, so a caller can't fake another address.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      session: {
        create: {
          // Every session starts inside a company the user belongs to.
          before: async (session) => ({
            data: { ...session, activeOrganizationId: await settings.ensureCompany(session.userId) },
          }),
        },
      },
    },
    plugins: [
      // Signs access tokens, and publishes the public keys that verify them.
      jwt({ disableSettingJwtHeader: true }),
      // Companies, members and roles.
      organization({
        roles: { admin: adminAc, member: memberAc },
        creatorRole: "admin",
        allowUserToCreateOrganization: false,
        // The server sends no email, so signing up doesn't prove whose address it is. Only
        // someone whose address was confirmed may accept an invitation sent to it.
        requireEmailVerificationOnInvitation: true,
      }),
      // The OAuth server that Claude and ChatGPT sign in through.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Tokens are made for this address only, and /mcp refuses any other token.
        resource: `${baseURL}/mcp`,
        scopes: ["openid", "profile", "offline_access"],
        // Only sign-ins by a person. No tokens for programs acting on their own.
        grantTypes: ["authorization_code", "refresh_token"],
        // The fallback for apps without a Client ID Metadata Document.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        // After sign-in, a user with several companies picks one for this connection.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const companies = await settings.listCompanies(user.id);
            const picked = companies.some((company) => company.id === session.activeOrganizationId);
            return !picked || (!isContinuation && companies.length > 1);
          },
          // Better Auth stores this company with the consent and the refresh token.
          consentReferenceId: async ({ user, session }) => {
            const orgId = session.activeOrganizationId;
            if (typeof orgId !== "string" || !(await findRole(orgId, user.id))) {
              throw new APIError("FORBIDDEN", { message: "Choose a company you belong to." });
            }
            return orgId;
          },
        },
        // Runs for every new token, refreshes included, so someone who has left the
        // company can't renew their access.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await findRole(referenceId, user.id))) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "You are no longer a member of this company.",
            });
          }
          return { [ORG_CLAIM]: referenceId };
        },
      }),
      // The preferred way for an app to say who it is: Claude and ChatGPT use this one.
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource: settings.fetchClientMetadata,
        isMetadataDocumentUrlAllowed: settings.isTrustedClientUrl,
      }),
    ],
  } satisfies BetterAuthOptions;
}
