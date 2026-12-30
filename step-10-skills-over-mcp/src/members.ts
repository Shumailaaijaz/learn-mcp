/**
 * Inviting and removing people. Better Auth's own endpoints for this expect a browser that is
 * signed in, and a tool call brings an access token instead. So the tools write through Better
 * Auth's database adapter, and check here what those endpoints would have checked.
 *
 * Every function works only on tenant.orgId, the company in the verified token.
 */
import { env } from "cloudflare:workers";
import { createAuth, type Auth } from "./auth";
import type { Role } from "./companies";
import type { TenantContext } from "./tenant";

/** A mistake the model can explain to the user. */
export class MemberError extends Error {}

const INVITATION_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

interface User { id: string; email: string }
interface Member { id: string; userId: string; organizationId: string }
export interface Invitation { id: string; email: string; role: Role; organizationId: string; status: string; expiresAt: Date | string }

/** The tool only shows admins' buttons to admins. This is the check that counts. */
function requireAdmin(tenant: TenantContext): void {
  if (tenant.role !== "admin") {
    throw new MemberError("403 Forbidden: only a company admin can invite or remove people, and your role is member. Trying again won't help. Ask an admin of your company.");
  }
}

const equals = (values: Record<string, string>) => Object.entries(values).map(([field, value]) => ({ field, value }));

export async function inviteMember(tenant: TenantContext, address: string, role: Role) {
  requireAdmin(tenant);
  // Only now, and awaited: Better Auth starts its setup at once, and a request that ended
  // before that setup was done would leave later requests waiting for it.
  const { adapter } = await createAuth().$context;
  const email = address.toLowerCase(); // How Better Auth stores and compares addresses.
  const { orgId: organizationId, userId: inviterId } = tenant;

  const user = await adapter.findOne<User>({ model: "user", where: equals({ email }) });
  if (user && (await adapter.findOne<Member>({ model: "member", where: equals({ organizationId, userId: user.id }) }))) {
    throw new MemberError("This person is already a member of your company.");
  }

  // Asked again for the same person: the old invitation gets the new role and a new end date.
  const where = equals({ organizationId, email, status: "pending" });
  const change = { role, inviterId, expiresAt: new Date(Date.now() + INVITATION_DAYS * DAY) };
  const pending = await adapter.findOne<Invitation>({ model: "invitation", where });
  const invitation = pending
    ? await adapter.update<Invitation>({ model: "invitation", where: equals({ id: pending.id }), update: change })
    : await adapter.create<Record<string, unknown>, Invitation>({
        model: "invitation",
        data: { organizationId, email, status: "pending", createdAt: new Date(), ...change },
      });
  if (!invitation) throw new Error("The invitation was not saved");
  return {
    email,
    role,
    link: `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}`,
    expiresAt: new Date(invitation.expiresAt).toISOString(),
  };
}

export async function removeMember(tenant: TenantContext, address: string): Promise<{ email: string }> {
  requireAdmin(tenant);
  const { adapter } = await createAuth().$context;
  const email = address.toLowerCase();
  const { orgId: organizationId } = tenant;

  const user = await adapter.findOne<User>({ model: "user", where: equals({ email }) });
  const member = user && (await adapter.findOne<Member>({ model: "member", where: equals({ organizationId, userId: user.id }) }));
  // The same words whether or not the address has an account somewhere else in Stockroom.
  if (!user || !member) throw new MemberError("Nobody with that email is a member of your company. Use list_company_members to see who is.");
  // This also means a company always keeps an admin: whoever removes people is one.
  if (user.id === tenant.userId) throw new MemberError("You can't remove yourself. Ask another admin of your company to do it.");

  // Membership goes first: tenant.ts checks it on every call, so access ends here, even if
  // something below fails. The rest makes sure nothing is left that could bring it back.
  await adapter.delete({ model: "member", where: equals({ id: member.id }) });
  await adapter.deleteMany({ model: "invitation", where: equals({ organizationId, email }) });
  const theirs = equals({ userId: user.id, referenceId: organizationId });
  await adapter.deleteMany({ model: "oauthRefreshToken", where: theirs });
  await adapter.deleteMany({ model: "oauthConsent", where: theirs });
  return { email };
}

/** An invitation this person can still use, or null. It never says which of the reasons it was. */
export async function openInvitation(auth: Auth, id: string, email: string): Promise<(Invitation & { company: string }) | null> {
  if (!id) return null;
  const { adapter } = await auth.$context;
  const invitation = await adapter.findOne<Invitation>({ model: "invitation", where: equals({ id }) });
  if (!invitation || invitation.status !== "pending" || new Date(invitation.expiresAt) < new Date()) return null;
  if (invitation.email.toLowerCase() !== email.toLowerCase()) return null;
  const company = await adapter.findOne<{ name: string }>({ model: "organization", where: equals({ id: invitation.organizationId }) });
  return company ? { ...invitation, company: company.name } : null;
}
