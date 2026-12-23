/**
 * Who is calling: the verified token on a request, turned into a user, their
 * company and their role. Tools get this, and never take a user or company ID
 * as input, so the model can't ask for someone else's data.
 */
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { createAuth } from "./auth";
import { ORG_CLAIM } from "./auth-options";
import { findRole, type Role } from "./companies";

export interface Caller {
  userId: string;
  /** The company chosen when the user connected. It comes from the signed token. */
  orgId: string;
  /** Looked up on every request, so a change of role counts from the next call. */
  role: Role;
}

/**
 * Lets a request through to /mcp only with a valid token. requireMcpAuth checks the
 * signature, issuer, audience and expiry, and answers 401 with the address of our
 * sign-in details when the token is missing or bad. That 401 starts the sign-in.
 */
export function withCaller(request: Request, next: (authInfo: AuthInfo) => Promise<Response>): Promise<Response> {
  const guarded = requireMcpAuth(
    createAuth(),
    async (_request, claims) => {
      const userId = claims.sub;
      const orgId = claims[ORG_CLAIM];
      if (typeof userId !== "string" || typeof orgId !== "string") return forbidden();
      const role = await findRole(orgId, userId);
      if (!role) return forbidden();

      const caller: Caller = { userId, orgId, role };
      return next({
        token: "", // Already checked. Tools don't need it, so they don't get it.
        clientId: String(claims.client_id ?? claims.azp ?? ""),
        scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
        extra: { caller },
      });
    },
    { resource: `${env.BETTER_AUTH_URL}/mcp` },
  );
  return guarded(request);
}

/** Reads the caller that withCaller put there. Fails closed: no caller, no server. */
export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  if (!caller) throw new Error("A request reached the MCP server without a verified caller");
  return caller;
}

/** 403 and not 401: signing in again would not help someone who left the company. */
function forbidden(): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32003, message: "Forbidden: you are not a member of this company." } },
    { status: 403 },
  );
}
