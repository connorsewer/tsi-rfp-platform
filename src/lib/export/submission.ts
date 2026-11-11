import crypto from "node:crypto";
import { span } from "@/lib/rfp/lifecycle";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import {
  outcome_records, requirements, rfp_opportunities, submission_authorizations, submission_receipts,
  workflow_events,
} from "@/lib/domain/schema";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { carryQuietly } from "@/lib/library/carry";
import { asksChecklistRow } from "./proposal/asks";
import { reminderRows } from "./reminders";
import { latestResponses } from "@/lib/domain/latest-version";
import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { BLANK } from "@/lib/draft/blanks";
import { labelFixer } from "@/lib/rfp/source-label";
import { label } from "@/lib/rfp/labels";
import { rfpIs } from "@/lib/rfp/state-words";
import { actorName } from "@/lib/shell/people";
import { deadlineConfirmation } from "@/lib/rfp/deadline-confirmed";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { lastEvent, recordEvent } from "./paths";
import { placeholderField } from "./proposal/build";
import { appendixLines, separateFiles } from "@/lib/exhibits/separate-files";
import { versionBytes } from "@/lib/exhibits/store";
import { formPointers } from "./places";
import { log } from "@/lib/log/logger";
import { stageRefusal, stageStatus } from "@/lib/ingest/stage-checks";
import { refList } from "@/lib/format/ref-list";
import { workChecks } from "@/lib/rfp/open-work";

/**
 * WO-export item 4. The submission record: what is still missing, the
 * authorization a person signs, the receipt they capture, and the outcome.
 * BR-019 and AGENTS.md rule 12: this app never submits. Every row here names
 * the human who made the call.
 */

export interface ChecklistItem {
  key: string;
  label: string;
  ok: boolean;
  /** A blocking item that is not ok refuses an authorization unless a condition explains it. */
  blocking: boolean;
  detail: string;
  /** Not ok because nobody has looked yet, rather than because something is missing (S-01). */
  unchecked?: boolean;
  /** The person whose confirmation makes this item met, when a person's word is what it rests on. */
  confirmed?: { by: string; at: string; note: string | null };
  /** Met only because there is nothing to check yet (no approved answer, no answer at all). Display: "Not yet", outside the count. */
  vacuous?: boolean;
  /** D-269: advisory (Signet's read, or a D-417 reminder a person marks), so outside the checks-met count and never blocking. */
  advisory?: boolean;
  /** One line per part, each linking where it is fixed. */
  lines?: { text: string; href: string }[];
}

/**
 * The one test for "this item blocks": the count, the rail and each row's mark all read it, so a
 * blocking item nobody has checked yet is drawn and counted as blocking, with "Not checked" beside it.
 */
export const blocksSubmission = (item: Pick<ChecklistItem, "blocking" | "ok">) => item.blocking && !item.ok;

