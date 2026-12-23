import { addedWordsOn } from "@/lib/write/added-words";
import { diffWords } from "diff";
import { and, asc, desc, eq, gt, gte, inArray, isNull, like, or, sql } from "drizzle-orm";
import { policy } from "@/config/policy";
import type { Db } from "@/lib/domain/db";
import { accounts, ai_runs, content_item_versions, content_items, domain_owners, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { DiffPart } from "@/lib/export/changes-view";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { DAY_MS } from "@/lib/time/day";
import { APPROVED_TRUST, isRetired } from "@/lib/domain/trust-sets";
import { promoteContentItem } from "@/lib/domain/trust";
import { citedOrder, stripMarkers } from "@/lib/export/word-tags";
import { withoutFigures } from "@/lib/exhibits/figures";
import { jaccard, shingles } from "@/lib/retrieve/refine-similarity";
import { notPractice } from "@/lib/tour/practice-scope";
import { notDuplicate } from "@/lib/rfp/duplicates";
import { rfpShortName } from "@/lib/rfp/short-name";
import { createContentItem, editContentItem } from "./edit";
import { approvalConditions } from "./entry-acts";
import { approvedCandidate, approvedCandidates, decidedIds, type ApprovedCandidate } from "./inbox";
import { undoneDecisionIds } from "./inbox-undo";
import { clientNamedIn, splitClientLines } from "./client-lines";
import { isOneClient } from "./one-client-read";
import { CONDITIONS_PREFIX } from "./trust-decision";
import { suggestOwner, type OwnerSuggestion } from "./owner-suggest";
import { sentAnswerIds } from "./sent-answers";
import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { isApprovedStatus } from "@/lib/review/approved";
import { rowNamesFor } from "@/lib/extract/row-name";
import { entryBody, entryTitle } from "./new-entry";

/**
 * D-226. Approved once, approved. A person's approval of an answer on an RFP counts for the
 * library when that person is someone the library trusts for the entry: its owner, an owner of
 * one of its subject areas, or a super admin. The approval stays theirs (rules.ts rule 12): the
 * ledger row names them and the RFP answer they approved.
 *
 * This step: an answer sent with an approved entry's words unchanged counts as that entry's
 * recheck. The review date is restamped under the approver's name, so the entry leaves the
 * recheck queue (D-023) until its next turn.
 *
 * Step 2: an answer the Inbox offers as a revision of an approved entry it cites becomes that
 * entry's next version and keeps its approval, when Jev has read the two as interchangeable, the
 * answer carries no open flags, and nobody changed the entry since the answer
 * was first drafted. The Inbox lists what was taken for a month, and `undoCarry` takes one back.
 *
 * Step 3: an answer that names the client carries its general changes; the client's lines stay on
 * the RFP. One written for the client throughout stays in the Inbox.
 *
 * When: once the package goes out, from the versions the submission receipt names (D-566,
 * `sentAnswerIds`). An approval while the bid is drafted never reaches the library by itself.
 * Receipts from before `CARRY_STARTS` are left as they are.
 */

export const CARRY_STARTS = "2026-10-16";

/** At or above this word overlap an answer is the entry's own words (the refine pass's fold line, D-027). */
const SAME_WORDS = 0.85;

/** Every write a carried approval makes shares this, so the Inbox can tell them from a person's own update. */
const carryCorrelation = (response_item_id: string) => `library-carry-${response_item_id}`;
/** Step 6 counts take-backs by this; "takeback" never matches a carry's `library-carry-%`. */
export const TAKE_BACK_PREFIX = "library-takeback-";
const takeBackCorrelation = (content_item_id: string, version: number) => `${TAKE_BACK_PREFIX}${content_item_id}-${version}`;

const OWNER_ROLES = ["primary", "backup", "approver"] as const;

type Entry = typeof content_items.$inferSelect;

/** Whether this person's approval on an RFP counts as a library approval of the entry. */
export function trustedFor(db: Db, actor_id: string, entry: Pick<Entry, "owner_id" | "domain_tags">, now: string = new Date().toISOString()): boolean {
  const account = db.select().from(accounts).where(eq(accounts.actor_id, actor_id)).get();
  if (!account || account.turned_off_at) return false;
  if (account.role === "super_admin") return true;
  if (entry.owner_id && entry.owner_id === account.person_id) return true;
  if (!entry.domain_tags.length) return false;
  const owns = db
    .select({ id: domain_owners.domain_owner_id })
    .from(domain_owners)
    .where(
      and(
        eq(domain_owners.person_id, account.person_id),
        inArray(domain_owners.domain, entry.domain_tags),
        inArray(domain_owners.role_type, [...OWNER_ROLES]),
        or(isNull(domain_owners.effective_to), gt(domain_owners.effective_to, now)),
      ),
    )
    .get();
  return !!owns;
}

export interface CarryReport {
  /** Answers looked at. */
  answers: number;
  /** Entries whose review was restamped. */
  rechecked: Array<{ content_item_id: string; response_item_id: string; actor_id: string }>;
  /** Entries that took the approved words as their next version. */
  revised: Array<{ content_item_id: string; response_item_id: string; actor_id: string; version: number }>;
  /** New entries made from approved answers with nothing close in the library (step 4). */
  added: Array<{ content_item_id: string; response_item_id: string; actor_id: string }>;
}

type Answer = { r: typeof response_items.$inferSelect; rfp_name: string; label: string };

/** The sent answers whose approval is due to reach the library. */
function dueAnswers(db: Db, opts: { response_item_ids?: string[]; rfp_id?: string }): Answer[] {
  let ids = [...sentAnswerIds(db, { rfp_id: opts.rfp_id, since: CARRY_STARTS })];
  if (opts.response_item_ids) {
    const wanted = new Set(opts.response_item_ids);
    ids = ids.filter((id) => wanted.has(id));
  }
  if (!ids.length) return [];
  const found = db
    .select({ r: response_items, rfp_name: rfp_opportunities.rfp_name })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    // D-132, D-145: a practice RFP's or a duplicate's approvals never reach the library.
    .where(and(inArray(response_items.response_item_id, [...new Set(ids)]), notPractice(response_items.rfp_id), notDuplicate(response_items.rfp_id)))
    .all()
    .filter(({ r }) => isApprovedStatus(r.status) && !!r.owner_approved_by && !!r.owner_approved_at);
  const names = rowNamesFor(db, found.map(({ r }) => r.requirement_id));
  return found.map(({ r, rfp_name }) => ({ r, rfp_name, label: names.get(r.requirement_id)! }));
}

/** An approved entry a person hasn't put on hold: the only kind an approval on an RFP can carry to. */
function carriesTo(e: Entry): boolean {
  if (!(APPROVED_TRUST as readonly string[]).includes(e.trust_status) || e.content_type === "attachment") return false;
  // An expert's "can't support" waits for a person's own decision on the entry.
  return !(e.metadata as Record<string, unknown> | null)?.expert_hold;
}

const withConditions = (db: Db, e: Entry, line: string) => {
  const conditions = e.trust_status === "approved_with_conditions" ? approvalConditions(db, e.content_item_id) : null;
  return [line, conditions ? `${CONDITIONS_PREFIX}${conditions}` : null].filter(Boolean).join("\n");
};

/** When the answer's first draft was written: an entry the library changed after that is not the one it was drafted from. */
function draftedAt(db: Db, requirement_id: string): string | null {
  return db.select({ at: response_items.created_at }).from(response_items).where(eq(response_items.requirement_id, requirement_id)).orderBy(asc(response_items.version)).get()?.at ?? null;
}

function changedSince(db: Db, content_item_id: string, at: string): boolean {
  return !!db
    .select({ v: content_item_versions.version })
    .from(content_item_versions)
    .where(and(eq(content_item_versions.content_item_id, content_item_id), gt(content_item_versions.created_at, at)))
    .get();
}

/**
 * Whose approval the library takes the words under: the person who approved them on the RFP, or
 * (step 5) an owner confirming someone else's approval, whose name the note gives as well.
 */
type By = { actor_id: string; approver: string | null };

const byApprover = (r: typeof response_items.$inferSelect): By => ({ actor_id: r.owner_approved_by!, approver: null });
const approvedBy = (by: By) => (by.approver ? `by ${by.approver} and confirmed by this person` : "by this person");

/**
 * Reuse: the entries the answer sent word for word. `matched` says the words were an entry's own
 * (so the answer is no next version of anything); `entries` are the ones this person's approval rechecks.
 */
function recheckTargets(db: Db, r: typeof response_items.$inferSelect, actor_id: string): { matched: boolean; entries: Entry[] } {
  const cited = [...new Set([...r.source_content_item_ids, ...citedOrder(r.response_text)])];
  if (!cited.length) return { matched: false, entries: [] };
  // D-233: a graphic in the answer is the RFP's exhibit, not words the entry could share.
  const words = shingles(withoutFigures(stripMarkers(r.response_text)));
  let matched = false;
  const entries: Entry[] = [];
  for (const e of db.select().from(content_items).where(inArray(content_items.content_item_id, cited)).all()) {
    if (!carriesTo(e) || jaccard(words, shingles(e.content_text_or_reference)) < SAME_WORDS) continue;
    matched = true;
    if (e.last_reviewed_at && e.last_reviewed_at >= r.owner_approved_at!) continue;
    // The approver vouched for the words as they stood; an entry edited since waits for a person.
    if (changedSince(db, e.content_item_id, r.owner_approved_at!)) continue;
    if (trustedFor(db, actor_id, e)) entries.push(e);
  }
  return { matched, entries };
}

/** Reuse: the entry's own words went out, so the approval counts as its recheck. */
function recheck(db: Db, a: Answer, report: CarryReport, by: By): boolean {
  const { r, rfp_name, label } = a;
  const { actor_id } = by;
  const { matched, entries } = recheckTargets(db, r, actor_id);
  for (const e of entries) {
    const note = withConditions(db, e, `Sent unchanged as ${label} in ${rfp_name}, approved there ${approvedBy(by)}. That counts as this entry's recheck.`);
    promoteContentItem(db, { content_item_id: e.content_item_id, to: e.trust_status, actor_id, note, correlation_id: carryCorrelation(r.response_item_id) });
    report.rechecked.push({ content_item_id: e.content_item_id, response_item_id: r.response_item_id, actor_id });
  }
  return matched;
}

/**
 * Improved: the answer is the next version of the entry it was drafted from, by the Inbox's own
 * reading (close enough, and Jev read them as the same answer), with no flagged claim in it. The
 * entry keeps its approval, now the approver's. Anything less sure stays in the Inbox.
 *
 * Step 3: lines naming the client (its name or short name) stay on the RFP and the general
 * changes carry (`splitClientLines`). An entry written for one client takes nothing on its own.
 */
/**
 * D-423. Words a person kept from a best guess, or any answer with a blank left, never reach the
 * library on their own: Library › Inbox offers them to a person like any new answer. D-540: nor do
 * words a person added through Ask that no source holds.
 */
function heldForPerson(db: Db, r: typeof response_items.$inferSelect): boolean {
  if (leftoversIn(r.response_text).length) return true;
  if (r.ai_run_id && db.select({ task: ai_runs.task_id }).from(ai_runs).where(eq(ai_runs.ai_run_id, r.ai_run_id)).get()?.task === "AI-TASK-047") return true;
  // One indexed read of this question's additions, last: the cheaper checks settle most answers first.
  return addedWordsOn(db, r).length > 0;
}

/** The answer as the Inbox would offer it, or null when the library never takes it on its own. */
const offerOf = (db: Db, r: typeof response_items.$inferSelect): ApprovedCandidate | null => (heldForPerson(db, r) ? null : approvedCandidate(db, r.response_item_id));

type Target = { c: ApprovedCandidate; e: Entry; text: string; client: string | null };

function reviseTarget(db: Db, r: typeof response_items.$inferSelect, c: ApprovedCandidate | null, decided: Set<string>, actor_id = r.owner_approved_by): Target | null {
  if (!c || decided.has(c.id) || c.kind !== "revise" || !c.match || !c.cited.includes(c.match.content_item_id)) return null;
  if (typeof c.match.same !== "number" || c.match.same < policy.library.fold_accept.value) return null;
  if (c.flags.length || !actor_id) return null;
  const e = db.select().from(content_items).where(eq(content_items.content_item_id, c.match.content_item_id)).get();
  if (!e || !carriesTo(e) || !trustedFor(db, actor_id, e)) return null;
  // Another RFP's words reached the entry after this answer was drafted: a person picks between them.
  const since = draftedAt(db, r.requirement_id);
  if (!since || changedSince(db, e.content_item_id, since)) return null;
  const rfp = db.select({ issuer: rfp_opportunities.issuer_name, short: rfp_opportunities.client_short_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, r.rfp_id)).get();
  const split = splitClientLines(e.content_text_or_reference, c.text, [rfp?.issuer ?? "", rfp?.short ?? "", c.names_client ?? ""]);
  if (split.kind === "held") return null;
  if (split.kind === "split" && isOneClient(e.metadata, e.content_hash)) return null;
  // Lines say the client by its short name when it has one (D-219): "The lines naming SGI".
  return split.kind === "split" ? { c, e, text: split.text, client: rfp?.short?.trim() || rfp?.issuer || split.client } : { c, e, text: c.text, client: null };
}

function revise(db: Db, a: Answer, offer: ApprovedCandidate | null, decided: Set<string>, report: CarryReport, by: By): boolean {
  const { r, rfp_name, label } = a;
  const { actor_id } = by;
  const target = reviseTarget(db, r, offer, decided, actor_id);
  if (!target) return false;
  const { c, e, text, client } = target;
  const edited = editContentItem(db, {
    content_item_id: e.content_item_id,
    body: text,
    actor_id,
    via: "app",
    note: `From the approved answer to ${label} in ${rfp_name}.${client ? ` The lines naming ${client} stayed on the RFP.` : ""}`,
    related_object_id: r.response_item_id,
    candidate: c.id,
    base_version: e.version,
    keep_trust: true,
  });
  if (!edited.ok) return false;
  const note = withConditions(db, e, `Version ${edited.version} approved as ${label} in ${rfp_name} ${approvedBy(by)}.`);
  promoteContentItem(db, { content_item_id: e.content_item_id, to: e.trust_status, actor_id, note, correlation_id: carryCorrelation(r.response_item_id) });
  report.revised.push({ content_item_id: e.content_item_id, response_item_id: r.response_item_id, actor_id, version: edited.version });
  return true;
}

/** The condition a new entry from an RFP answer is approved with (step 4). */
export const firstUsedFor = (rfp_name: string) => `First used for ${rfp_name}. Check it fits before reusing it.`;

/**
 * Step 4. New: the answer has nothing close in the library (no entry in the judge band, or Jev
 * read the closest as a different answer), no flagged claim, and a question that doesn't name the
 * client. It becomes a new entry, approved with the condition "First used for <RFP>", when the
 * approver owns its subject area or is a super admin. The client's lines stay on the RFP (step 3);
 * an answer written for the client throughout stays in the Inbox.
 */
type NewTarget = { c: ApprovedCandidate; text: string; client: string | null };

function addTarget(db: Db, r: typeof response_items.$inferSelect, c: ApprovedCandidate | null, decided: Set<string>, actor_id = r.owner_approved_by): NewTarget | null {
  if (!c || decided.has(c.id) || c.kind !== "create" || c.flags.length || !actor_id) return null;
  // A close entry Jev hasn't read may be the same answer: a person decides, or the read does.
  if (c.match && typeof c.match.same !== "number") return null;
  if (!trustedFor(db, actor_id, { owner_id: null, domain_tags: c.domains })) return null;
  const rfp = db.select({ issuer: rfp_opportunities.issuer_name, short: rfp_opportunities.client_short_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, r.rfp_id)).get();
  const names = [rfp?.issuer ?? "", rfp?.short ?? ""];
  // The question becomes the entry's title, so one naming the client waits for a person to retitle it.
  if (clientNamedIn(names, c.question)) return null;
  const split = splitClientLines("", c.text, names);
  if (split.kind === "held") return null;
  return split.kind === "split" ? { c, text: split.text, client: rfp?.short?.trim() || rfp?.issuer || split.client } : { c, text: c.text, client: null };
}

function add(db: Db, a: Answer, offer: ApprovedCandidate | null, decided: Set<string>, report: CarryReport, by: By): void {
  const { r, rfp_name, label } = a;
  const { actor_id } = by;
  const target = addTarget(db, r, offer, decided, actor_id);
  if (!target) return;
  const { c, text, client } = target;
  const created = createContentItem(db, {
    title: entryTitle(c.question),
    body: entryBody(text),
    domain_tags: c.domains,
    line_of_business_tags: c.lob && c.lob !== "OTHER" ? [c.lob] : [],
    actor_id,
    note: `From the approved answer to ${label} in ${rfp_name}.${client ? ` The lines naming ${client} stayed on the RFP.` : ""}`,
    origin: "rfp_answer",
    origin_ref: r.response_item_id,
    candidate: c.id,
  });
  if (!created.ok) return;
  decided.add(c.id);
  const note = `Approved as ${label} in ${rfp_name} ${approvedBy(by)}.\n${CONDITIONS_PREFIX}${firstUsedFor(rfp_name)}`;
  promoteContentItem(db, { content_item_id: created.item.content_item_id, to: "approved_with_conditions", actor_id, note, correlation_id: carryCorrelation(r.response_item_id) });
  report.added.push({ content_item_id: created.item.content_item_id, response_item_id: r.response_item_id, actor_id });
}

/**
 * Carries the due approvals to the library. Safe to run again: an entry reviewed since the
 * approval is not restamped, and an answer the library took (or a person decided) is not taken twice.
 */
export function carryApprovals(db: Db, opts: { response_item_ids?: string[]; rfp_id?: string } = {}): CarryReport {
  const answers = dueAnswers(db, opts);
  const report: CarryReport = { answers: answers.length, rechecked: [], revised: [], added: [] };
  if (!answers.length) return report;
  const decided = decidedIds(db);
  for (const a of answers) carryOne(db, a, decided, report, byApprover(a.r));
  return report;
}

function carryOne(db: Db, a: Answer, decided: Set<string>, report: CarryReport, by: By): void {
  if (recheck(db, a, report, by)) return;
  const offer = offerOf(db, a.r);
  if (!revise(db, a, offer, decided, report, by)) add(db, a, offer, decided, report, by);
}

/** What a person's approval would do with an answer, read without writing anything. */
export type CarryKind = "recheck" | "revise" | "add";

function carryKind(db: Db, r: typeof response_items.$inferSelect, offer: ApprovedCandidate | null, decided: Set<string>, actor_id: string): CarryKind | null {
  const { matched, entries } = recheckTargets(db, r, actor_id);
  if (matched) return entries.length ? "recheck" : null;
  if (reviseTarget(db, r, offer, decided, actor_id)) return "revise";
  return addTarget(db, r, offer, decided, actor_id) ? "add" : null;
}

/**
 * Step 5. Approvals by people the library doesn't trust for the entry (a writer who doesn't own
 * its subject area) wait for someone who is, as one batch per person and RFP: "Neil Writer
 * approved 12 answers in FAU collections that would update the library." Each item is one the
 * library would take had the viewer approved it; the viewer confirms them all at once, or opens
 * any in the Inbox below. Every check of steps 1 to 4 still holds.
 */
export interface ApprovalBatch {
  approver_id: string;
  /** The approver's person, the id Ask and the page name them by. */
  person_id: string;
  approver: string;
  rfp_id: string;
  rfp_name: string;
  /** "SGI RFP 26-26", as the rest of the app names it. */
  rfp_short: string;
  /** `text` is the requirement's own words, so the person sees what they're confirming. */
  items: Array<{ response_item_id: string; requirement_id: string; label: string; text: string; kind: CarryKind }>;
}

/** `fresh: false` for a page, which only shows the batches: Confirm reads them again at the library as it stands. */
export function othersApprovals(db: Db, viewer_id: string, { fresh = true }: { fresh?: boolean } = {}): ApprovalBatch[] {
  const answers = dueAnswers(db, {});
  if (!answers.length) return [];
  const decided = decidedIds(db);
  const roster = peopleNames(db);
  const personOf = new Map(db.select({ a: accounts.actor_id, p: accounts.person_id }).from(accounts).all().map((x) => [x.a, x.p]));
  const others = answers.filter((a) => a.r.owner_approved_by !== viewer_id);
  // Read once for all of them: a decided answer is never taken again, so only the others need an offer.
  const offers = approvedCandidates(db, others.filter((a) => !decided.has(`response_item:${a.r.response_item_id}`) && !heldForPerson(db, a.r)).map((a) => a.r.response_item_id), fresh);
  const batches = new Map<string, ApprovalBatch>();
  for (const a of others) {
    const approver_id = a.r.owner_approved_by!;
    const offer = offers.get(a.r.response_item_id) ?? null;
    if (carryKind(db, a.r, offer, decided, approver_id)) continue;
    const kind = carryKind(db, a.r, offer, decided, viewer_id);
    if (!kind) continue;
    const key = `${approver_id}\u0000${a.r.rfp_id}`;
    const person_id = personOf.get(approver_id);
    if (!person_id) continue;
    const batch = batches.get(key) ?? { approver_id, person_id, approver: actorName(approver_id, roster), rfp_id: a.r.rfp_id, rfp_name: a.rfp_name, rfp_short: a.rfp_name, items: [] };
    batch.items.push({ response_item_id: a.r.response_item_id, requirement_id: a.r.requirement_id, label: a.label, text: "", kind });
    batches.set(key, batch);
  }
  if (!batches.size) return [];
  const all = [...batches.values()];
  const rfps = new Map(
    db
      .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, [...new Set(all.map((b) => b.rfp_id))]))
      .all()
      .map((x) => [x.rfp_id, rfpShortName(x)]),
  );
  const texts = new Map(
    db
      .select({ id: requirements.requirement_id, text: requirements.requirement_text })
      .from(requirements)
      .where(inArray(requirements.requirement_id, all.flatMap((b) => b.items.map((i) => i.requirement_id))))
      .all()
      .map((x) => [x.id, x.text.replace(/\s+/g, " ").trim()]),
  );
  for (const b of all) {
    b.rfp_short = rfps.get(b.rfp_id) ?? b.rfp_name;
    for (const i of b.items) i.text = texts.get(i.requirement_id) ?? "";
  }
  return [...batches.values()].sort((x, y) => y.items.length - x.items.length || x.rfp_name.localeCompare(y.rfp_name));
}

