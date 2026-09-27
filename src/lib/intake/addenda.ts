import fs from "node:fs";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_chunks, intake_events, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { addFilesToRfp } from "@/lib/ingest/add-files";
import { isAwaiting } from "@/lib/rfp/lifecycle";
import { intakeDetail, reviewIntake, stagedText, type IntakeEventRow } from "./intake";
import { notPractice } from "@/lib/tour/practice-scope";
import { policy } from "@/config/policy";
import type { NoticeKind, TriageRead } from "./triage-judge";

/**
 * Audit I-02. An addendum, amendment or Q&A sheet for an RFP already on file is not a new
 * opportunity: it belongs in that RFP's package, where the addenda tracker reads it. This
 * suggests which RFP an intake item names (no model: the words and numbers it carries) and
 * moves its files there when a person says so.
 *
 * Jev audit step 9: what kind of notice it is comes from Jev's intake read when Jev was sure
 * (new work, an addendum, an award or regret). The word lists below decide only for items read
 * before that, or where Jev was unsure. Picking the RFP stays with the words and numbers.
 */

export interface RfpChoice {
  rfp_id: string;
  rfp_name: string;
  issuer_name: string;
}

export interface AddendumTarget extends RfpChoice {
  /** Why this RFP, in words a person can check. */
  why: string;
}

const ADDENDUM = /\b(addend(um|a)|amendment|q\s*&\s*a|questions? and answers|clarification|bulletin)\b/i;
const STOP = new Set(["the", "and", "for", "rfp", "rfq", "rfi", "request", "proposal", "proposals", "services", "service", "of", "to", "a", "an", "no", "inc", "llc", "city", "county", "state", "department"]);

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !STOP.has(w));

/** RFPs still being worked: anything not closed. D-132: never a practice RFP. */
export function openRfps(db: Db): RfpChoice[] {
  return db
    .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, state: rfp_opportunities.lifecycle_state })
    .from(rfp_opportunities)
    .where(notPractice(rfp_opportunities.rfp_id))
    .all()
    .filter((r) => !r.state.endsWith("_closed"))
    .map(({ rfp_id, rfp_name, issuer_name }) => ({ rfp_id, rfp_name, issuer_name }))
    .sort((a, b) => a.rfp_name.localeCompare(b.rfp_name));
}

type IntakeRowRef = Pick<IntakeEventRow, "intake_event_id" | "subject_line" | "sender_name" | "sender_email" | "source_name">;

/**
 * The open RFP an addendum-looking item names, or null. A solicitation number in the subject,
 * notes or file names wins; otherwise the issuer's distinctive words in the sender or subject,
 * with at least one more word from the RFP's name. Items that don't read as an addendum get none.
 */
export function addendumTarget(db: Db, row: IntakeRowRef): AddendumTarget | null {
  const text = itemText(db, row);
  const kind = judgedKind(db, row.intake_event_id);
  const addendum = kind ? kind === "addendum" : ADDENDUM.test(text);
  return addendum ? rfpNamedIn(db, row, text, (state) => !state.endsWith("_closed")) : null;
}

/** Jev's read of what kind of notice the item is, from its classification, when at or above the triage line. */
export function judgedKind(db: Db, intake_event_id: string): NoticeKind | null {
  const event = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.classified")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const kind = (event?.metadata as { jev_read?: TriageRead | null } | undefined)?.jev_read?.notice_kind;
  return kind && kind.probability >= policy.intake.triage_accept.value ? kind.label : null;
}

/**
 * D-126 (AI gaps item 7). The buyer's award or regret notice arrives in intake like anything else.
 * When an item reads as one (and not as an addendum) and names an RFP that went out and is waiting
 * on its result, this says which, so the decision can file it there and Debrief can read it (D-118).
 */
const NOTICE =
  /\b(notice of (intent(ion)? to )?award|intent(ion)? to award|award(ed)? (notice|notification|letter|recommendation)|contract (has been |was )?awarded|has been awarded|regret|unsuccessful|not (been )?(selected|successful)|successful (proponent|bidder|respondent|vendor)|preferred (proponent|bidder|respondent|vendor)|debrief(ing)?)\b/i;

export function noticeTarget(db: Db, row: IntakeRowRef): AddendumTarget | null {
  const text = itemText(db, row);
  const kind = judgedKind(db, row.intake_event_id);
  const notice = kind ? kind === "award_notice" : NOTICE.test(text) && !ADDENDUM.test(text);
  return notice ? rfpNamedIn(db, row, text, isAwaiting) : null;
}

/**
 * D-126: the words of a notice intake holds, for Debrief to read (D-118). The subject, the notes and
 * any plain-text file; once the item is filed on the RFP, the text read from its files there too
 * (a PDF notice is read when it joins the package). Null when the item isn't for this RFP.
 */
export function noticeText(db: Db, intake_event_id: string, rfp_id: string, limit = 20_000): string | null {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, intake_event_id)).get();
  if (!row) return null;
  if (row.converted_rfp_id ? row.converted_rfp_id !== rfp_id : noticeTarget(db, row)?.rfp_id !== rfp_id) return null;
  const detail = intakeDetail(db, intake_event_id);
  const filed = row.converted_rfp_id
    ? ((db
        .select({ metadata: workflow_events.metadata })
        .from(workflow_events)
        .where(and(eq(workflow_events.intake_event_id, intake_event_id), eq(workflow_events.event_type, "intake_event.added_to_rfp")))
        .get()?.metadata as { package_item_ids?: string[] } | undefined)?.package_item_ids ?? [])
    : [];
  const chunks = filed.length
    ? db.select({ text: document_chunks.text }).from(document_chunks).where(inArray(document_chunks.package_item_id, filed)).orderBy(asc(document_chunks.package_item_id), asc(document_chunks.ordinal)).all().map((c) => c.text)
    : [];
  const text = [row.subject_line, detail.notes, stagedText(detail.files, limit), ...chunks].filter(Boolean).join("\n\n").trim();
  return text ? text.slice(0, limit) : null;
}

