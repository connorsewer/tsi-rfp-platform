import { and, eq } from "drizzle-orm";
import { DAY_MS } from "@/lib/time/day";
import type { Db } from "@/lib/domain/db";
import { content_items, proposed_changes, required_artifacts, response_items } from "@/lib/domain/schema";
import { isRetired } from "@/lib/domain/trust-sets";
import { bulkTrustDecision } from "./bulk";
import { neverUsed } from "./cleanup";
import { bidsByEntry, lastAppEdits } from "./shipped";

/**
 * D-546. Retire by rule: an entry the Library imported and nobody has touched since leaves circulation,
 * so drafting, search and review stop meeting it. The rule only takes an entry out when every one of these
 * holds, and the first that fails is the reason it stays:
 *   - it is in use (not already retired);
 *   - it came from an import with a use history (`neverUsed`, cleanup.ts), not written in Signet;
 *   - nobody has reviewed it: its trust status is still the import's own;
 *   - Responsive never counted a use of it, and no bid has gone out with it since (`neverUsed`);
 *   - it was added to Responsive at least a year ago, so "never used" means a year of no use (Responsive's
 *     count until July 2026, the bids sent since), not an answer added weeks before the count stopped. On
 *     Nov 12 every never-used entry had been added in 2026. An entry with no Responsive date is kept;
 *   - no past bid repeats or rewords it, and no sent RFP cites it (`bidsByEntry`, shipped.ts);
 *   - no answer in any RFP cites it, sent or still being drafted, and no RFP attaches it as a required file
 *     (D-021), so no bid in progress loses a source;
 *   - nobody has edited it in Signet, and no change to it waits for a person;
 *   - the latest backtest did not name it: cited, closest to what TSI sent, or repeating a sent answer.
 * Retiring is the Library's own Retire (archived), as one bulk batch, so Undo on the batch puts every
 * entry back, and each entry's page can bring one back. Nothing is deleted.
 */

export const KEEP_REASONS = ["retired", "not_imported", "reviewed", "used", "recent", "sent", "cited", "edited", "proposed", "backtest"] as const;
export type KeepReason = (typeof KEEP_REASONS)[number];

export const KEEP_WORDS: Record<KeepReason, string> = {
  retired: "already retired",
  not_imported: "not from an import with a use count",
  reviewed: "a person has reviewed it",
  used: "used in a bid (Responsive's count)",
  recent: "added to Responsive less than a year ago",
  sent: "a past bid repeats or rewords it",
  cited: "an RFP answer cites it, or an RFP attaches it as a required file",
  edited: "edited in Signet",
  proposed: "a change to it waits for a person",
  backtest: "the backtest drafted from it, found it closest, or found it repeats what TSI sent",
};

export interface RetireCandidate {
  id: string;
  title: string;
  origin: string;
  created_at: string;
  chars: number;
  text: string;
}

export interface RetireReview {
  candidates: RetireCandidate[];
  kept: Partial<Record<KeepReason, number>>;
}

interface Signals {
  sent: Set<string>;
  cited: Set<string>;
  edited: Map<string, string>;
  proposed: Set<string>;
  named: ReadonlySet<string>;
  /** Entries added after this day (YYYY-MM-DD) have not been watched for a year. */
  addedBy: string;
}

type Row = typeof content_items.$inferSelect;

/** How long an entry is watched for use before no use counts against it. */
const WATCHED_DAYS = 365;
const addedBy = (now: Date) => new Date(now.getTime() - WATCHED_DAYS * DAY_MS).toISOString().slice(0, 10);

/** The day Responsive says the entry was added, when the import kept it. */
function addedOn(r: Row): string | null {
  const d = (r.metadata as { created_date?: unknown } | null)?.created_date;
  return typeof d === "string" && /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null;
}

/** The first reason the rule keeps an entry in use, or null when it retires it. */
function keepReason(r: Row, s: Signals): KeepReason | null {
  if (isRetired(r.trust_status)) return "retired";
  if (!neverUsed({ origin: r.origin, used: 0, lastUsed: null })) return "not_imported";
  if (r.trust_status !== "imported_unreviewed" || r.approver_id || r.last_reviewed_at) return "reviewed";
  if (!neverUsed({ origin: r.origin, used: r.usage_count, lastUsed: r.last_used_at })) return "used";
  const added = addedOn(r);
  if (!added || added > s.addedBy) return "recent";
  if (s.sent.has(r.content_item_id)) return "sent";
  if (s.cited.has(r.content_item_id)) return "cited";
  if (s.edited.has(r.content_item_id)) return "edited";
  if (s.proposed.has(r.content_item_id)) return "proposed";
  if (s.named.has(r.content_item_id)) return "backtest";
  return null;
}