/** "8 next versions, 3 new entries, 1 recheck". */
export function batchSummary(items: ReadonlyArray<{ kind: CarryKind }>): string {
  const n = (k: CarryKind) => items.filter((i) => i.kind === k).length;
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return [
    n("revise") ? plural(n("revise"), "next version", "next versions") : null,
    n("add") ? plural(n("add"), "new entry", "new entries") : null,
    n("recheck") ? plural(n("recheck"), "recheck", "rechecks") : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Confirms one batch: the library takes each answer as if the confirming person had approved it,
 * under their name, with the RFP approver's named in the note. Only the items that still qualify
 * for this person are taken; with `only` (the answers the person was shown), none approved since
 * is taken either, so a batch read a while ago can't carry more than it showed.
 */
export function confirmApprovals(db: Db, input: { person_id: string; rfp_id: string; actor_id: string; only?: readonly string[] }): { ok: true; message: string; report: CarryReport } | { ok: false; message: string } {
  const batch = othersApprovals(db, input.actor_id).find((b) => b.person_id === input.person_id && b.rfp_id === input.rfp_id);
  if (!batch) return { ok: false, message: "There is nothing from that person on that RFP for you to confirm. It may have been confirmed or decided already." };
  const shown = input.only ? new Set(input.only) : null;
  const ids = new Set(batch.items.map((i) => i.response_item_id).filter((id) => !shown || shown.has(id)));
  if (!ids.size) return { ok: false, message: "None of the answers shown can be confirmed now. They may have been confirmed or decided already." };
  const answers = dueAnswers(db, { response_item_ids: [...ids] });
  const report: CarryReport = { answers: answers.length, rechecked: [], revised: [], added: [] };
  const decided = decidedIds(db);
  const by: By = { actor_id: input.actor_id, approver: batch.approver };
  for (const a of answers) carryOne(db, a, decided, report, by);
  const taken = [...report.revised.map(() => ({ kind: "revise" as const })), ...report.added.map(() => ({ kind: "add" as const })), ...[...new Set(report.rechecked.map((x) => x.response_item_id))].map(() => ({ kind: "recheck" as const }))];
  return { ok: true, report, message: taken.length ? `Confirmed. The library took ${batchSummary(taken)} from ${batch.rfp_short}. Each can be taken back under Taken from RFPs.` : "Nothing was taken: those answers no longer qualify." };
}

/** For the write paths: carrying never stops an approval or a receipt from saving. */
export function carryQuietly(db: Db, opts: { response_item_ids?: string[]; rfp_id?: string }, onError: (err: unknown) => void): void {
  try {
    carryApprovals(db, opts);
  } catch (err) {
    onError(err);
  }
}

/** How long the Inbox lists what the library took from RFPs. */
const TAKEN_DAYS = 30;

export interface TakenVersion {
  content_item_id: string;
  title: string;
  trust_status: string;
  version: number;
  /** The entry's words before against the words it took. */
  parts: DiffPart[];
  rfp_id: string;
  rfp_name: string;
  requirement_id: string;
  label: string;
  by: string;
  at: string;
  /** Still the entry's current version, so Undo can put the words before back. */
  current: boolean;
  /** The client whose lines stayed on the RFP (step 3), if any did. */
  client: string | null;
  /** A new entry made from the answer (step 4), not the next version of one. */
  added: boolean;
  /** An added entry's condition, so the row says what "Approved with conditions" means. */
  condition: string | null;
  /** An added entry still with no owner, and whom to suggest (null when nobody fits): the row offers Make owner. */
  unowned: { suggestion: OwnerSuggestion | null } | null;
}

/** The versions the library took from RFP approvals in the last month, newest first. */
export function takenFromRfps(db: Db, now: Date = new Date()): TakenVersion[] {
  const since = new Date(now.getTime() - TAKEN_DAYS * DAY_MS).toISOString();
  const edits = db
    .select()
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, ["content.edited", "content.created"]), gte(workflow_events.event_at, since), like(sql`json_extract(${workflow_events.metadata}, '$.candidate')`, "response_item:%")))
    .orderBy(desc(workflow_events.sequence))
    .all();
  if (!edits.length) return [];
  const carried = new Set(
    db
      .select({ c: workflow_events.correlation_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "content.trust_status_changed"), like(workflow_events.correlation_id, "library-carry-%")))
      .all()
      .map((e) => e.c),
  );
  const roster = peopleNames(db);
  // D-572: what a taken-back receipt gave back is no longer the library's to list.
  const undone = undecidedEventIds(db);
  // D-572: a put back writes the carried words again under the same answer. One row per answer and entry, the newest, named
  // for the person the library first took the words under (the oldest write), not for who put the receipt back.
  const keyOf = (e: (typeof edits)[number]) => `${(e.metadata as { candidate?: string }).candidate}:${e.related_object_id}`;
  const firstBy = new Map<string, string>();
  for (const e of edits) if (!undone.has(e.event_id)) firstBy.set(keyOf(e), e.actor_id);
  const listed = new Set<string>();
  const out: TakenVersion[] = [];
  for (const e of edits) {
    const meta = (e.metadata ?? {}) as { candidate?: string; version?: number };
    const rid = meta.candidate!.slice("response_item:".length);
    if (undone.has(e.event_id) || !carried.has(carryCorrelation(rid)) || !e.related_object_id || !meta.version || listed.has(keyOf(e))) continue;
    listed.add(keyOf(e));
    const actor_id = firstBy.get(keyOf(e)) ?? e.actor_id;
    const entry = db.select().from(content_items).where(eq(content_items.content_item_id, e.related_object_id)).get();
    const answer = db
      .select({ r: response_items, rfp_name: rfp_opportunities.rfp_name, issuer: rfp_opportunities.issuer_name, short: rfp_opportunities.client_short_name, source_label: requirements.source_label, ordinal: requirements.ordinal })
      .from(response_items)
      .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
      .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
      .where(eq(response_items.response_item_id, rid))
      .get();
    if (!entry || !answer) continue;
    const words = db
      .select()
      .from(content_item_versions)
      .where(and(eq(content_item_versions.content_item_id, entry.content_item_id), inArray(content_item_versions.version, [meta.version - 1, meta.version])))
      .all();
    const before = words.find((w) => w.version === meta.version! - 1)?.body ?? "";
    const after = words.find((w) => w.version === meta.version)?.body ?? "";
    // The answer named the client and the version doesn't: its client lines stayed on the RFP.
    const names = [answer.issuer, answer.short ?? ""];
    const named = clientNamedIn(names, stripMarkers(answer.r.response_text));
    out.push({
      content_item_id: entry.content_item_id,
      title: entry.title,
      trust_status: entry.trust_status,
      version: meta.version,
      parts: diffWords(before, after).map((p) => ({ kind: p.added ? "add" : p.removed ? "del" : "same", text: p.value })),
      rfp_id: answer.r.rfp_id,
      rfp_name: answer.rfp_name,
      requirement_id: answer.r.requirement_id,
      label: "",
      // Step 5: someone else's approval, confirmed by the person the library took it under.
      by: answer.r.owner_approved_by && answer.r.owner_approved_by !== actor_id ? `${actorName(answer.r.owner_approved_by, roster)} and confirmed by ${actorName(actor_id, roster)}` : actorName(actor_id, roster),
      at: e.event_at,
      // A new entry someone has since retired is no longer the library's to take back.
      current: entry.version === meta.version && !isRetired(entry.trust_status),
      added: e.event_type === "content.created",
      condition: e.event_type === "content.created" ? firstUsedFor(answer.rfp_name) : null,
      client: named && !clientNamedIn(names, after) ? answer.short?.trim() || answer.issuer : null,
      unowned: e.event_type === "content.created" && !entry.owner_id && !isRetired(entry.trust_status) ? { suggestion: suggestOwner(db, entry, now) } : null,
    });
  }
  // D-585: each row named as its page names it, in one read for all of them.
  const names = rowNamesFor(db, out.map((o) => o.requirement_id));
  for (const o of out) o.label = names.get(o.requirement_id) ?? o.label;
  return out;
}

