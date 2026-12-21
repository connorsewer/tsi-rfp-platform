import crypto from "node:crypto";
import { insertReceipt, latestLiveReceipt, type Receipt } from "@/lib/export/receipts";
import { isDone, outcomeState } from "@/lib/rfp/lifecycle";
import fs from "node:fs";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import * as E from "@/lib/domain/enums";
import {
  bid_decisions, outcome_records, rfp_opportunities, submission_authorizations, workflow_events,
} from "@/lib/domain/schema";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { carryQuietly } from "@/lib/library/carry";
import { onlyWhen } from "@/lib/extract/listed-forms";
import { asksChecklistRow } from "./proposal/asks";
import { reminderRows } from "./reminders";
import { count } from "@/lib/format/count";
import { answersOut } from "./answers-out";
import { isApprovedStatus } from "@/lib/review/approved";
import { label } from "@/lib/rfp/labels";
import { rfpIs } from "@/lib/rfp/state-words";
import { actorName } from "@/lib/shell/people";
import { deadlineConfirmation } from "@/lib/rfp/deadline-confirmed";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { monthDay } from "@/lib/format/date";
import { lastEvent, recordEvent } from "./paths";
import { placeholderField } from "./proposal/build";
import { appendixLines, separateFiles } from "@/lib/exhibits/separate-files";
import { versionBytes } from "@/lib/exhibits/store";
import { formPointers } from "./places";
import { certificationClaimsOut } from "./claims-out";
import { log } from "@/lib/log/logger";
import { SUBMIT_CHECK, sendChecksAtApproval } from "./send-rules";
import { openWork, sendStopChecks } from "@/lib/rfp/open-work";
import { placeShown } from "@/lib/rfp/open-work-places";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { reasonOrNone } from "@/lib/domain/reasons";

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
 * The Send rows still open before the send (D-481 step 5): the rows whose open-work item stops the send, in the
 * checklist's order. The count, the rail, each row's mark, the Authorize form and the authorization's record read
 * it, so a row nobody has checked yet is drawn and counted as open, with "Not checked" beside it. The Draft and
 * Review checks are rows only while they stop the send. It is a record, never a refusal (D-545).
 */
export function sendRowsOpen(db: Db, rfp_id: string, checklist: readonly ChecklistItem[] = submissionChecklist(db, rfp_id), now: Date = new Date()): ChecklistItem[] {
  const stops = sendStopChecks(openWork(db, rfp_id, now).items);
  const team = teamFeaturesOn();
  return checklist.filter((i) => stops.has(i.key) && placeShown(i.key, team));
}

