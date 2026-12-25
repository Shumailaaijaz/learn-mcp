/**
 * Each company's settings. Neon holds them, in the company's own database, and Workers KV
 * keeps a copy, because nearly every call needs them and they rarely change.
 *
 * KV copies can be up to a minute old elsewhere in the world after a change, and one is never
 * kept longer than five minutes. That is fine for a currency label. It would not be for a
 * role or a tier, so those are never cached.
 */
import { env } from "cloudflare:workers";
import { z } from "zod";
import { describeError, forTenant, type Query } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export const settingsShape = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/, "use a three-letter code such as PKR"),
  fiscal_year_start_month: z.number().int().min(1).max(12),
  sales_threshold: z.number().positive().max(999_999_999_999).multipleOf(0.01).nullable(),
});
export type Settings = z.infer<typeof settingsShape>;

/** Stockroom sells in Pakistan, where the financial year starts in July. */
export const DEFAULTS: Settings = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: null };

const COLUMNS = "currency, fiscal_year_start_month, sales_threshold::float8";
const CACHE_SECONDS = 300;

type Who = Pick<TenantContext, "orgId" | "binding">;

export async function getSettings(tenant: Who): Promise<Settings> {
  const key = tenantKey(tenant, "settings");
  // The cache only saves time. If it is away, or holds something odd, ask the database.
  const cached = settingsShape.safeParse(await env.SETTINGS_CACHE.get(key, "json").catch(() => null));
  if (cached.success) return cached.data;

  const settings = await forTenant(tenant, (query) => readSettings(query, tenant.orgId));
  await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS }).catch(logCacheError);
  return settings;
}

export async function readSettings(query: Query, orgId: string): Promise<Settings> {
  const [row] = await query<Settings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [orgId]);
  return row ?? DEFAULTS;
}

/** Changes only the settings that are given, and returns them all. */
export async function updateSettings(tenant: Who, changes: Partial<Settings>): Promise<Settings> {
  const saved = await forTenant(tenant, (query) => writeSettings(query, tenant.orgId, changes), { write: true });
  await env.SETTINGS_CACHE.delete(tenantKey(tenant, "settings")).catch(logCacheError);
  return saved;
}

export async function writeSettings(query: Query, orgId: string, changes: Partial<Settings>): Promise<Settings> {
  // The first change makes the row. ON CONFLICT then locks it, so two admins changing
  // different settings at the same moment both get theirs.
  await query(
    `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id) DO UPDATE SET org_id = excluded.org_id`,
    [orgId, DEFAULTS.currency, DEFAULTS.fiscal_year_start_month, DEFAULTS.sales_threshold],
  );
  const next = { ...(await readSettings(query, orgId)), ...changes };
  const [saved] = await query<Settings>(
    `UPDATE company_settings SET currency = $2, fiscal_year_start_month = $3, sales_threshold = $4 WHERE org_id = $1 RETURNING ${COLUMNS}`,
    [orgId, next.currency, next.fiscal_year_start_month, next.sales_threshold],
  );
  if (!saved) throw new Error("The settings were not saved");
  return saved;
}

const logCacheError = (error: unknown) => console.error("The settings cache failed:", describeError(error));