export function submissionChecklist(db: Db, rfp_id: string, now: Date = new Date()): ChecklistItem[] {
  const exported = packageFiles(db, rfp_id).length > 0;
  const files = packageContents(db, rfp_id).map((c) => c.name);
  const auth = latestAuthorization(db, rfp_id);
  // D-419: an authorization covers one package. When its files change after, a named person authorizes it again.
  const changed = auth !== undefined && auth.package_checksum !== packageChecksum(db, rfp_id).checksum;
  const receipt = latestReceipt(db, rfp_id);
  // A blank or an unfilled [ClientName] left in an answer. Advisory: a person reads it.
  const fix = labelFixer(db, rfp_id);
  const reqs = new Map(db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.requirement_id, r] as const));
  const latest = latestResponses(db, rfp_id);
  const leftovers = [...latest].flatMap(([id, a]) => {
    const r = reqs.get(id);
    // A best guess's blanks have their own line below, which stops the bid.
    return leftoversIn(a.response_text.replace(BLANK, " ")).length ? [r ? (fix(r.source_label) ?? `#${r.ordinal + 1}`) : "an answer"] : [];
  });
  // D-259: the due date, with the person who stands behind it. Not blocking: by authorization the work was already planned on it.
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const due = rfp?.submission_deadline ?? null;
  const dueBy = rfp ? deadlineConfirmation(db, rfp) : null;
  const dueWords = due ? formatDeadlineTime(due, rfp?.submission_timezone ?? null) : null;
  // D-263 part 2: the branded file a person last downloaded, once there is one. Never blocking: the team finishes the letter in Word.
  const proposal = lastEvent(db, rfp_id, "proposal.downloaded");
  const proposalLeft = proposal ? brandedLeft(proposal.metadata.unfilled) : [];

  // Send's own advisory rows, each after the open-work row it reads beside. They never stop the send.
  const besides: Record<string, ChecklistItem[]> = {
    answers_checked: [
      {
        key: "no_blanks",
        label: "No answer has a blank left to fill",
        ok: leftovers.length === 0,
        vacuous: latest.size === 0,
        blocking: false,
        detail: leftovers.length === 0 ? "No blank or unfilled client name in any answer." : `Fill before it goes out: ${refList(leftovers)}.`,
      },
    ],
    required_artifacts: [
      // D-426: a section whose question points to the buyer's form says so in the Word files; a person checks the form goes with the bid.
      ...(() => {
        const forms = formPointers(db, rfp_id);
        if (!forms.length) return [];
        const n = forms.length;
        const all = forms.every((f) => f.tied);
        const listed = refList(forms.map((f) => f.section));
        return [
          {
            key: "form_pointers",
            label: "Each section that points to the buyer's form has its form",
            ok: all,
            blocking: false,
            ...(all ? {} : { unchecked: true }),
            detail: all
              ? `${n === 1 ? "The section that points" : `All ${n} sections that point`} to the buyer's form ${n === 1 ? "has" : "have"} an exhibit tied: ${listed}.`
              : `${n === 1 ? "1 section points" : `${n} sections point`} to the buyer's form: ${listed}. Check ${n === 1 ? "the form goes" : "each form goes"} with the bid.`,
            lines: [{ text: "Open Exhibits", href: `/rfps/${rfp_id}/exhibits` }],
          },
        ];
      })(),
      {
        key: "deadline_confirmed",
        label: "A person confirmed the submission deadline",
        ok: dueBy !== null,
        blocking: false,
        unchecked: !!due && !dueBy,
        confirmed: dueBy ? { by: dueBy.by, at: dueBy.at, note: null } : undefined,
        detail: !due
          ? "No submission deadline is on this RFP. Add it in the RFP's details."
          : dueBy
            ? `Due ${dueWords}, confirmed by ${actorName(dueBy.by)}.`
            : `Due ${dueWords}, from the RFP files or the CRM, and nobody has confirmed it. Check it against the RFP and any addenda, then confirm it.`,
      },
    ],
    signed_forms: [
      ...(proposal
        ? [
            {
              key: "branded_proposal",
              label: "The branded proposal has nothing left to fill",
              ok: proposalLeft.length === 0,
              blocking: false,
              detail:
                proposalLeft.length === 0
                  ? `Every field is filled in the last branded file downloaded, by ${actorName(proposal.actor_id)}.`
                  : `The last branded file downloaded, by ${actorName(proposal.actor_id)}, still shows ${proposalLeft.length === 1 ? "a [bracket]" : `${proposalLeft.length} [brackets]`}: ${refList(proposalLeft)}. Fill ${proposalLeft.length === 1 ? "it" : "them"} in and download it again, or finish ${proposalLeft.length === 1 ? "it" : "them"} in Word.`,
            },
          ]
        : []),
    ],
  };

  return [
    // D-481: every check that stops the send, in open work's order. A check open work adds shows here without a line of its own.
    ...workChecks(db, rfp_id, { now, stop: "send" }).flatMap((c): ChecklistItem[] => [
      { key: c.key, label: c.label, ok: !c.open, blocking: true, detail: c.detail, ...(c.unchecked !== undefined ? { unchecked: c.unchecked } : {}), ...(c.confirmed !== undefined ? { confirmed: c.confirmed } : {}), ...(c.vacuous !== undefined ? { vacuous: c.vacuous } : {}), ...(c.lines ? { lines: c.lines } : {}) },
      ...(besides[c.key] ?? []),
    ]),
    // D-269 (Nikki, 10-21): "check against the text" on the final checklist. Signet's read, so advisory and never blocking.
    ...(() => {
      const row = asksChecklistRow(db, rfp_id);
      return row
        ? [{ key: "rfp_asks", label: "The letter and summary look to cover what the RFP asks for", ok: row.ok, blocking: false, advisory: true, ...(row.unchecked ? { unchecked: true } : {}), detail: row.detail, lines: row.lines }]
        : [];
    })(),
    // D-417: what Signet cannot put in the branded file. A person's word that they did it, advisory and never blocking.
    ...reminderRows(db, rfp_id).map((r) => ({
      key: r.key,
      label: r.label,
      ok: r.mark?.done === true,
      blocking: false,
      advisory: true,
      detail: r.detail,
      ...(r.mark?.done ? { confirmed: { by: r.mark.by, at: r.mark.at, note: null } } : {}),
    })),
    {
      key: "package_files",
      label: "The package files are exported",
      ok: exported,
      blocking: false,
      detail:
        exported
          ? `An authorization covers ${files.join(", ")}.`
          : "Nothing is exported yet, so an authorization would cover no files.",
    },
    {
      key: "authorization",
      label: "A person authorized the submission",
      ok: auth !== undefined && !changed,
      blocking: false,
      detail: !auth
        ? "Nobody has authorized this submission yet."
        : changed
          ? `Package changed since authorized. ${auth.authorized_by} authorized it on ${auth.authorized_at}; a named person authorizes it again.`
          : `Authorized by ${auth.authorized_by} on ${auth.authorized_at}.`,
    },
    {
      key: "receipt",
      label: "A receipt is on the record",
      ok: receipt !== undefined,
      blocking: false,
      detail: receipt ? `${label(receipt.confirmation_type)} captured by ${actorName(receipt.submitted_by)}.` : "No receipt has been captured yet.",
    },
  ];
}

