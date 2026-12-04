import { and, asc, eq, gt, inArray, isNotNull, max } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { notBySignet } from "@/lib/domain/actor-kind";
import { content_items, people, review_requests, verification_ledger } from "@/lib/domain/schema";
import type { TrustChoice } from "./trust-decision";
import { RECHECK_ASK } from "./recheck-packets";
import { VERDICT_WORDS, type VerdictAction } from "./expert-verdict-words";
import { isRetired } from "@/lib/domain/trust-sets";

/**
 * D-071. What experts said through review links (D-018), read back. A link never
 * changes trust: the entry's owner records the decision. So each verdict shows on the entry and
 * its Reviews tab until a trust decision follows it, and Today carries one act for the verdicts
 * waiting on a person. The trust sheet opens with the verdict as its suggestion.
 */

export { VERDICT_WORDS, type VerdictAction } from "./expert-verdict-words";

export interface ExpertVerdict {
  review_id: string;
  content_item_id: string;
  reviewer: string;
  action: VerdictAction;
  reason: string | null;
  conditions: string | null;
  requested_domain: string | null;
  version: number | null;
  at: string;
  /** A trust decision was recorded on the entry after the verdict, or the verdict was the recheck itself. */
  settled: boolean;
  /** The trust decision it suggests, with its note and conditions. */
  suggestion: { choice: TrustChoice; note: string; conditions: string | null };
}


export function suggestionFor(v: Pick<ExpertVerdict, "action" | "reviewer" | "reason" | "conditions" | "requested_domain" | "version">): ExpertVerdict["suggestion"] {
  const said = `${v.reviewer} ${VERDICT_WORDS[v.action]} through a review link${v.version ? ` (version ${v.version})` : ""}.${v.reason ? ` “${v.reason}”` : ""}`;
  switch (v.action) {
    case "approve_accurate":
    case "edit_and_approve":
      return { choice: "approve_trusted", note: said, conditions: null };
    case "approve_with_conditions":
      return { choice: "approve_conditions", note: said, conditions: v.conditions };
    case "mark_unsupported":
      return { choice: "reject", note: said, conditions: null };
    case "ask_other_domain":
      return { choice: "return_review", note: `${said}${v.requested_domain ? ` Asked for ${v.requested_domain.replace(/_/g, " ")}.` : ""}`, conditions: null };
    case "return_for_clarification":
      return { choice: "return_review", note: said, conditions: null };
  }
}

function load(db: Db, where: ReturnType<typeof and>) {
  return db
    .select({ r: review_requests, reviewer: people.name })
    .from(review_requests)
    .innerJoin(people, eq(people.person_id, review_requests.reviewer_person_id))
    .where(where)
    .all();
}

/** The latest trust decision on each entry, read once for many (the ledger's newest `at`). Signet's own moves decide nothing for the expert. */
function lastDecisions(db: Db, ids: string[]): Map<string, string> {
  if (!ids.length) return new Map();
  const rows = db
    .select({ id: verification_ledger.content_item_id, at: max(verification_ledger.at) })
    .from(verification_ledger)
    .where(and(inArray(verification_ledger.content_item_id, ids), notBySignet(verification_ledger.actor_id)))
    .groupBy(verification_ledger.content_item_id)
    .all();
  return new Map(rows.filter((r) => r.at).map((r) => [r.id, r.at!] as const));
}