export function submissionChecklist(db: Db, rfp_id: string, now: Date = new Date()): ChecklistItem[] {
  // D-481: the blocking rows read open work, so Send, Final QA and the pages count the same things.
  const work = openWork(db, rfp_id, now);
  const open = new Set(work.items.map((i) => i.check));
  const { questions: q, checked, confirm, gates, forms, mandatory, draftChecks, reviewChecks, submit: submitChecks, qa } = work.facts;
  const checksDetail = (status: typeof submitChecks) =>
    status.met
      ? status.checks.map((c) => (c.not_applicable ? `${c.label}: not applicable` : `${c.label}${c.by ? ` (${actorName(c.by)})` : ""}`)).join("; ") + "."
      : `Still to confirm: ${status.open.map((c) => c.label.split(":")[0].toLowerCase()).join(", ")}.`;
  // D-528 (B16): with final QA starting by itself, the Draft and Review checks stop the send, so each is a row here while open.
  const atApproval = sendChecksAtApproval();
  const instructionsRead = submitChecks.checks.find((c) => c.key === SUBMIT_CHECK && c.done);
  const stopsSend = (check: string) => sendStopChecks(work.items).has(check);
  const { questions, done, toApprove } = q;
  const notDone = questions - done;
  const { artifacts, dueNow, dueLater, missing: missingArtifacts, outdated: outdatedArtifacts, staleTeam, noneConfirmed, pricing, signed } = forms;
  const laterNote = dueLater.length
    ? `Not needed with the bid: ${dueLater.map((a) => (a.timing === "on_award" ? `${a.name} (on award)` : `${a.name} (${onlyWhen(a.condition)})`)).join(", ")}.`
    : "";
  const matrix = mandatory.matrix;
  const exported = packageFiles(db, rfp_id).length > 0;
  const files = packageContents(db, rfp_id).map((c) => c.name);
  const auth = latestAuthorization(db, rfp_id);
  // D-419: an authorization covers one package. When its files change after, a named person authorizes it again.
  const changed = auth !== undefined && auth.package_checksum !== packageChecksum(db, rfp_id).checksum;
  const receipt = latestReceipt(db, rfp_id);
  const { leftovers, blanks: guessBlanks } = confirm;
  const { unchecked } = checked;
  const openGates = gates.refs;
  // D-259: the due date, with the person who stands behind it. Not blocking: by authorization the work was already planned on it.
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const due = rfp?.submission_deadline ?? null;
  const dueBy = rfp ? deadlineConfirmation(db, rfp) : null;
  const dueWords = due ? formatDeadlineTime(due, rfp?.submission_timezone ?? null) : null;
  // D-263 part 2: the branded file a person last downloaded, once there is one. Never blocking: the team finishes the letter in Word.
  const proposal = lastEvent(db, rfp_id, "proposal.downloaded");
  const proposalLeft = proposal ? brandedLeft(proposal.metadata.unfilled) : [];

  const team = teamFeaturesOn();
  return [
    {
      // The key stays as it was: authorizations store the keys of the items they went past.
      key: "questions_approved",
      label: "Every question is done",
      ok: !open.has("questions_approved"),
      blocking: true,
      // D-480: done is a written answer a person approved, or a file or buyer form in its place.
      detail:
        questions === 0
          ? "No questions have been extracted yet, so there is nothing to finish."
          : notDone === 0
            ? `All ${count(questions, "question")} ${questions === 1 ? "is" : "are"} done.`
            : `${count(notDone, "question")} ${notDone === 1 ? "is" : "are"} not done yet.${toApprove > 0 ? ` ${count(toApprove, "written answer")} ${toApprove === 1 ? "is" : "are"} not approved yet.` : ""}`,
    },
    {
      key: "answers_checked",
      label: "Every approved answer was checked as written",
      ok: !open.has("answers_checked"),
      vacuous: checked.approved === 0,
      blocking: true,
      detail:
        checked.approved === 0
          ? "No answer is approved yet."
          : unchecked.length === 0 && checked.changed.length === 0
            ? "The checks read the approved version of every answer."
            : !atApproval
              ? `Approved without the checks reading that version: ${refList(unchecked)}. Open each one and run the checks.`
              : [
                  unchecked.length ? `The checks did not read the approved words of ${refList(unchecked)}. Read ${unchecked.length === 1 ? "it" : "them"} again.` : "",
                  // D-529 (B12): a Library source changed after the approval, so the checks made at approval no longer hold.
                  checked.changed.length
                    ? `The Library text that ${refList(checked.changed)} ${checked.changed.length === 1 ? "uses" : "use"} was changed or taken out after ${checked.changed.length === 1 ? "it was" : "they were"} approved. Read ${checked.changed.length === 1 ? refList(checked.changed) : "them"} again.`
                    : "",
                ]
                  .filter(Boolean)
                  .join(" "),
    },
    {
      key: "no_blanks",
      label: "No answer has a blank left to fill",
      ok: leftovers.length === 0,
      vacuous: confirm.answers === 0,
      blocking: false,
      detail: leftovers.length === 0 ? "No blank or unfilled client name in any answer." : `Fill before it goes out: ${refList(leftovers)}.`,
    },
    {
      key: "no_guess_blanks",
      label: "No answer has a blank to confirm",
      ok: !open.has("no_guess_blanks"),
      vacuous: confirm.answers === 0,
      blocking: true,
      detail: guessBlanks.length === 0 ? "Every blank to confirm is filled or removed." : `Blanks still to fill or remove: ${refList(guessBlanks)}.`,
    },
    {
      key: "final_qa",
      label: "Final QA is signed off",
      ok: !open.has("final_qa"),
      blocking: true,
      detail:
        qa.state === "signed_off"
          ? `Signed off by ${qa.signed_off_by} on ${qa.signed_off_at}.`
          : qa.state === "in_qa"
            ? `Final QA started${qa.started_by ? ` by ${qa.started_by}` : ""}. It needs a sign-off.`
            : qa.state === "ready"
              ? "Every question is done. Final QA is not started."
              : `Final QA is not started. ${qa.reason}`,
    },
    ...(stopsSend("draft_checks")
      ? [{ key: "draft_checks", label: "The Draft checks are confirmed", ok: false, blocking: true, detail: checksDetail(draftChecks) }]
      : []),
    ...(stopsSend("review_checks")
      ? [{ key: "review_checks", label: "The Review checks are confirmed", ok: false, blocking: true, detail: checksDetail(reviewChecks) }]
      : []),
    ...(open.has("addenda_read")
      ? [{ key: "addenda_read", label: "Buyer updates (addenda) read", ok: false, blocking: true, detail: "Nobody has said the buyer updates (addenda) were read. Confirm it on Final QA." }]
      : []),
    // D-151: the portal's submission instructions read and the whole package on hand, each confirmed by a person.
    // D-529 (B11): with the send reading the checks made at approval, the one Submit check is "Submission instructions read".
    atApproval
      ? { key: "submit_checks", label: "Submission instructions read", ok: !open.has("submit_checks"), blocking: true, detail: instructionsRead ? `Read by ${actorName(instructionsRead.by)}${instructionsRead.at ? `, ${monthDay(instructionsRead.at)}` : ""}.` : "Not read yet." }
      : {
          key: "submit_checks",
          label: "The Submit checks are confirmed",
          ok: !open.has("submit_checks"),
          blocking: true,
          detail: checksDetail(submitChecks),
        },
    {
      key: "required_artifacts",
      label: "Forms and exhibits are provided",
      ok: !open.has("required_artifacts"),
      blocking: true,
      unchecked: artifacts.length === 0 && !noneConfirmed,
      confirmed: noneConfirmed ? { by: noneConfirmed.actor_id, at: noneConfirmed.event_at, note: noneConfirmed.reason } : undefined,
      detail:
        artifacts.length === 0
          ? noneConfirmed
            ? `${actorName(noneConfirmed.actor_id)} checked the solicitation: none are required.${noneConfirmed.reason ? ` ${noneConfirmed.reason}` : ""}`
            : "When Signet read the RFP, it found no forms or exhibits. It may have missed them. Check the solicitation and confirm none are required."
          : [
              missingArtifacts.length ? `Still missing: ${missingArtifacts.map((a) => a.name).join(", ")}.` : "",
              outdatedArtifacts.length
                ? `Attached file out of date: ${outdatedArtifacts.map((a) => `${a.attached!.title} (${a.attached!.state === "expired" ? `expired ${a.attached!.valid_through}` : "replaced by a newer version"})`).join(", ")}.`
                : "",
              staleTeam.length
                ? `Choose the team again: ${staleTeam.map(({ f, kind }) => (f.state === "left" ? `${f.person} has left` : `${f.person}'s ${kind} was replaced`)).join(", ")}.`
                : "",
              missingArtifacts.length || outdatedArtifacts.length || staleTeam.length ? "" : dueNow.length ? `All ${dueNow.length} due with the bid are provided.` : "None are due with the bid.",
              laterNote,
              // D-419: marked provided, going as a separate file, with no file the .zip can carry.
              ...(() => {
                const loose = appendixLines(db, rfp_id).filter((l) => l.required_artifact_id && l.place === "upload" && !l.file && artifacts.some((a) => a.required_artifact_id === l.required_artifact_id && a.provided));
                return loose.length ? [`Not in the .zip yet: ${loose.map((l) => l.title).join(", ")}. Choose ${loose.length === 1 ? "its file" : "each one's file"} on Plan.`] : [];
              })(),
            ]
              .filter(Boolean)
              .join(" "),
    },
    // D-611: every answer going out, read now for a certification the company does not hold. Signet's read, so advisory (D-269), never blocking (D-545).
    ...(() => {
      if (!confirm.answers) return [];
      const { company, claims } = certificationClaimsOut(db, rfp_id);
      const n = claims.length;
      return [
        {
          key: "certification_claims",
          label: `No answer going out says ${company} holds a certification it does not hold`,
          ok: n === 0,
          blocking: false,
          advisory: true,
          detail:
            n === 0
              ? `No answer going out claims a certification ${company} does not hold.`
              : `${n === 1 ? "1 answer says" : `${n} answers say`} ${company} holds a certification it does not hold: ${refList(claims.map((c) => `${c.ref} (${c.claims.join(", ")})`))}. Edit the claim out, or say "aligned to" the standard. If ${company} does hold it, record it in Facts.`,
        },
      ];
    })(),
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
    {
      key: "compliance_matrix",
      label: "Every mandatory requirement is met",
      ok: !open.has("compliance_matrix"),
      blocking: true,
      detail:
        matrix.blocking.length === 0
          ? `All ${matrix.rows.filter((r) => r.type !== "Document").length} mandatory requirements show where the response meets them.`
          : `${matrix.blocking.length} mandatory ${matrix.blocking.length === 1 ? "requirement" : "requirements"} still open: ${refList(matrix.blocking.map((r) => r.ref))}.`,
    },
    {
      // A pursue settles the gates as Triage work; any left undecided are conditions to confirm here.
      key: "open_gates",
      label: "Every gate is decided",
      ok: !open.has("open_gates"),
      blocking: true,
      detail:
        openGates.length === 0
          ? "No requirement that can make TSI not eligible is left undecided."
          : `${openGates.length === 1 ? "1 requirement" : `${openGates.length} requirements`} that can make TSI not eligible ${openGates.length === 1 ? "is" : "are"} still undecided: ${refList(openGates)}. Confirm TSI meets each one, or say why not.`,
    },
    // D-529 (B13): with the send reading the checks made at approval, neither form row shows. Neither ever read a filled copy: the forms the buyer requires are required-artifact rows.
    ...(!atApproval
      ? [
          {
            key: "pricing_form",
            label: "The pricing form is in the package",
            ok: !open.has("pricing_form"),
            blocking: true,
            detail: pricing.length > 0 ? pricing.map((p) => p.original_filename ?? p.normalized_display_name).join(", ") : "No package item is marked as a pricing form.",
          },
        ]
      : []),
    ...(!atApproval
      ? [
          {
            key: "signed_forms",
            label: "The signed forms are in the package",
            ok: !open.has("signed_forms"),
            blocking: true,
            detail: signed.length > 0 ? signed.map((s) => s.original_filename ?? s.normalized_display_name).join(", ") : "No package item is marked as a submission form.",
          },
        ]
      : []),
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
    // D-298: a matrix the response carries prints every row's place or approved notes, and a Comply on each.
    ...(() => {
      const m = mandatory.printed;
      if (!m) return [];
      const parts = [
        m.notes_open ? `${m.notes_open === 1 ? "1 row needs" : `${m.notes_open} rows need`} approved notes` : null,
        m.no_comply ? `${m.no_comply === 1 ? "1 row has" : `${m.no_comply} rows have`} no Comply` : null,
        m.stale_yes ? `${m.stale_yes === 1 ? "1 row says" : `${m.stale_yes} rows say`} Yes although ${m.stale_yes === 1 ? "its gate is not" : "their gates are not"} met` : null,
      ].filter(Boolean);
      return [
        {
          key: "printed_matrix",
          label: "Every row of the compliance matrix says where it is answered and what Comply says",
          ok: !open.has("printed_matrix"),
          blocking: true,
          detail: parts.length ? `${parts.join("; ")}. The latest notes print, approved or not.` : `All ${m.rows} included rows are answered, with Comply set.`,
          lines: [{ text: "Open the compliance matrix", href: `/rfps/${rfp_id}/drafting/matrix` }],
        },
      ];
    })(),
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
  ].filter((i) => placeShown(i.key, team));
}

