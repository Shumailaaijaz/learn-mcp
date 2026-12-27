/**
 * Which company a request works for. The tenant context is made here, once per request, and
 * every handler gets it. Everything the server stores or sends is named with these helpers.
 *
 * The company and the user come only from the verified token: the person picked the company
 * when they connected, and a token speaks for that one company for its whole life. No tool
 * takes a user or company ID as input, so the model can't ask for someone else's data.
 */
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { createAuth } from "./auth";
import { ORG_CLAIM } from "./auth-options";
import { findRole, type Role } from "./companies";
import { describeError, findHome, type DedicatedBinding, type Home, type Tier } from "./db";

export interface TenantContext {
  readonly orgId: string;
  readonly userId: string;
  /** What the call may do. Read on every request, so a change of role counts from the next call. */
  readonly role: Role;
  /** How the company's data is kept: in shared tables, or in a database of its own. */
  readonly tier: Tier;
  /** The company's own database, or null for the shared one. Only the router in db.ts reads it. */
  readonly binding: DedicatedBinding | null;
  /** Follows one request through the logs, and later through background work. */
  readonly requestId: string;
}

/**
 * What travels with work that runs after the request: queue messages, Workflow runs, tasks and
 * events. It has no role on purpose. The user may have been removed or demoted by then,
 * so whoever picks the work up must look the role up again.
 */
export type TenantEnvelope = Pick<TenantContext, "orgId" | "userId" | "requestId">;

export const tenantEnvelope = ({ orgId, userId, requestId }: TenantContext): TenantEnvelope => ({ orgId, userId, requestId });

/** A KV key that starts with the company, such as org:abc:settings. */
export function tenantKey({ orgId }: Pick<TenantContext, "orgId">, ...parts: [string, ...string[]]): string {
  return scopedName("org", orgId, ...parts);
}

/** The name of one person's Durable Object in one company. */
export function tenantObjectName({ orgId, userId }: Pick<TenantContext, "orgId" | "userId">): string {
  return scopedName("org", orgId, "user", userId);
}

/** Encodes each part, so a ":" inside one can't make it look like another company's name. */
function scopedName(...parts: string[]): string {
  if (parts.some((part) => !part)) throw new Error("A tenant-scoped name can't have an empty part");
  return parts.map(encodeURIComponent).join(":");
}

/**
 * Lets a request through to /mcp only with a valid token. requireMcpAuth checks the
 * signature, issuer, audience and expiry, and answers 401 with the address of our
 * sign-in details when the token is missing or bad. That 401 starts the sign-in.
 */
export function withTenant(request: Request, next: (authInfo: AuthInfo) => Promise<Response>): Promise<Response> {
  const guarded = requireMcpAuth(
    createAuth(),
    async (_request, claims) => {
      const userId = claims.sub;
      const orgId = claims[ORG_CLAIM];
      if (typeof userId !== "string" || !userId || typeof orgId !== "string" || !orgId) return forbidden();

      // A token stays valid for a while after someone leaves, so membership is checked every time.
      const role = await findRole(orgId, userId);
      if (!role) return forbidden();

      const requestId = crypto.randomUUID();
      let home: Home;
      try {
        home = await findHome(orgId);
      } catch (error) {
        // Without this we don't know which database is theirs, and guessing is not safe.
        console.error("Could not find the company's database:", JSON.stringify({ orgId, requestId, error: describeError(error) }));
        return refuse(503, -32000, "The sales database did not answer. Try again in a moment.");
      }

      const tenant: TenantContext = Object.freeze({ orgId, userId, role, ...home, requestId });
      return next({
        token: "", // Already checked. Tools don't need it, so they don't get it.
        clientId: String(claims.client_id ?? claims.azp ?? ""),
        scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
        extra: { tenant },
      });
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  );
  return guarded(request);
}

/** Reads the context that withTenant put there. Fails closed: no context, no server. */
export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const tenant = authInfo?.extra?.tenant as TenantContext | undefined;
  if (!tenant) throw new Error("A request reached the MCP server without a tenant context");
  return tenant;
}

/** 403 and not 401: signing in again would not help someone who left the company. */
const forbidden = () => refuse(403, -32003, "Forbidden: you are not a member of this company.");

function refuse(status: number, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status });
}
