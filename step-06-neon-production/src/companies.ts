/**
 * Companies (tenants) and memberships, read from the sign-in database (D1).
 * Better Auth's organization plugin owns these tables: "organization" is a
 * company, and "member" says who belongs to it and with which role.
 */
import { env } from "cloudflare:workers";

export const ROLES = ["admin", "member"] as const;
export type Role = (typeof ROLES)[number];

export interface Company {
  id: string;
  name: string;
  role: Role;
}

export interface CompanyMember {
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

/** The user's role in the company right now, or null if they don't belong to it. */
export async function findRole(orgId: string, userId: string): Promise<Role | null> {
  const role = await env.AUTH_DB.prepare('SELECT role FROM "member" WHERE organizationId = ? AND userId = ?')
    .bind(orgId, userId)
    .first<string>("role");
  return ROLES.find((known) => known === role) ?? null;
}

export async function listCompanies(userId: string): Promise<Company[]> {
  const { results } = await env.AUTH_DB.prepare(
    'SELECT o.id, o.name, m.role FROM "member" m JOIN "organization" o ON o.id = m.organizationId WHERE m.userId = ? ORDER BY m.createdAt, o.id',
  )
    .bind(userId)
    .all<Company>();
  return results;
}

export async function listMembers(orgId: string, limit: number): Promise<{ members: CompanyMember[]; total: number }> {
  const [page, count] = await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      'SELECT u.name, u.email, m.role, m.createdAt AS joinedAt FROM "member" m JOIN "user" u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY u.name, u.id LIMIT ?',
    ).bind(orgId, limit),
    env.AUTH_DB.prepare('SELECT COUNT(*) AS total FROM "member" WHERE organizationId = ?').bind(orgId),
  ]);
  return {
    members: (page?.results ?? []) as CompanyMember[],
    total: (count?.results as { total: number }[] | undefined)?.[0]?.total ?? 0,
  };
}

/**
 * Called at every sign-in. Returns the company the session starts in, and creates
 * a personal one for a user who belongs to none. The IDs are built from the user's
 * ID, so two first sign-ins at the same moment still create only one company.
 */
export async function ensureCompany(userId: string): Promise<string> {
  const [first] = await listCompanies(userId);
  if (first) return first.id;

  const user = await env.AUTH_DB.prepare('SELECT name FROM "user" WHERE id = ?').bind(userId).first<{ name: string }>();
  const orgId = `personal-${userId}`;
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare('INSERT OR IGNORE INTO "organization" (id, name, slug, createdAt) VALUES (?, ?, ?, ?)').bind(
      orgId,
      `${user?.name ?? "My"} (personal company)`,
      orgId.toLowerCase(),
      now,
    ),
    env.AUTH_DB.prepare(
      'INSERT OR IGNORE INTO "member" (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)',
    ).bind(`${orgId}-admin`, orgId, userId, "admin", now),
  ]);
  return orgId;
}