/** The page's own words for each [bracket] a downloaded file still shows. The template's own leftovers (an appendix's content, UAS's third proof point) are Word's to fill, not the page's. */
function brandedLeft(unfilled: unknown): string[] {
  const left = Array.isArray(unfilled) ? unfilled.filter((u): u is string => typeof u === "string") : [];
  return [...new Set(left.map(placeholderField).filter((f) => f.field !== null).map((f) => f.label))];
}

export { noArtifactsConfirmation } from "@/lib/rfp/open-work-kinds";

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
  return latestLiveReceipt(db, rfp_id);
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

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export interface AuthorizeInput {
  rfp_id: string;
  authorized_by: string;
  submission_method: (typeof E.SUBMISSION_METHOD)[number];
  /** Optional (D-545): a person may write who agreed to send with items open, and how. */
  conditions: string[];
  package_version: string;
  /** Why go, in the person's words, if they give one. Kept on the event: the authorization row has no column for it. */
  rationale?: string;
}

/**
 * Always a person (BR-017, BR-019, rule 12), and never a gate (D-545, Connor's rule that nothing stops a bid). From any
 * open state: unmet checklist items, open checks and [To confirm] blanks go on the event, with the state it came from.
 * Only a sent or closed RFP is refused; Reopen is the way back for one.
 */