/**
 * Takes back a version the library took from an RFP: the words before come back as the next
 * version (nothing is deleted), approved by the person who takes it back. Only someone the
 * library trusts for the entry can, and only while the taken version is still the current one.
 */
export function undoCarry(db: Db, input: { content_item_id: string; version: number; actor_id: string }): { ok: true; message: string } | { ok: false; message: string } {
  const taken = takenFromRfps(db).find((t) => t.content_item_id === input.content_item_id && t.version === input.version);
  if (!taken) return { ok: false, message: "That version did not come from an RFP approval in the last month." };
  if (!taken.current) return { ok: false, message: `“${taken.title}” has changed since, so version ${input.version} stays. Edit the entry to change its words.` };
  const entry = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get()!;
  if (!trustedFor(db, input.actor_id, entry)) return { ok: false, message: "Only the entry's owner, an owner of its subject area or a super admin can take back an approved version. You can edit the entry, which sends it to review." };
  // A new entry has no words from before: taking it back archives it, and its words stay in its history.
  if (taken.added) {
    promoteContentItem(db, { content_item_id: entry.content_item_id, to: "archived", actor_id: input.actor_id, note: `Took back the entry the library added from ${taken.label} in ${taken.rfp_name}.`, correlation_id: takeBackCorrelation(entry.content_item_id, input.version) });
    return { ok: true, message: "Took it back. The entry is archived, so drafting no longer uses it." };
  }
  const before = db
    .select()
    .from(content_item_versions)
    .where(and(eq(content_item_versions.content_item_id, entry.content_item_id), eq(content_item_versions.version, input.version - 1)))
    .get();
  if (!before) return { ok: false, message: "The words before that version are not on record, so there is nothing to put back." };
  const edited = editContentItem(db, {
    content_item_id: entry.content_item_id,
    title: before.title,
    body: before.body,
    actor_id: input.actor_id,
    via: "app",
    note: `Took back version ${input.version}, from ${taken.label} in ${taken.rfp_name}.`,
    base_version: input.version,
    keep_trust: true,
  });
  if (!edited.ok) return edited;
  if ((APPROVED_TRUST as readonly string[]).includes(entry.trust_status)) {
    const note = withConditions(db, entry, `Version ${edited.version} puts back the words of version ${input.version - 1}.`);
    promoteContentItem(db, { content_item_id: entry.content_item_id, to: entry.trust_status, actor_id: input.actor_id, note, correlation_id: takeBackCorrelation(entry.content_item_id, input.version) });
  }
  return { ok: true, message: `Took it back. Version ${edited.version} has the words from before.` };
}