/** The subject, notes and file names: what a person sees before opening anything. */
function itemText(db: Db, row: IntakeRowRef): string {
  const detail = intakeDetail(db, row.intake_event_id);
  return [row.subject_line, detail.notes, ...detail.files.map((f) => f.original_filename)].filter(Boolean).join(" ");
}

/** The best RFP in `states` the item names: its solicitation number, or the issuer's words and one of the name's. */
function rfpNamedIn(db: Db, row: IntakeRowRef, text: string, inState: (state: string) => boolean): AddendumTarget | null {
  const haystack = ` ${[text, row.sender_name, row.sender_email, row.source_name].filter(Boolean).join(" ").toLowerCase()} `;
  const have = new Set(words(haystack));

  const rfps = db
    .select({ rfp_id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number, state: rfp_opportunities.lifecycle_state })
    .from(rfp_opportunities)
    // D-132: an addendum never lands on a practice RFP.
    .where(notPractice(rfp_opportunities.rfp_id))
    .all()
    .filter((r) => inState(r.state));

  let best: { rfp: (typeof rfps)[number]; score: number; why: string } | null = null;
  for (const rfp of rfps) {
    const number = rfp.solicitation_number?.trim().toLowerCase();
    if (number && number.length >= 3 && haystack.includes(number)) {
      const candidate = { rfp, score: 100, why: `It names solicitation ${rfp.solicitation_number}.` };
      if (!best || candidate.score > best.score) best = candidate;
      continue;
    }
    const issuer = words(rfp.issuer_name).filter((w) => have.has(w));
    const name = words(rfp.rfp_name).filter((w) => have.has(w) && !issuer.includes(w));
    if (issuer.length === 0 || issuer.length + name.length < 2) continue;
    const score = issuer.length * 10 + name.length;
    if (!best || score > best.score) best = { rfp, score, why: `It mentions ${rfp.issuer_name}${name.length ? ` and "${name.slice(0, 3).join(", ")}"` : ""}.` };
  }
  return best ? { rfp_id: best.rfp.rfp_id, rfp_name: best.rfp.rfp_name, issuer_name: best.rfp.issuer_name, why: best.why } : null;
}

export interface AddIntakeToRfpInput {
  intake_event_id: string;
  rfp_id: string;
  added_by: string;
  reason?: string | null;
}

/**
 * A person routes an intake item to an RFP already on file: the review is recorded, the staged
 * files join that RFP's package (a same-named file chains onto the one it replaces), and the
 * item links to the RFP. Nothing is deleted and no new RFP is created.
 */
export async function addIntakeToRfp(db: Db, input: AddIntakeToRfpInput): Promise<{ rfp_id: string; files: number }> {
  const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, input.intake_event_id)).get();
  if (!row) throw new Error("That intake item is gone. Reload the page.");
  if (row.converted_rfp_id) throw new Error("This item is already on an RFP.");
  // D-132: real intake never joins a practice RFP.
  const rfp = db.select().from(rfp_opportunities).where(and(eq(rfp_opportunities.rfp_id, input.rfp_id), notPractice(rfp_opportunities.rfp_id))).get();
  if (!rfp) throw new Error("Pick the RFP this belongs to.");

  const staged = intakeDetail(db, input.intake_event_id).files.filter((f) => fs.existsSync(f.path));
  const correlation_id = `intake-${input.intake_event_id}`;
  // Files first: a refused batch (too large) leaves the item as it was.
  const added =
    staged.length > 0
      ? await addFilesToRfp(db, rfp.rfp_id, {
          files: staged.map((f) => ({ original_filename: f.original_filename, buffer: fs.readFileSync(f.path) })),
          note: row.subject_line ?? "From intake",
          added_by: input.added_by,
          source_type: staged[0].source_type,
          correlation_id,
        })
      : null;
  reviewIntake(db, { intake_event_id: input.intake_event_id, review_outcome: "added_to_rfp", reviewed_by: input.added_by, reason: input.reason ?? null, correlation_id });

  const now = new Date().toISOString();
  db.update(intake_events).set({ state: "added_to_rfp", converted_rfp_id: rfp.rfp_id, updated_at: now }).where(eq(intake_events.intake_event_id, input.intake_event_id)).run();
  db.insert(workflow_events)
    .values({
      correlation_id,
      intake_event_id: input.intake_event_id,
      rfp_id: rfp.rfp_id,
      event_type: "intake_event.added_to_rfp",
      previous_state: row.state,
      new_state: "added_to_rfp",
      actor_type: "user",
      actor_id: input.added_by,
      reason: `Added to ${rfp.rfp_name}.`,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: { package_item_ids: added?.added.map((a) => a.package_item_id) ?? [] },
    })
    .run();
  return { rfp_id: rfp.rfp_id, files: added?.added.length ?? 0 };
}