interface RuleInput {
  /** Entry ids the latest backtest named. */
  named?: ReadonlySet<string>;
  now?: Date;
}

function signals(db: Db, opts: RuleInput): Signals {
  const cited = new Set<string>();
  for (const r of db.select({ s: response_items.source_content_item_ids }).from(response_items).all()) for (const id of r.s ?? []) cited.add(id);
  for (const r of db.select({ id: required_artifacts.content_item_id }).from(required_artifacts).all()) if (r.id) cited.add(r.id);
  const proposed = new Set(
    db
      .select({ id: proposed_changes.target_id })
      .from(proposed_changes)
      .where(and(eq(proposed_changes.target_type, "content_item"), eq(proposed_changes.decision, "pending")))
      .all()
      .map((r) => r.id),
  );
  return { sent: new Set(bidsByEntry(db).keys()), cited, edited: lastAppEdits(db), proposed, named: opts.named ?? new Set(), addedBy: addedBy(opts.now ?? new Date()) };
}

function judged(db: Db, opts: RuleInput, ids?: readonly string[]) {
  const s = signals(db, opts);
  const want = ids ? new Set(ids) : null;
  return db
    .select()
    .from(content_items)
    .all()
    .filter((r) => !want || want.has(r.content_item_id))
    .map((r) => ({ row: r, reason: keepReason(r, s) }));
}

/** The dry run: what the rule would retire today, and how many entries each reason keeps. Writes nothing. */
export function retireReview(db: Db, opts: RuleInput = {}): RetireReview {
  const kept: Partial<Record<KeepReason, number>> = {};
  const candidates: RetireCandidate[] = [];
  for (const { row, reason } of judged(db, opts)) {
    if (reason) kept[reason] = (kept[reason] ?? 0) + 1;
    else candidates.push({ id: row.content_item_id, title: row.title, origin: row.origin, created_at: row.created_at, chars: row.content_text_or_reference.length, text: row.content_text_or_reference });
  }
  candidates.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { candidates, kept };
}

export type RetireListed =
  | { ok: true; batch_id: string; retired: number; left: Array<{ id: string; reason: KeepReason | "not_found" }>; message: string }
  | { ok: false; left: Array<{ id: string; reason: KeepReason | "not_found" }>; message: string };

/**
 * Retires the entries a person approved from the dry run's list, under that person. The rule is read
 * again at the moment of writing: an entry used, cited, reviewed or edited since the list was made is
 * left in use and named, so the write never goes past what the person saw.
 */
export function retireListed(db: Db, input: RuleInput & { ids: readonly string[]; actor_id: string }): RetireListed {
  if (!input.actor_id.trim()) return { ok: false, left: [], message: "A person has to make this change." };
  const unique = [...new Set(input.ids)];
  const now = judged(db, input, unique);
  const found = new Set(now.map((x) => x.row.content_item_id));
  const left: Array<{ id: string; reason: KeepReason | "not_found" }> = [
    ...unique.filter((id) => !found.has(id)).map((id) => ({ id, reason: "not_found" as const })),
    ...now.filter((x) => x.reason).map((x) => ({ id: x.row.content_item_id, reason: x.reason! })),
  ];
  const todo = now.filter((x) => !x.reason).map((x) => x.row.content_item_id);
  if (!todo.length) return { ok: false, left, message: "Nothing to retire: every listed entry is now kept by the rule." };
  const r = bulkTrustDecision(db, {
    ids: todo,
    choice: "archive",
    actor_id: input.actor_id,
    note: "Retired by rule (D-546): imported, never used, never sent, never cited, never reviewed. Undo on this batch puts it back.",
  });
  if (!r.ok) return { ok: false, left, message: r.message };
  return { ok: true, batch_id: r.batch_id!, retired: r.changed!, left, message: r.message };
}

const ENTRY_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Every entry id a backtest output names, in any column: what it cited and what it found closest. */
export function idsNamedIn(text: string): Set<string> {
  return new Set([...text.matchAll(ENTRY_ID)].map((m) => m[0].toLowerCase()));
}