export type CarryLine =
  | { state: "will_take" | "took"; content_item_id: string; title: string; version: number; candidate_id: string; changed?: boolean; archived?: boolean; client?: string | null; sent?: boolean }
  | { state: "will_add"; title: string; candidate_id: string; client: string | null; condition: string; sent: boolean }
  | { state: "kept"; candidate_id: string };

/**
 * What the library does with one approved answer, for the line under it on the RFP: it will take
 * these words as an entry's next version, it took them, or a person kept them for this RFP only.
 * Null when the library won't take it on its own (it stays an Inbox answer, if anything).
 */
export function carryLine(db: Db, response_item_id: string): CarryLine | null {
  const r = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  if (!r || !isApprovedStatus(r.status)) return null;
  const candidate_id = `response_item:${response_item_id}`;
  const undone = undoneDecisionIds(db);
  const decision = db
    .select()
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, ["content.created", "content.edited", "content.candidate_dismissed"]), sql`json_extract(${workflow_events.metadata}, '$.candidate') = ${candidate_id}`))
    .orderBy(desc(workflow_events.sequence))
    .all()
    // D-566: a decision an Undo took back is no decision.
    .find((d) => !undone.has(d.event_id));
  if (decision?.event_type === "content.candidate_dismissed") return { state: "kept", candidate_id };
  if (decision) {
    const e = decision.related_object_id ? db.select().from(content_items).where(eq(content_items.content_item_id, decision.related_object_id)).get() : undefined;
    // An Update writes the entry's next version; Add as a new entry writes its first.
    const version = decision.event_type === "content.created" ? 1 : (decision.metadata as { version?: number } | null)?.version;
    return e && version ? { state: "took", content_item_id: e.content_item_id, title: e.title, version, candidate_id, changed: e.version !== version, archived: isRetired(e.trust_status) } : null;
  }
  // D-566: an unsent answer waits for its package; a sent one is taken at the next pass.
  const sent = sentAnswerIds(db, { rfp_id: r.rfp_id }).has(response_item_id);
  const offer = offerOf(db, r);
  const target = reviseTarget(db, r, offer, new Set());
  if (target) return { state: "will_take", content_item_id: target.e.content_item_id, title: target.e.title, version: target.e.version + 1, candidate_id, client: target.client, sent };
  const fresh = addTarget(db, r, offer, new Set());
  if (!fresh) return null;
  const rfp_name = db.select({ n: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, r.rfp_id)).get()?.n ?? "";
  return { state: "will_add", title: entryTitle(fresh.c.question), candidate_id, client: fresh.client, condition: firstUsedFor(rfp_name), sent };
}