export function authorizeSubmission(db: Db, input: AuthorizeInput): Result<typeof submission_authorizations.$inferSelect> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.authorized_by.trim()) return { ok: false, error: "Name the person authorizing this submission." };
  if (isDone(rfp.lifecycle_state)) return { ok: false, error: `This RFP is ${rfpIs(rfp.lifecycle_state)}, so there is nothing to authorize.` };

  const checklist = submissionChecklist(db, input.rfp_id);
  const conditions = input.conditions.map((c) => c.trim()).filter(Boolean);
  const rationale = input.rationale?.trim() || null;
  const unmet = sendRowsOpen(db, input.rfp_id, checklist);
  const blanks = unmet.some((i) => i.key === "no_guess_blanks") ? (openWork(db, input.rfp_id, new Date()).items.find((i) => i.check === "no_guess_blanks")?.refs ?? []) : [];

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
    metadata: { package_checksum: checksum, export_files: files, submission_method: row.submission_method, unmet_items: unmet.map((i) => i.key), blanks, conditions, rationale, no_decision: noDecision(db, input.rfp_id) },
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

/** D-545: no pursue decision is on record, so reports can tell a bid sent before (or without) one from the rest. */
const noDecision = (db: Db, rfp_id: string) => !db.select({ id: bid_decisions.bid_decision_id }).from(bid_decisions).where(eq(bid_decisions.rfp_id, rfp_id)).get();

