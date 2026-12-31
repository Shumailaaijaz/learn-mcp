/**
 * Yearly sales reports: starting one, asking about it and approving it. The work itself is
 * done by a Cloudflare Workflow (report-workflow.ts), long after the tool has answered.
 *
 * The run keeps its place at Cloudflare. What people may ask about, the status and the
 * report, is in Neon under row-level security, because Cloudflare forgets a finished run
 * after 3 days on the free plan, and can't say which step a run is at.
 */
import { env } from "cloudflare:workers";
import { describeError, forTenant, type Query } from "./db";
import { tenantEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

/** Something the model or the user can act on. The message is written for the model. */
export class ReportError extends Error {}

/** What a run starts with. No role: every step that needs one looks it up again. */
export interface ReportParams {
  tenant: TenantEnvelope;
  reportId: string;
  year: number;
}

/** The event that ends the wait. The name may not have a dot. */
export const APPROVAL = "report-approved";
export interface Approval {
  approverId: string;
}
export const APPROVAL_DAYS = 3;

export type ReportStatus = "building" | "waiting" | "published" | "refused" | "expired" | "failed";
/**
 * Asking again for a year with a report in one of these states returns that report. One that
 * has ended doesn't count: it is a picture of one moment, and orders can be imported later,
 * so asking again makes a new one. The old one stays as it was published.
 */
const OPEN: ReportStatus[] = ["building", "waiting"];

export interface Total {
  name: string;
  revenue: number;
  orders: number;
}
export interface Report {
  currency: string;
  total_revenue: number;
  total_orders: number;
  /** Only months with orders, in order. The name is like 2026-03. */
  months: Total[];
  top_products: Total[];
  top_customers: Total[];
  products_sold: number;
  customers_served: number;
  /** ISO 8601 in UTC. Orders saved after this moment are not in the report. */
  data_until: string;
}

export interface ReportRow {
  report_id: string;
  user_id: string;
  year: number;
  status: ReportStatus;
  step: string;
  reason: string | null;
  report: Report | null;
  started_at: string;
}

const COLUMNS = `report_id, user_id, year, status, step, reason, report, to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at`;

/** One report of this company, or its latest. */
export async function readReport(query: Query, orgId: string, reportId?: string): Promise<ReportRow | null> {
  const [row] = await query<ReportRow>(
    `SELECT ${COLUMNS} FROM reports WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid) ORDER BY started_at DESC, report_id LIMIT 1`,
    [orgId, reportId ?? null],
  );
  return row ?? null;
}

/** Finds the report that is on its way for this year, or notes a new one. */
export async function openReport(query: Query, orgId: string, userId: string, year: number, reportId: string): Promise<{ row: ReportRow; isNew: boolean }> {
  const [facts] = await query<{ this_year: number; has_orders: boolean }>(
    `SELECT extract(year FROM now() AT TIME ZONE 'Asia/Karachi')::int AS this_year,
       EXISTS (SELECT 1 FROM orders WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1)) AS has_orders`,
    [orgId, year],
  );
  if (year > facts!.this_year) throw new ReportError(`${year} is in the future. This year is ${facts!.this_year}.`);
  if (!facts!.has_orders) throw new ReportError(`The company has no orders in ${year}, so there is nothing to report. Ask the user which year they mean.`);

  const there = () => query<ReportRow>(`SELECT ${COLUMNS} FROM reports WHERE org_id = $1 AND year = $2 AND status = ANY($3) ORDER BY started_at DESC LIMIT 1`, [orgId, year, OPEN]);
  const [before] = await there();
  if (before) return { row: before, isNew: false };
  const [added] = await query<ReportRow>(
    `INSERT INTO reports (org_id, report_id, user_id, year, step) VALUES ($1, $2, $3, $4, 'waiting to start')
     ON CONFLICT (org_id, year) WHERE status IN ('building', 'waiting') DO NOTHING RETURNING ${COLUMNS}`,
    [orgId, reportId, userId, year],
  );
  if (added) return { row: added, isNew: true };
  // Two calls at the same moment. Postgres made this one wait until the other had saved.
  return { row: (await there())[0]!, isNew: false };
}

/** Says what the run does next. Nothing happens to a report that has ended. */
export const noteStep = (query: Query, orgId: string, reportId: string, step: string) =>
  query("UPDATE reports SET step = $3 WHERE org_id = $1 AND report_id = $2 AND status = 'building'", [orgId, reportId, step]);

/** Ends a report without publishing it. The first reason stays, and a published report stays published. */
export const closeReport = (query: Query, orgId: string, reportId: string, status: "refused" | "expired" | "failed", reason: string) =>
  query("UPDATE reports SET status = $3, reason = $4, step = 'stopped' WHERE org_id = $1 AND report_id = $2 AND status IN ('building', 'waiting')", [orgId, reportId, status, reason]);

/** Saves the finished report as a draft. Running it twice writes the same thing twice. */
export const saveDraft = (query: Query, orgId: string, reportId: string, report: Report) =>
  query("UPDATE reports SET status = 'waiting', step = 'waiting for an admin to approve it', report = $3 WHERE org_id = $1 AND report_id = $2 AND status IN ('building', 'waiting')", [
    orgId,
    reportId,
    JSON.stringify(report),
  ]);

/** Shows the report to the whole company. A second run finds it published and changes nothing. */
export const publishReport = (query: Query, orgId: string, reportId: string, approverId: string) =>
  query("UPDATE reports SET status = 'published', step = 'done', approved_by = $3, published_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'waiting'", [orgId, reportId, approverId]);

/** Starts a run, or returns the one that is there. Answers at once: the run does the work. */
export async function startReport(tenant: TenantContext, year: number): Promise<{ row: ReportRow; isNew: boolean }> {
  const opened = await forTenant(tenant, (query) => openReport(query, tenant.orgId, tenant.userId, year, crypto.randomUUID()), { write: true });
  if (opened.isNew) {
    await createRun(tenant, opened.row);
    return opened;
  }
  const row = await checkRun(tenant, opened.row);
  // Its run had died, so that report is closed now and no longer in the way.
  return row.status === "failed" ? startReport(tenant, year) : { row, isNew: false };
}

/** The run has the report's own ID, so one report can never have two runs. */
async function createRun(tenant: TenantContext, row: ReportRow): Promise<void> {
  const params: ReportParams = { tenant: { ...tenantEnvelope(tenant), userId: row.user_id }, reportId: row.report_id, year: row.year };
  try {
    await env.REPORTS.create({ id: row.report_id, params });
  } catch (error) {
    await forTenant(tenant, (query) => closeReport(query, tenant.orgId, row.report_id, "failed", "The run could not be started."), { write: true });
    throw error;
  }
}

/**
 * A run normally writes its own end in Neon. It can't when someone stops it in the Cloudflare
 * dashboard, or when Neon is away for its last write too, or when this Worker died before it
 * made the run. Then the report would look busy for ever, so a report that is still open is
 * compared with its run.
 */
async function checkRun(tenant: TenantContext, row: ReportRow): Promise<ReportRow> {
  if (!OPEN.includes(row.status)) return row;
  const status = await runStatus(row.report_id);
  // A run that was noted a moment ago may not be there yet.
  const missing = status === null && Date.now() - Date.parse(row.started_at) > 60_000;
  if (!missing && status !== "errored" && status !== "terminated") return row;
  return forTenant(
    tenant,
    async (query) => {
      await closeReport(query, tenant.orgId, row.report_id, "failed", "The run stopped before the report was published.");
      return (await readReport(query, tenant.orgId, row.report_id))!;
    },
    { write: true },
  );
}

/** What Cloudflare says about the run, or null when it doesn't know it. */
async function runStatus(reportId: string): Promise<InstanceStatus["status"] | null> {
  try {
    return (await (await env.REPORTS.get(reportId)).status()).status;
  } catch (error) {
    if (error instanceof Error && error.message.includes("not_found")) return null;
    throw error;
  }
}

/** Before it is published, only the person who started a report and the company's admins see what is in it. */
export const mayRead = ({ userId, role }: Pick<TenantContext, "userId" | "role">, row: ReportRow) => row.status === "published" || role === "admin" || row.user_id === userId;

export async function reportStatus(tenant: TenantContext, reportId?: string): Promise<ReportRow | null> {
  const row = await forTenant(tenant, (query) => readReport(query, tenant.orgId, reportId));
  return row && checkRun(tenant, row);
}

/** One rule for the tool and for the step that publishes. */
export const mayApprove = (role: TenantContext["role"] | null) => role === "admin";

/** Sends the approval to the waiting run. The run checks the person again before it publishes. */
export async function approveReport(tenant: TenantContext, reportId: string): Promise<{ row: ReportRow; sent: boolean }> {
  const row = await reportStatus(tenant, reportId);
  if (!row) throw new ReportError(NO_REPORT);
  if (row.status === "published") return { row, sent: false };
  if (row.status === "building") throw new ReportError("The report isn't finished yet, so there is nothing to approve. Check get_report_status, show the user the figures, and ask them again.");
  if (row.status !== "waiting") throw new ReportError(`This report has ended and can't be approved: ${row.reason} Start a new one with start_sales_report if the user wants it.`);
  const approval: Approval = { approverId: tenant.userId };
  try {
    await (await env.REPORTS.get(row.report_id)).sendEvent({ type: APPROVAL, payload: approval });
  } catch (error) {
    // The run may have ended a moment ago, for example because the time was up.
    console.error("Approval not sent:", JSON.stringify({ orgId: tenant.orgId, requestId: tenant.requestId, reportId, error: describeError(error) }));
    throw new ReportError("The approval did not reach the run. Check get_report_status before trying again.");
  }
  return { row, sent: true };
}

/** The same words when another company has it: that it exists is not theirs to know. */
export const NO_REPORT = "Your company has no report with this ID. Use the run_id from start_sales_report, or leave it out of get_report_status for the latest report.";