/**
 * D-572: what the carry wrote for one answer, still standing. Its deciding event (`content.edited` or
 * `content.created` with the answer as candidate, under a carry correlation) and the version it made.
 */
interface CarriedWrite {
  event_id: string;
  response_item_id: string;
  content_item_id: string;
  version: number;
  added: boolean;
}

function carriedWrites(db: Db, response_item_ids: readonly string[]): CarriedWrite[] {
  if (!response_item_ids.length) return [];
  const undone = undecidedEventIds(db);
  const candidates = response_item_ids.map((id) => `response_item:${id}`);
  const carried = new Set(
    db
      .select({ c: workflow_events.correlation_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "content.trust_status_changed"), inArray(workflow_events.correlation_id, response_item_ids.map(carryCorrelation))))
      .all()
      .map((e) => e.c),
  );
  const out: CarriedWrite[] = [];
  const seen = new Set<string>();
  for (const e of db
    .select()
    .from(workflow_events)
    .where(and(inArray(workflow_events.event_type, ["content.edited", "content.created"]), inArray(sql`json_extract(${workflow_events.metadata}, '$.candidate')`, candidates)))
    .orderBy(desc(workflow_events.sequence))
    .all()) {
    const meta = (e.metadata ?? {}) as { candidate?: string; version?: number };
    const rid = meta.candidate!.slice("response_item:".length);
    // The newest write per answer; a person's own Add from the Inbox is theirs, not the carry's.
    if (seen.has(rid) || undone.has(e.event_id) || !carried.has(carryCorrelation(rid)) || !e.related_object_id || !meta.version) continue;
    seen.add(rid);
    out.push({ event_id: e.event_id, response_item_id: rid, content_item_id: e.related_object_id, version: meta.version, added: e.event_type === "content.created" });
  }
  return out;
}