/** The page's own words for each [bracket] a downloaded file still shows. The template's own leftovers (an appendix's content, UAS's third proof point) are Word's to fill, not the page's. */
function brandedLeft(unfilled: unknown): string[] {
  const left = Array.isArray(unfilled) ? unfilled.filter((u): u is string => typeof u === "string") : [];
  return [...new Set(left.map(placeholderField).filter((f) => f.field !== null).map((f) => f.label))];
}

/**
 * A person confirms the solicitation asks for no separate artifacts, saying what they checked.
 * Only while extraction found none: once any are extracted, the checklist counts those instead.
 */
export function confirmNoArtifacts(db: Db, input: { rfp_id: string; actor_id: string; note: string }): Result<null> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.actor_id.trim()) return { ok: false, error: "Confirming needs a named person." };
  const note = input.note.trim();
  if (!note) return { ok: false, error: "Say what you checked, for example \"Section 5 lists no forms.\"" };
  if (artifactLibraryStates(db, input.rfp_id).length > 0) return { ok: false, error: "This RFP has required artifacts now. Provide those instead." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.none_confirmed",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: `submission-${input.rfp_id}`,
    reason: note,
    metadata: {},
  });
  return { ok: true, value: null };
}

export function latestAuthorization(db: Db, rfp_id: string) {
  return db.select().from(submission_authorizations).where(eq(submission_authorizations.rfp_id, rfp_id)).orderBy(desc(submission_authorizations.authorized_at)).get();
}
export function latestReceipt(db: Db, rfp_id: string) {
  return db.select().from(submission_receipts).where(eq(submission_receipts.rfp_id, rfp_id)).orderBy(desc(submission_receipts.submitted_at)).get();
}
export function latestOutcome(db: Db, rfp_id: string) {
  return db.select().from(outcome_records).where(eq(outcome_records.rfp_id, rfp_id)).orderBy(desc(outcome_records.confirmed_at)).get();
}

/**
 * The files an authorization covers: the branded proposal last put in the .zip (D-419; the plain Word
 * document never goes out) and the latest fill of each questionnaire, as their events recorded them.
 * Earlier files and the CRM CSV are not part of the package. A latest file that is gone from disk is
 * left out, not replaced by an older one.
 */
export function packageFiles(db: Db, rfp_id: string): string[] {
  return packageExports(db, rfp_id).map((f) => f.path);
}

