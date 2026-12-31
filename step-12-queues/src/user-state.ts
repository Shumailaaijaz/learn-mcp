/**
 * What the server remembers about one person between calls: a draft order, and how often they
 * used a tool that writes. It lives in a Durable Object, one for each person in each company.
 *
 * Every call for one name reaches the same object, and no method here waits for anything
 * between reading and writing. So two calls at the same moment can't both read an old count.
 * The MCP handler itself stays stateless. This is the person's data, not an MCP session: a
 * draft started in Claude is there in ChatGPT too.
 */
import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";

export const WRITES_PER_MINUTE = 20;
const MINUTE = 60_000;
/** A draft nobody touches for this long is deleted. */
const DRAFT_LIFE = 24 * 60 * MINUTE;
/** The same limits as create_order. */
export const MOST_LINES = 50;
export const MOST_UNITS = 10_000;

export interface DraftItem {
  product: string;
  quantity: number;
}

export interface Draft {
  /** Saved with the order, where it must be unique. That is how a repeated submit is recognised. */
  id: string;
  /** The email finds the customer again, because two may have the same name. */
  customer: { name: string; email: string } | null;
  /** No prices: they come from the catalog when the order is saved. */
  items: DraftItem[];
  order_date: string | null;
  /** True from the first submit on. We may not know yet whether that one was saved, so nothing may change. */
  submitting: boolean;
  touchedAt: number;
}

export interface DraftChange {
  customer?: Draft["customer"] | undefined;
  items: DraftItem[];
  order_date?: string | undefined;
}

/** An error thrown in the object loses its type on the way to the Worker, so problems are returned. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; problem: string };
const problem = (text: string) => ({ ok: false as const, problem: text });

const FROZEN = "This draft was submitted, but the answer never arrived, so it can't be changed now. Call submit_draft again: it finishes that order and never saves it twice.";

export class UserState extends DurableObject {
  // Everything is kept in storage and nothing in a field: the object leaves memory soon after its last call.
  private get draft() {
    return this.ctx.storage.kv.get<Draft>("draft");
  }

  /** Counts one write call. Returns 0 if it may go ahead, or the seconds until the next one may. */
  countWrite(): number {
    const now = Date.now();
    // A sliding minute. A count per clock minute would let 40 calls through around its end.
    const recent = (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((at) => at > now - MINUTE);
    // A refused call isn't counted. Otherwise an app that keeps trying would never get back in.
    if (recent.length >= WRITES_PER_MINUTE) return Math.max(1, Math.ceil((recent[0]! + MINUTE - now) / 1000));
    this.ctx.storage.kv.put("writes", [...recent, now]);
    return 0;
  }

  viewDraft(): Draft | null {
    return this.draft ?? null;
  }

  async addToDraft(change: DraftChange): Promise<Outcome<Draft>> {
    const draft = this.draft ?? { id: crypto.randomUUID(), customer: null, items: [], order_date: null, submitting: false, touchedAt: 0 };
    if (draft.submitting) return problem(FROZEN);
    const items = draft.items.map((item) => ({ ...item }));
    for (const { product, quantity } of change.items) {
      const line = items.find((item) => item.product === product);
      if (line) line.quantity += quantity;
      else items.push({ product, quantity });
      if ((line?.quantity ?? quantity) > MOST_UNITS) return problem(`The draft was not changed: an order can have at most ${MOST_UNITS} units of ${product}.`);
    }
    if (items.length > MOST_LINES) return problem(`The draft was not changed: an order can have at most ${MOST_LINES} products.`);
    return { ok: true, value: await this.keep({ ...draft, items, customer: change.customer ?? draft.customer, order_date: change.order_date ?? draft.order_date }) };
  }

  async removeFromDraft(product: string): Promise<Outcome<Draft>> {
    const { draft } = this;
    if (!draft) return problem("There is no draft.");
    if (draft.submitting) return problem(FROZEN);
    const items = draft.items.filter((item) => item.product.toLowerCase() !== product.toLowerCase());
    if (items.length === draft.items.length) return problem(`That product is not on the draft. It has: ${items.map((item) => item.product).join(", ") || "no products"}.`);
    return { ok: true, value: await this.keep({ ...draft, items }) };
  }

  /** Deletes the draft, and returns what it was. */
  clearDraft(): Draft | null {
    const { draft } = this;
    this.ctx.storage.kv.delete("draft");
    return draft ?? null;
  }

  /**
   * Gives the draft to submit, and freezes it. With no draft, it gives the ID of the last one
   * submitted: if the answer got lost after the draft was cleared, the person asks again too.
   */
  async startSubmit(): Promise<Outcome<{ draft: Draft } | { lastDraftId: string }>> {
    const { draft } = this;
    if (!draft) {
      const last = this.ctx.storage.kv.get<{ id: string }>("submitted");
      return last ? { ok: true, value: { lastDraftId: last.id } } : problem("There is no draft to submit. Build one with add_to_draft first.");
    }
    const missing = [draft.customer ? "" : "a customer", draft.items.length ? "" : "at least one product"].filter(Boolean);
    if (missing.length) return problem(`Nothing was saved: the draft still needs ${missing.join(" and ")}. Ask the user, then use add_to_draft.`);
    return { ok: true, value: { draft: await this.keep({ ...draft, submitting: true }) } };
  }

  /** The order is safely in Neon. Clears that draft only, and not a newer one. */
  async submitSaved(id: string): Promise<void> {
    if (this.draft?.id !== id) return;
    this.ctx.storage.kv.delete("draft");
    this.ctx.storage.kv.put("submitted", { id, touchedAt: Date.now() });
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_LIFE);
  }

  /** Neon refused the order, so it is certain that nothing was saved. The person can fix the draft. */
  async submitRefused(id: string): Promise<void> {
    const { draft } = this;
    if (draft?.id === id) await this.keep({ ...draft, submitting: false });
  }

  /** Wakes the object, also when no call has come for a day. It may run twice, so it checks the time itself. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const ends: number[] = [];
    for (const key of ["draft", "submitted"]) {
      const kept = this.ctx.storage.kv.get<{ touchedAt: number }>(key);
      if (!kept) continue;
      if (kept.touchedAt + DRAFT_LIFE <= now) this.ctx.storage.kv.delete(key);
      else ends.push(kept.touchedAt + DRAFT_LIFE);
    }
    const lastWrite = this.ctx.storage.kv.get<number[]>("writes")?.at(-1);
    if (lastWrite && lastWrite + MINUTE > now) ends.push(lastWrite + MINUTE);
    if (ends.length) await this.ctx.storage.setAlarm(Math.min(...ends));
    else await this.ctx.storage.deleteAll(); // An object with empty storage costs nothing and is gone.
  }

  /** Saves the draft and starts its 24 hours again. An object has one alarm, so this moves it. */
  private async keep(draft: Draft): Promise<Draft> {
    const kept = { ...draft, touchedAt: Date.now() };
    this.ctx.storage.kv.put("draft", kept);
    await this.ctx.storage.setAlarm(kept.touchedAt + DRAFT_LIFE);
    return kept;
  }
}

/**
 * The signed-in person's own object. The name is made from the verified token and nothing else.
 * If a tool took it as input, the model could ask for someone else's draft, and would get it.
 */
export function userState(tenant: Pick<TenantContext, "orgId" | "userId">) {
  const objects = env.USER_STATE as unknown as DurableObjectNamespace<UserState>; // The binding names the class, but not its type.
  return objects.getByName(tenantObjectName(tenant));
}