/** D-572: the carry's decisions a taken-back receipt undid, while that take-back stands. Neither the Inbox nor the carry counts them as decided. */
export function undecidedEventIds(db: Db): Set<string> {
  const rows = db.all<{ id: string }>(sql`
    select j.value as id from workflow_events w, json_each(w.metadata, '$.undecided') j
    where w.event_type = 'submission.receipt_withdrawn'
      and not exists (select 1 from workflow_events r where r.event_type = 'submission.receipt_restored' and json_extract(r.metadata, '$.reverses') = w.event_id)`);
  return new Set(rows.map((r) => r.id));
}

/** One entry the library gave back, or put back again. */
export interface CarriedBack {
  /** The carry's deciding event, which the take-back undecides. */
  event_id: string;
  /** The answer the carry took the words from. A put back names it again, so a later take-back finds the words it put back. */
  response_item_id: string;
  content_item_id: string;
  title: string;
  added: boolean;
  /** The version the carry made. */
  carried: number;
  /** The version the take-back made (an update), or the carried one (an added entry, archived). */
  now: number;
}

/**
 * D-572: a receipt taken back takes back what the carry wrote for the answers only it sent. An update gets its words before
 * back as the next version, keeping its trust; an entry the carry added is archived. One changed since stays, by name. Run
 * under the receipt's own Undo, so it does not ask who trusts the entry (the carry did not either).
 */