/** The package files above, each with the name it goes out under and the time its event was recorded. */
function packageExports(db: Db, rfp_id: string): Array<{ path: string; name: string; at: string }> {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["proposal.downloaded", "export.xlsx_filled"])))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const latest = new Map<string, { path: string; name: string; at: string }>();
  for (const e of events) {
    // A branded download from Draft › Proposal keeps no file: only the one the .zip made counts.
    if (typeof e.metadata.path !== "string") continue;
    const key = e.event_type === "proposal.downloaded" ? "proposal" : `xlsx:${e.related_object_id}`;
    const name = e.event_type === "proposal.downloaded" && typeof e.metadata.file_name === "string" ? e.metadata.file_name : path.basename(e.metadata.path);
    if (!latest.has(key)) latest.set(key, { path: e.metadata.path, name, at: e.event_at });
  }
  return [...latest.values()].filter((f) => fs.existsSync(f.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * D-238: everything an authorization covers, each with the name a person reads: the package files
 * above, then (D-419) every separate file, under the name the .zip gives it ("Appendix A - Work plan.pdf").
 * A picture tied to a question goes out inside the Word document, which the export makes again when it changes.
 */
export function packageContents(db: Db, rfp_id: string): Array<{ path: string; name: string; exported_at: string | null }> {
  const files = packageExports(db, rfp_id).map((f) => ({ path: f.path, name: f.name, exported_at: f.at }));
  // An exhibit goes out as it was attached; no export makes it, so it has no export time.
  const exhibits = separateFiles(appendixLines(db, rfp_id))
    .filter((l) => versionBytes(l.file) !== null)
    .map((l) => ({ path: l.file.stored_path, name: l.file_name, exported_at: null }));
  return [...files, ...exhibits];
}

/** sha256 over the package files' own checksums: the package version this authorization covers. */
export function packageChecksum(db: Db, rfp_id: string): { checksum: string; files: string[]; names: string[]; contents: Array<{ name: string; exported_at: string | null }> } {
  const contents = packageContents(db, rfp_id);
  const digest = crypto.createHash("sha256");
  for (const { path: file } of contents) digest.update(`${file}:${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")}\n`);
  return { checksum: digest.digest("hex"), files: contents.map((c) => c.path), names: contents.map((c) => c.name), contents: contents.map(({ name, exported_at }) => ({ name, exported_at })) };
}

/**
 * The state machine authorizes from final_qa, which startFinalQa (./final-qa.ts) moves an RFP into.
 * Earlier states from drafting on are still accepted, because "Final QA is signed off" is a blocking
 * checklist item: skipping it takes a written condition, like any other unmet item. submission_ready
 * allows a re-authorization.
 */
const AUTHORIZABLE_STATES = span("drafting", "submission_ready");

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface AuthorizeInput {
  rfp_id: string;
  authorized_by: string;
  submission_method: (typeof E.SUBMISSION_METHOD)[number];
  conditions: string[];
  package_version: string;
  /** Why go, in the person's words. Kept on the event: the authorization row has no column for it. */
  rationale?: string;
}

/**
 * Always a person (BR-017, BR-019). An unmet blocking item refuses the
 * authorization; the way past it is to write down why, not to click again.
 */
export function authorizeSubmission(db: Db, input: AuthorizeInput): Result<typeof submission_authorizations.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.authorized_by.trim()) return { ok: false, error: "Name the person authorizing this submission." };
  if (!AUTHORIZABLE_STATES.includes(rfp.lifecycle_state)) {
    return {
      ok: false,
      error: `This RFP is ${rfpIs(rfp.lifecycle_state)}. A submission can be authorized once drafting has started and before it is submitted.`,
    };
  }

  // D-151: the Submit checks are a person's act, not something a condition writes around.
  const submitChecks = stageRefusal(stageStatus(db, input.rfp_id, "submit"));
  if (submitChecks) return { ok: false, error: submitChecks };

  const conditions = input.conditions.map((c) => c.trim()).filter(Boolean);
  const rationale = input.rationale?.trim() || null;
  const unmet = submissionChecklist(db, input.rfp_id).filter((i) => i.blocking && !i.ok);
  if (unmet.length > 0 && conditions.length === 0) {
    return {
      ok: false,
      error: `${unmet.length} ${unmet.length === 1 ? "item is" : "items are"} not met: ${unmet.map((i) => i.label.toLowerCase()).join("; ")}. Record a condition explaining why you are authorizing anyway.`,
    };
  }

  const { checksum, files } = packageChecksum(db, input.rfp_id);
  const row = db
    .insert(submission_authorizations)
    .values({
      rfp_id: input.rfp_id,
      package_version: input.package_version,
      package_checksum: checksum,
      submission_method: input.submission_method,
      authorized_by: input.authorized_by.trim(),
      conditions,
    })
    .returning()
    .get();

  db.update(rfp_opportunities).set({ lifecycle_state: "submission_ready", submission_state: "authorized" }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "submission.authorized",
    actor_id: row.authorized_by,
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: "submission_ready",
    reason: rationale ?? (conditions.join("; ") || null),
    related_object_type: "submission_authorization",
    related_object_id: row.submission_authorization_id,
    metadata: { package_checksum: checksum, export_files: files, submission_method: row.submission_method, unmet_items: unmet.map((i) => i.key), conditions, rationale },
  });
  return { ok: true, value: row };
}