/** The reason a receipt with no authorization in Signet carries (D-545: the go may come outside Signet). */
export const AUTHORIZED_OUTSIDE = "Authorized outside Signet.";

/**
 * Evidence of a submission a person made elsewhere. Nothing is sent from here. D-545: no authorization in Signet is
 * needed first; the event says so. Works from any state, so a bid sent early is recorded as sent.
 */
export function recordReceipt(db: Db, input: ReceiptInput): Result<Receipt> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (!input.submitted_by.trim()) return { ok: false, error: "Name the person who submitted it." };
  const authorized = !!latestAuthorization(db, input.rfp_id);

  const identifier = input.confirmation_identifier?.trim() || null;
  // What went out: each question's latest answer with words, approved or not, the set every buyer file carries (D-565).
  // The next bid to this client starts from these, not from whatever was written after. Unapproved ones are named on the event.
  const out = answersOut(db, input.rfp_id);
  const shipped = [...out.values()].map((r) => r.response_item_id);
  const unapproved = [...out.values()].filter((r) => !isApprovedStatus(r.status)).map((r) => r.response_item_id);
  const row = insertReceipt(db, {
    rfp_id: input.rfp_id,
    submitted_at: input.submitted_at ?? new Date().toISOString(),
    submission_method: input.submission_method,
    submitted_by: input.submitted_by.trim(),
    confirmation_type: input.confirmation_type,
    confirmation_identifier: identifier,
    evidence_references: input.evidence_references.map((e) => e.trim()).filter(Boolean),
    shipped_response_item_ids: shipped,
    delivery_status: identifier ? "submitted" : "unknown",
  });

  // Any open state -> submitted -> awaiting_outcome, in one write. The event keeps both ends. One already sent or closed
  // keeps its state: the receipt adds evidence, it never moves an outcome back.
  const new_state = isDone(rfp.lifecycle_state) ? rfp.lifecycle_state : "awaiting_outcome";
  db.update(rfp_opportunities)
    // The stored next step and blocker were about getting it out; once it is out they only mislead.
    .set({ lifecycle_state: new_state, submission_state: identifier ? "confirmed" : "submitted_unconfirmed", blocker: null, updated_at: new Date().toISOString() })
    .where(eq(rfp_opportunities.rfp_id, input.rfp_id))
    .run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "submission.receipt_recorded",
    actor_id: row.submitted_by,
    actor_type: "user",
    correlation_id: `submission-${input.rfp_id}`,
    previous_state: rfp.lifecycle_state,
    new_state,
    reason: authorized ? null : AUTHORIZED_OUTSIDE,
    related_object_type: "submission_receipt",
    related_object_id: row.submission_receipt_id,
    metadata: { through_state: "submitted", authorized_in_signet: authorized, before: { submission_state: rfp.submission_state, blocker: rfp.blocker }, after: { submission_state: identifier ? "confirmed" : "submitted_unconfirmed" }, confirmation_type: row.confirmation_type, confirmation_identifier: identifier, evidence_references: row.evidence_references, shipped_answers: shipped.length, unapproved, no_decision: noDecision(db, input.rfp_id) },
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