export function takeBackCarried(db: Db, input: { response_item_ids: readonly string[]; actor_id: string; why: string }): { back: CarriedBack[]; stays: string[] } {
  const back: CarriedBack[] = [];
  const stays: string[] = [];
  for (const w of carriedWrites(db, input.response_item_ids)) {
    const entry = db.select().from(content_items).where(eq(content_items.content_item_id, w.content_item_id)).get();
    if (!entry) continue;
    if (entry.version !== w.version || isRetired(entry.trust_status)) {
      stays.push(`“${entry.title}” stays: it was ${entry.version !== w.version ? "edited" : "archived"} since.`);
      continue;
    }
    const correlation_id = takeBackCorrelation(entry.content_item_id, w.version);
    if (w.added) {
      promoteContentItem(db, { content_item_id: entry.content_item_id, to: "archived", actor_id: input.actor_id, note: input.why, correlation_id });
      back.push({ event_id: w.event_id, response_item_id: w.response_item_id, content_item_id: entry.content_item_id, title: entry.title, added: true, carried: w.version, now: w.version });
      continue;
    }
    const before = db.select().from(content_item_versions).where(and(eq(content_item_versions.content_item_id, entry.content_item_id), eq(content_item_versions.version, w.version - 1))).get();
    if (!before) {
      stays.push(`“${entry.title}” stays: its words before are not on record.`);
      continue;
    }
    const edited = editContentItem(db, { content_item_id: entry.content_item_id, title: before.title, body: before.body, actor_id: input.actor_id, via: "app", note: input.why, base_version: w.version, keep_trust: true });
    if (!edited.ok) {
      stays.push(`“${entry.title}” stays: ${edited.message}`);
      continue;
    }
    back.push({ event_id: w.event_id, response_item_id: w.response_item_id, content_item_id: entry.content_item_id, title: entry.title, added: false, carried: w.version, now: edited.version });
  }
  return { back, stays };
}