export interface ReceiptInput {
  rfp_id: string;
  submitted_by: string;
  submission_method: (typeof E.SUBMISSION_METHOD)[number];
  confirmation_type: (typeof E.CONFIRMATION_TYPE)[number];
  confirmation_identifier?: string;
  evidence_references: string[];
  submitted_at?: string;
}

/** Evidence of a submission a person made elsewhere. Nothing is sent from here. */
export function recordReceipt(db: Db, input: ReceiptInput): Result<typeof submission_receipts.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.submitted_by.trim()) return { ok: false, error: "Name the person who submitted it." };
  if (!latestAuthorization(db, input.rfp_id)) return { ok: false, error: "Authorize the submission first. A receipt without an authorization has nothing to point at." };

  const identifier = input.confirmation_identifier?.trim() || null;
  // What went out: each question's latest approved answer, the set the Word export ships. The
  // next bid to this client starts from these, not from whatever was approved after.
  const shipped = [...latestResponses(db, input.rfp_id, { approvedOnly: true }).values()].map((r) => r.response_item_id);
  const row = db
    .insert(submission_receipts)
    .values({
      rfp_id: input.rfp_id,
      submitted_at: input.submitted_at ?? new Date().toISOString(),
      submission_method: input.submission_method,
      submitted_by: input.submitted_by.trim(),
      confirmation_type: input.confirmation_type,
      confirmation_identifier: identifier,
      evidence_references: input.evidence_references.map((e) => e.trim()).filter(Boolean),
      shipped_response_item_ids: shipped,
      delivery_status: identifier ? "submitted" : "unknown",
    })
    .returning()
    .get();

  // submission_ready -> submitted -> awaiting_outcome, in one write. The event keeps both ends.
  db.update(rfp_opportunities)
    // The stored next step and blocker were about getting it out; once it is out they only mislead.
    .set({ lifecycle_state: "awaiting_outcome", submission_state: identifier ? "confirmed" : "submitted_unconfirmed", next_action: null, blocker: null, updated_at: new Date().toISOString() })
    .where(eq(rfp_opportunities.rfp_id, input.rfp_id))
    .run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "submission.receipt_recorded",
    actor_id: row.submitted_by,
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: "awaiting_outcome",
    related_object_type: "submission_receipt",
    related_object_id: row.submission_receipt_id,
    metadata: { through_state: "submitted", confirmation_type: row.confirmation_type, confirmation_identifier: identifier, evidence_references: row.evidence_references, shipped_answers: shipped.length },
  });
  // D-226: the approvals that went out reach the library.
  carryQuietly(db, { rfp_id: input.rfp_id }, (err) => log.error("library", "carrying a package's approvals failed", { err }));
  return { ok: true, value: row };
}

export interface OutcomeInput {
  rfp_id: string;
  /** The CRM's Disposition (Won / Lost) value. */
  deal_status: string | null;
  /** Older records only. Since D-041 the final outcome is the app's side of the check. */
  rfp_disposition?: string | null;
  final_outcome?: (typeof E.FINAL_OUTCOME)[number];
  outcome_reason?: string;
  confirmed_by: string;
  client_feedback?: string;
}

const CLOSED_STATE: Partial<Record<(typeof E.FINAL_OUTCOME)[number], (typeof E.RFP_LIFECYCLE_STATE)[number]>> = {
  won: "won_closed",
  lost: "lost_closed",
  withdrawn: "withdrawn_closed",
  cancelled: "cancelled_closed",
};

/** The CRM's disposition and an older free-text disposition read as the same five words once you strip the wording around them. */
function normalizeOutcome(value: string | null): (typeof E.FINAL_OUTCOME)[number] | null {
  if (!value) return null;
  const v = value.toLowerCase();
  // "not awarded" holds "awarded", so the losing words are read first.
  if (/\blost\b|\bloss\b|not (been )?award|unsuccessful/.test(v)) return "lost";
  if (/\bwon\b|\bwin\b|awarded/.test(v)) return "won";
  // The CRM's "Pass" is TSI stepping back from the bid.
  if (/withdraw|\bpass(ed)?\b/.test(v)) return "withdrawn";
  if (/cancel/.test(v)) return "cancelled";
  if (/no decision|no award|pending|awaiting/.test(v)) return "no_decision";
  return null;
}