/** D-613. Closes the RFP the outcome names, if `outcomeState` allows it. Returns the new state, or undefined when it stays. */
function closeByOutcome(db: Db, rfp: { rfp_id: string; lifecycle_state: E.RfpLifecycleState }, outcome: string | null): E.RfpLifecycleState | undefined {
  const closed = outcomeState(rfp.lifecycle_state, outcome);
  if (!closed) return undefined;
  db.update(rfp_opportunities)
    .set({ lifecycle_state: closed, blocker: null, updated_at: new Date().toISOString() })
    .where(eq(rfp_opportunities.rfp_id, rfp.rfp_id))
    .run();
  return closed;
}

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

  const closed = reconciliation_status === "aligned" ? closeByOutcome(db, rfp, final_outcome) : undefined;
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
  // D-545 (NB-4): why is optional; the record says "No reason given." when none is written.
  const reason = reasonOrNone(input.reason);
  if (input.final_outcome === "unknown") return { ok: false, error: "Choose an outcome. Unknown does not resolve anything." };

  const row = db
    .update(outcome_records)
    .set({ final_outcome: input.final_outcome, outcome_reason: reason, confirmed_by: input.resolved_by.trim(), confirmed_at: new Date().toISOString() })
    .where(eq(outcome_records.outcome_record_id, current.outcome_record_id))
    .returning()
    .get();
  const closed = closeByOutcome(db, rfp, input.final_outcome);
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

/** "2. Key dates (4), 4.1, 4.2, ..." A section that holds several open rows is named once, with its count. */
export function refList(refs: string[], shown = 5): string {
  const counts = new Map<string, number>();
  for (const r of refs) counts.set(r, (counts.get(r) ?? 0) + 1);
  const names = [...counts].map(([r, n]) => (n > 1 ? `${r} (${n})` : r));
  // "1.01, 1.02 and 3 more", never a trailing "..." that doubles up with the sentence's full stop.
  const more = names.length - shown;
  return more > 0 ? `${names.slice(0, shown).join(", ")} and ${more} more` : names.join(", ");
}