function toVerdict(db: Db, r: typeof review_requests.$inferSelect, reviewer: string, decided?: Map<string, string>): ExpertVerdict | null {
  if (!r.action || !r.completed_at) return null;
  const completed = r.completed_at;
  const last = decided?.get(r.target_id);
  const later = decided
    ? !!last && last > completed
    : db
        .select({ at: verification_ledger.at })
        .from(verification_ledger)
        .where(and(eq(verification_ledger.content_item_id, r.target_id), gt(verification_ledger.at, completed), notBySignet(verification_ledger.actor_id)))
        .get();
  // A recheck packet's plain approval is the recheck itself (D-029); nothing is left to confirm.
  const recheck = !!r.requested_action?.startsWith(RECHECK_ASK) && r.action === "approve_accurate";
  const v = {
    review_id: r.review_id,
    content_item_id: r.target_id,
    reviewer,
    action: r.action as VerdictAction,
    reason: r.reason,
    conditions: r.conditions,
    requested_domain: r.requested_domain,
    version: r.version,
    at: r.completed_at,
  };
  return { ...v, settled: !!later || recheck, suggestion: suggestionFor(v) };
}

export function verdictsFor(db: Db, content_item_id: string): ExpertVerdict[] {
  return load(db, and(eq(review_requests.target_type, "content_item"), eq(review_requests.target_id, content_item_id), eq(review_requests.status, "completed")))
    .map(({ r, reviewer }) => toVerdict(db, r, reviewer))
    .filter((v): v is ExpertVerdict => !!v)
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** The newest verdict on the entry that no trust decision has followed yet. */
export const openVerdict = (verdicts: ExpertVerdict[]) => verdicts.find((v) => !v.settled) ?? null;

/** Verdicts waiting on a person across the library, oldest first, one per entry still in use. */
export type VerdictToConfirm = ExpertVerdict & { title: string; owner_id: string | null };

export function verdictsToConfirm(db: Db): VerdictToConfirm[] {
  const rows = db
    .select({ r: review_requests, reviewer: people.name, title: content_items.title, owner_id: content_items.owner_id, trust: content_items.trust_status })
    .from(review_requests)
    .innerJoin(people, eq(people.person_id, review_requests.reviewer_person_id))
    .innerJoin(content_items, eq(content_items.content_item_id, review_requests.target_id))
    .where(and(eq(review_requests.target_type, "content_item"), eq(review_requests.status, "completed"), isNotNull(review_requests.action)))
    .orderBy(asc(review_requests.completed_at))
    .all();
  const decided = lastDecisions(db, [...new Set(rows.map(({ r }) => r.target_id))]);
  const seen = new Set<string>();
  const out: VerdictToConfirm[] = [];
  for (const { r, reviewer, title, owner_id, trust } of [...rows].reverse()) {
    if (seen.has(r.target_id) || isRetired(trust)) continue;
    seen.add(r.target_id);
    const v = toVerdict(db, r, reviewer, decided);
    if (v && !v.settled) out.push({ ...v, title, owner_id });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}


/**
 * An expert said TSI can't support what the entry says. Until its
 * owner records a trust decision (promoteContentItem clears it), drafting leaves the entry out:
 * the verdict is a strong enough signal not to paste the words into another bid, while the owner
 * still makes the call (D-071). The mark rides on the entry so retrieval reads it with the row.
 */
const EXPERT_HOLD = "expert_hold";

export function holdForVerdict(db: Db, input: { content_item_id: string; review_id: string; reviewer: string; reason: string | null; at: string }) {
  const item = db.select({ metadata: content_items.metadata }).from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item) return;
  const metadata = { ...(item.metadata ?? {}), [EXPERT_HOLD]: { review_id: input.review_id, reviewer: input.reviewer, reason: input.reason, at: input.at } };
  db.update(content_items).set({ metadata }).where(eq(content_items.content_item_id, input.content_item_id)).run();
}

/** The hold on an entry, when an expert's "can't support" verdict is still waiting on its owner. */
export function expertHold(metadata: Record<string, unknown> | null | undefined): { reviewer: string; reason: string | null; at: string } | null {
  const h = metadata?.[EXPERT_HOLD] as { reviewer?: unknown; reason?: unknown; at?: unknown } | undefined;
  return h && typeof h.at === "string" ? { reviewer: String(h.reviewer ?? ""), reason: typeof h.reason === "string" ? h.reason : null, at: h.at } : null;
}