/**
 * BR-010 and AGENTS.md rule 12: when the CRM's disposition and the final outcome disagree,
 * the record says `mismatch` and stops. Resolving it is a form a person submits. D-041:
 * the final outcome is the app's side (an older free-text disposition still counts when
 * given); with the CRM's side blank the record waits on the CRM and the RFP stays open.
 */
export function recordOutcome(db: Db, input: OutcomeInput): Result<typeof outcome_records.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.confirmed_by.trim()) return { ok: false, error: "Name the person confirming this outcome." };

  const deal = normalizeOutcome(input.deal_status);
  const ours = input.rfp_disposition
    ? normalizeOutcome(input.rfp_disposition)
    : input.final_outcome && input.final_outcome !== "unknown"
      ? input.final_outcome
      : null;
  const reconciliation_status: (typeof E.RECONCILIATION_STATUS)[number] =
    deal && ours ? (deal === ours ? "aligned" : "mismatch") : "pending_confirmation";
  const final_outcome = input.final_outcome ?? (reconciliation_status === "aligned" ? deal! : "unknown");

  const row = db
    .insert(outcome_records)
    .values({
      rfp_id: input.rfp_id,
      deal_status: input.deal_status,
      rfp_disposition: input.rfp_disposition ?? null,
      reconciliation_status,
      final_outcome,
      outcome_reason: input.outcome_reason ?? null,
      confirmed_by: input.confirmed_by.trim(),
      confirmed_at: new Date().toISOString(),
      client_feedback: input.client_feedback ?? null,
    })
    .returning()
    .get();

  const closed = reconciliation_status === "aligned" ? CLOSED_STATE[final_outcome] : undefined;
  if (closed) db.update(rfp_opportunities).set({ lifecycle_state: closed, next_action: null, blocker: null, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "outcome.recorded",
    actor_id: input.confirmed_by.trim(),
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: closed ?? rfp.lifecycle_state,
    reason: input.outcome_reason ?? null,
    related_object_type: "outcome_record",
    related_object_id: row.outcome_record_id,
    metadata: { deal_status: input.deal_status, rfp_disposition: input.rfp_disposition ?? null, reconciliation_status, final_outcome },
  });
  return { ok: true, value: row };
}

export interface ResolveMismatchInput {
  rfp_id: string;
  final_outcome: (typeof E.FINAL_OUTCOME)[number];
  reason: string;
  resolved_by: string;
}

/**
 * AGENTS.md rule 12, "outcome mismatch resolution". A person picks the final outcome over
 * two disagreeing sources and says why. The reconciliation status stays `mismatch`, since
 * the sources still disagree; the resolution is the person's call on top, kept on the
 * event, and a won/lost/withdrawn/cancelled call closes the RFP.
 */
export function resolveOutcomeMismatch(db: Db, input: ResolveMismatchInput): Result<typeof outcome_records.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  const current = latestOutcome(db, input.rfp_id);
  if (!current || current.reconciliation_status !== "mismatch") return { ok: false, error: "There is no outcome mismatch to resolve on this RFP." };
  if (!input.resolved_by.trim()) return { ok: false, error: "Name the person resolving the mismatch." };
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: "Say why this is the final outcome. Both sources stay on the record." };
  if (input.final_outcome === "unknown") return { ok: false, error: "Choose an outcome. Unknown does not resolve anything." };

  const row = db
    .update(outcome_records)
    .set({ final_outcome: input.final_outcome, outcome_reason: reason, confirmed_by: input.resolved_by.trim(), confirmed_at: new Date().toISOString() })
    .where(eq(outcome_records.outcome_record_id, current.outcome_record_id))
    .returning()
    .get();
  const closed = CLOSED_STATE[input.final_outcome];
  if (closed) db.update(rfp_opportunities).set({ lifecycle_state: closed, next_action: null, blocker: null, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "outcome.recorded",
    actor_id: row.confirmed_by ?? input.resolved_by.trim(),
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state: closed ?? rfp.lifecycle_state,
    reason,
    related_object_type: "outcome_record",
    related_object_id: row.outcome_record_id,
    metadata: { resolution: "mismatch_resolved", deal_status: row.deal_status, rfp_disposition: row.rfp_disposition, previous_final_outcome: current.final_outcome, final_outcome: row.final_outcome },
  });
  return { ok: true, value: row };
}

/** The resolution event on the latest outcome record, when a person resolved its mismatch. */
export function mismatchResolution(db: Db, outcome_record_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "outcome.recorded"), eq(workflow_events.related_object_id, outcome_record_id)))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .find((e) => (e.metadata as Record<string, unknown>).resolution === "mismatch_resolved");
}