/** D-572: the Redo of a take-back. Each entry gets the carried words (or its trust) back while it still holds what the take-back left. */
export function putBackCarried(db: Db, input: { back: readonly CarriedBack[]; actor_id: string; why: string }): { stays: string[] } {
  const stays: string[] = [];
  for (const b of input.back) {
    const entry = db.select().from(content_items).where(eq(content_items.content_item_id, b.content_item_id)).get();
    if (!entry || entry.version !== b.now || (b.added && entry.trust_status !== "archived")) {
      stays.push(`“${b.title}” stays as it is: it was changed since.`);
      continue;
    }
    if (b.added) {
      promoteContentItem(db, { content_item_id: entry.content_item_id, to: "approved_with_conditions", actor_id: input.actor_id, note: input.why });
      continue;
    }
    const carried = db.select().from(content_item_versions).where(and(eq(content_item_versions.content_item_id, entry.content_item_id), eq(content_item_versions.version, b.carried))).get();
    // The put-back version names the answer again, so it is the carry's write a later take-back finds.
    const edited = carried && editContentItem(db, { content_item_id: entry.content_item_id, title: carried.title, body: carried.body, actor_id: input.actor_id, via: "app", note: input.why, base_version: b.now, keep_trust: true, candidate: `response_item:${b.response_item_id}` });
    if (!edited || !edited.ok) stays.push(`“${b.title}” stays as it is: its carried words could not be put back.`);
  }
  return { stays };
}
