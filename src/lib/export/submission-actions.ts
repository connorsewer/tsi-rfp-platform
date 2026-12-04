import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview, type PersonOption } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { CONFIRMATION_TYPE, FINAL_OUTCOME, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { rowNamer } from "@/lib/extract/row-name";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { CRM_DISPOSITIONS } from "@/lib/outcomes/crm-dispositions";
import { readLossOnRecord } from "@/lib/outcomes/loss-judge";
import { pendingNotes } from "@/lib/outcomes/notes-reader";
import { crmLine } from "@/lib/rfp/crm-tracked";
import { label } from "@/lib/rfp/labels";
import { actorName } from "@/lib/shell/people";
import { count } from "@/lib/format/count";
import { monthDay } from "@/lib/format/date";
import { clipAtWord } from "@/lib/text/clip";
import { complianceMatrix, confirmInstruction } from "./compliance-matrix";
import { placementState, startPlacements } from "./compliance-suggest";
import { finalQaStatus, signOffFinalQa, signOffRefusal, startFinalQa, startRefusal } from "./final-qa";
import { doneCounts } from "@/lib/review/question-done";
import { howFrom } from "./placement-words";
import { responseRead, startResponseRead } from "./response-read";
import { putBackReceipt, takeBackPreview, takeBackReceipt } from "./receipt-undo";
import { latestLiveReceipt, receiptById, withdrawnReceipts } from "./receipts";
import {
  authorizeSubmission,
  confirmNoArtifacts,
  latestOutcome,
  mismatchResolution,
  noArtifactsConfirmation,
  recordOutcome,
  recordReceipt,
  resolveOutcomeMismatch,
  type Result,
} from "./submission";

/**
 * Submission, on the line (D-181: "authorizing or recording a submission"). Line acts are defined
 * like any other, so the button runs through the same gate and closed check, but Ask gets no tool
 * for them: it prepares everything up to the act and takes the person to the page.
 *
 * Slice C adds the rest of Submit. Final QA's sign-off, an instruction's place, "no
 * forms required" and the outcome are a person's word (rule 12), so they are confirm acts: Ask
 * offers each on its always-human card, drawn from the RFP alone, and only the
 * person's press fills in their choice and their words. Starting final QA, reading the response
 * again and suggesting places set off background runs, so they go on a card the person presses.
 * Final QA's own two reads stay the app's; reading again or suggesting places on a press is
 * charged to the presser (D-182).
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const rfp_id = z.string().min(1).describe("The RFP's id.");
// "Mine" counts and the Today queue read the submission, so Today refreshes with the RFP.
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

/** D-572: the receipt named, else the RFP's newest live one. */
const receiptOf = (db: Db, i: { rfp_id: string; receipt_id?: string | null }) => i.receipt_id ?? latestLiveReceipt(db, i.rfp_id)?.submission_receipt_id;

/** D-613: an outcome on an RFP TSI passed on is recorded, and the RFP stays passed on. */
const passedOn = (db: Db, rfp_id: string) => db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.s === "no_pursue_closed";
const PASSED_STAYS = " TSI did not pursue this RFP, so it stays closed as not pursued.";
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;
const nope = (message: string) => refuse("invalid_input", message);
const said = <T>(r: Result<T>, message: (value: T) => string): Said => (r.ok ? { ok: true, message: message(r.value) } : { ok: false, message: r.error });

/** The RFP's state and last change, so a card read before the RFP moved reads moved_on. */
function rfpVersion(db: Db, id: string): Record<string, string> {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state, at: rfp_opportunities.updated_at }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get();
  return { [`rfp:${id}`]: digest(rfp?.s ?? null, rfp?.at ?? null) };
}

/** Final QA's start (D-119, D-121): the state move and the two background reads it sets off. */
function startPreview(db: Db, id: string): ActionPreview | ActionRefusal {
  const qa = finalQaStatus(db, id);
  if (qa.state === "in_qa") return nope("Final QA has already started.");
  if (qa.state === "signed_off") return nope("Final QA is already signed off.");
  const refused = startRefusal(db, id);
  if (refused) return nope(refused);
  // D-545: questions not done never stop the start; the card says how many, and the start records them.
  const { questions, done } = doneCounts(db, id);
  return {
    says: `Start final QA on ${count(questions, "question")}${done < questions ? `, ${done} done` : ""}: the RFP moves to Final QA, the whole response is read for conflicts, and each open instruction gets a suggested place`,
    shows: { moves_to: label("final_qa"), questions, not_done: questions - done, reads: ["The whole response, for conflicts", "Where each open instruction is met"] },
    versions: rfpVersion(db, id),
  };
}

function readPreview(db: Db, id: string): ActionPreview | ActionRefusal {
  const r = responseRead(db, id);
  if (r.reading) return refusal("step_running", { step: "The read of the whole response" });
  if (r.answers === 0) return nope("No question has an answer yet, so there is nothing to read.");
  return {
    says: `Read the whole response again: ${count(r.answers, "answer")}, for conflicts`,
    shows: { answers: r.answers, last_read_at: r.read?.at ?? null, last_read_stale: r.read?.stale ?? null },
    versions: { [`final_qa_read:${id}`]: digest(r.read?.at ?? null) },
  };
}

function placementsPreview(db: Db, id: string): ActionPreview | ActionRefusal {
  const p = placementState(db, id);
  if (p.running) return refusal("step_running", { step: "The search for where instructions are met" });
  if (!p.open) return nope("Every instruction on the list of mandatory requirements is confirmed, so there is nothing to place.");
  return {
    says: `Suggest where the response meets ${count(p.open, "open instruction")}`,
    shows: { open: p.open, last_at: p.last_at },
    versions: { [`placements:${id}`]: digest(p.last_at) },
  };
}

/** The RFP as its pages title it. */
const rfpName = (db: Db, id: string) => db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()?.name;

/** Final QA's sign-off, offered only when the sign-off would take it (`signOffRefusal`), as Final QA offers its form. */
function signOffPreview(db: Db, id: string): Preview {
  const name = rfpName(db, id);
  if (!name) return refusal("act_rfp_missing");
  const refused = signOffRefusal(db, id);
  if (refused) return nope(refused);
  const qa = finalQaStatus(db, id);
  const started = qa.state === "in_qa" ? { by: qa.started_by, at: qa.started_at } : { by: null, at: null };
  const { questions } = doneCounts(db, id);
  return {
    says: `Sign off final QA on ${name} under your name`,
    shows: { questions_approved: questions, started_by: started.by ? actorName(started.by) : null, started_at: started.at },
    versions: { ...rfpVersion(db, id), [`final_qa:${id}`]: digest(started.by, started.at, questions) },
  };
}

/** S-01's "Confirm none are required", offered only while extraction found no forms or exhibits and nobody has said so yet. */
function noArtifactsPreview(db: Db, id: string): Preview {
  const name = rfpName(db, id);
  if (!name) return refusal("act_rfp_missing");
  const listed = artifactLibraryStates(db, id);
  if (listed.length) return nope("This RFP has required artifacts now. Provide those instead.");
  const said = noArtifactsConfirmation(db, id);
  if (said) return nope(`${actorName(said.actor_id)} already checked the solicitation on ${monthDay(said.event_at)}: none are required.`);
  return {
    says: `Confirm ${name} asks for no separate forms or exhibits, under your name`,
    // No form listed and nobody's word yet: a form extracted since, or someone saying so first, refuses the press.
    versions: { [`required_artifacts:${id}`]: digest(listed.map((a) => a.required_artifact_id), said ?? null) },
  };
}

const NO_INSTRUCTION = "That instruction is not on this RFP's list of mandatory requirements. Read Submit › Checklist again for its id, under mandatory_requirements.";

/**
 * D-030: an open instruction on the compliance matrix, named as the matrix names it, with the place D-121 suggested for it as the
 * app's suggestion, as the matrix shows it beside Use. An instruction a gate settles, or one already met, has nothing to confirm.
 */
function instructionPreview(db: Db, i: { rfp_id: string; requirement_id: string }): Preview {
  const named = rowNamer(db, i.rfp_id);
  const r = db.select({ rfp_id: requirements.rfp_id, kind: requirements.kind, source_label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, i.requirement_id)).get();
  if (!r || r.rfp_id !== i.rfp_id) return nope(NO_INSTRUCTION);
  if (r.kind === "question") return nope(`${named(i.requirement_id)} is a question: its approved answer meets it, so there is nothing to confirm.`);
  const row = complianceMatrix(db, i.rfp_id).rows.find((m) => m.id === i.requirement_id && m.type === "Instruction");
  if (!row) return nope(r.kind === "instruction" ? "That instruction is not mandatory, so the list of mandatory requirements does not have it and there is nothing to confirm." : NO_INSTRUCTION);
  if (row.state === "met") return nope(`${row.ref} is already met: ${row.where}, ${row.note.charAt(0).toLowerCase()}${row.note.slice(1)}.`);
  if (row.state === "issue") return nope(`${row.ref}'s gate decides it (${row.note}), on Triage › Requirements.`);
  const placed = placementState(db, i.rfp_id).suggested[row.id];
  return {
    says: `Confirm where the response meets ${row.ref}, ${quoted(clipAtWord(row.requirement, 80))}, under your name`,
    shows: { ref: row.ref, requirement: row.requirement, limit: row.limit, note: row.note, suggested: placed ? { where: placed.where, passage: placed.passage } : null },
    versions: { [`requirements:${row.id}`]: digest(row.requirement, row.state, row.note), [`placement:${row.id}`]: digest(placed?.where ?? null, placed?.passage ?? null) },
    ...(placed ? { offers: { how: { suggested: howFrom(placed) } } } : {}),
    from: "buyer_file",
  };
}

/** The outcomes a person picks from, in the outcome form's order and words: "Unknown" decides nothing, so it isn't offered. */
const OUTCOME_OPTIONS: readonly PersonOption[] = FINAL_OUTCOME.filter((o) => o !== "unknown").map((o) => ({ value: o, label: label(o) }));

/** The outcome as it stands on the record, and the CRM's side of it. */
const outcomeVersion = (o: ReturnType<typeof latestOutcome>) => digest(o?.outcome_record_id ?? null, o?.final_outcome ?? null, o?.rfp_disposition ?? null, o?.deal_status ?? null, o?.reconciliation_status ?? null, o?.confirmed_at ?? null);

/**
 * BR-010: the outcome, offered as Debrief offers its form: on any RFP (D-545: a bid sent outside Signet has no receipt
 * here), and again once one is on the record. Before one is, an award or regret notice read from pasted notes (D-118)
 * suggests the outcome, as the form fills it in.
 */
function outcomePreview(db: Db, id: string): Preview {
  const name = rfpName(db, id);
  if (!name) return refusal("act_rfp_missing");
  const o = latestOutcome(db, id);
  const crm = crmLine(db, id)?.disposition ?? null;
  const read = o ? null : pendingNotes(db, id);
  const suggested = read?.outcome && OUTCOME_OPTIONS.some((x) => x.value === read.proposal.final_outcome) ? read.proposal.final_outcome : null;
  return {
    says: o ? `Record the outcome of ${name} again, under your name` : `Record the outcome of ${name}, under your name`,
    shows: {
      on_record: o ? { outcome: o.final_outcome, crm: o.deal_status, agrees: o.reconciliation_status === "aligned" ? true : o.reconciliation_status === "mismatch" ? false : null } : null,
      crm_record: crm,
    },
    versions: { [`outcome_records:${id}`]: outcomeVersion(o), [`crm_rfp:${id}`]: digest(crm), [`outcome_notes:${id}`]: digest(suggested) },
    ...(suggested ? { offers: { final_outcome: { suggested } } } : {}),
  };
}

/** Rule 12 "outcome mismatch resolution", offered while the record and the CRM disagree and nobody has resolved it. */
function mismatchPreview(db: Db, id: string): Preview {
  const name = rfpName(db, id);
  if (!name) return refusal("act_rfp_missing");
  const o = latestOutcome(db, id);
  if (!o || o.reconciliation_status !== "mismatch") return nope("There is no outcome mismatch to resolve on this RFP.");
  const resolved = mismatchResolution(db, o.outcome_record_id);
  if (resolved) return nope(`Mismatch resolved by ${actorName(resolved.actor_id)}. Both sources stay on the record; record the outcome again on Debrief to change it.`);
  // The resolve form's own two sides: "The CRM says Won. This record says Lost."
  const ours = o.rfp_disposition ?? label(o.final_outcome ?? "unknown");
  const theirs = o.deal_status ?? "nothing";
  return {
    says: `Resolve the outcome mismatch on ${name}, where this record says ${ours} and the CRM says ${theirs}, under your name`,
    shows: { this_record: ours, crm: o.deal_status },
    versions: { [`outcome_records:${id}`]: outcomeVersion(o) },
  };
}

const outcome = z.enum(FINAL_OUTCOME, { error: "Choose the final outcome." });

export const SUBMISSION_ACTIONS = {
  /** submit.md "Authorize the submission". Records who said go, for this exact package. Nothing is sent. */
  submission_authorize: defineAction({
    name: "submission_authorize",
    title: "Authorize the submission",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      submission_method: z.enum(SUBMISSION_METHOD, { error: "Pick how this is being submitted." }),
      rationale: z.string().describe("Why it can go, in the person's words, or an empty string (D-545)."),
      conditions: z.array(z.string()),
      package_version: z.string(),
    }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = authorizeSubmission(db, { ...i, package_version: i.package_version || "v1", authorized_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return { ok: true, message: `Submission authorized for package ${r.value.package_version}, checksum ${r.value.package_checksum.slice(0, 12)}. Nothing was sent.` };
    },
  }),

  /** Evidence of a submission a person made elsewhere. Nothing is sent from here. */
  submission_record_receipt: defineAction({
    name: "submission_record_receipt",
    title: "Record the receipt",
    class: "line",
    who: "writer",
    // D-572: Undo takes the receipt back (lib/export/receipt-undo.ts).
    undo: "reversed",
    input: z.object({
      rfp_id,
      submission_method: z.enum(SUBMISSION_METHOD, { error: "Pick how it was submitted." }),
      confirmation_type: z.enum(CONFIRMATION_TYPE, { error: "Choose what kind of confirmation you have." }),
      confirmation_identifier: z.string(),
      evidence_references: z.array(z.string()),
    }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = recordReceipt(db, { ...i, submitted_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return {
        ok: true,
        message: r.value.confirmation_identifier ? `Receipt recorded: ${r.value.confirmation_identifier}.` : "Receipt recorded. Delivery reads unknown until there is a confirmation number.",
      };
    },
  }),

  /**
   * D-572: takes a recorded receipt back. The person presses it (a confirm card in Ask): the AI never takes a receipt back
   * on its own. Its own Undo puts the receipt back.
   */
  submission_receipt_take_back: defineAction({
    name: "submission_receipt_take_back",
    title: "Take back the receipt",
    describe: "Takes a recorded submission receipt back, so its answers leave From RFPs and what the library took from them goes back.",
    class: "confirm",
    who: "writer",
    undo: "reversed",
    closedOk: true,
    // The press alone is the person's word.
    person: [],
    input: z.object({ rfp_id, receipt_id: z.string().min(1).nullish().describe("The receipt's id from the Checklist page's Receipt card, or null for the RFP's newest receipt.") }),
    preview: (i, { db }) => {
      const id = receiptOf(db, i);
      const p = id ? takeBackPreview(db, id) : { ok: false as const, message: "This RFP has no receipt on record." };
      if (!p.ok) return nope(p.message);
      return { says: p.says, shows: { answers_leaving: p.leaving }, versions: { [`receipt:${id}`]: digest(receiptById(db, id!)?.withdrawn_at ?? null) } };
    },
    refresh: (i) => [...rfpAndToday(i), "/content/inbox"],
    run: (i, { db, principal }): Said => {
      const id = receiptOf(db, i);
      return id ? takeBackReceipt(db, { receipt_id: id, actor_id: principal.actor_id }) : { ok: false, message: "This RFP has no receipt on record." };
    },
  }),

  /** D-572: puts a taken-back receipt back, the same record: the Undo of Take back the receipt. */
  submission_receipt_put_back: defineAction({
    name: "submission_receipt_put_back",
    title: "Put the receipt back",
    describe: "Puts a receipt that was taken back on record again, with what the library took from its answers.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "submission_receipt_take_back" },
    closedOk: true,
    input: z.object({ rfp_id, receipt_id: z.string().min(1).nullish().describe("The receipt's id from the Checklist page's Receipt card, or null for the receipt taken back last.") }),
    preview: (i, { db }) => {
      const id = i.receipt_id ?? withdrawnReceipts(db, i.rfp_id)[0]?.submission_receipt_id;
      const r = id ? receiptById(db, id) : undefined;
      if (!r?.withdrawn_at) return nope("This RFP has no receipt that was taken back.");
      return { says: `Put the receipt back: ${count(r.shipped_response_item_ids.length, "answer")} join From RFPs again`, shows: { answers: r.shipped_response_item_ids.length }, versions: { [`receipt:${r.submission_receipt_id}`]: digest(r.withdrawn_at) } };
    },
    lasting: "The receipt is on record again, and the library takes back the words it gave back while nobody has changed them.",
    refresh: (i) => [...rfpAndToday(i), "/content/inbox"],
    run: (i, { db, principal }): Said => {
      const id = i.receipt_id ?? withdrawnReceipts(db, i.rfp_id)[0]?.submission_receipt_id;
      return id ? putBackReceipt(db, { receipt_id: id, actor_id: principal.actor_id }) : { ok: false, message: "This RFP has no receipt that was taken back." };
    },
  }),

  /** Final QA's start, from any open state before it (D-545). It moves the RFP and sets off two reads, so it goes on a card. */
  final_qa_start: defineAction({
    name: "final_qa_start",
    title: "Start final QA",
    describe: "Moves the RFP to Final QA, whatever is still open, and starts the read of the whole response and the suggested places for open instructions.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, note: z.string().describe("A note for the record, or an empty string.") }),
    preview: (i, { db }) => startPreview(db, i.rfp_id),
    lasting: "The RFP moves to Final QA, and the two background reads it starts run on the app's own allowance, not yours.",
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = startFinalQa(db, { rfp_id: i.rfp_id, started_by: principal.actor_id, note: i.note });
      if (!r.ok) return { ok: false, message: r.error };
      const gw = await gatewayOf(gateway);
      // D-119: the whole response is read once as QA starts; D-121: the open instructions get suggested places.
      startResponseRead(db, gw, i.rfp_id, principal.actor_id);
      startPlacements(db, gw, i.rfp_id, principal.actor_id);
      return { ok: true, message: "Final QA started. The whole response is being read for conflicts." };
    },
  }),

  /** D-119: read the whole response again, after edits or when the last read didn't finish. */
  response_read_again: defineAction({
    name: "response_read_again",
    title: "Read the whole response again",
    describe: "Reads every approved answer together again for conflicts, in a background run; the findings show on Final QA.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => readPreview(db, i.rfp_id),
    lasting: "The read runs a model, charged to you, and its findings replace the last read's on Final QA.",
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      startResponseRead(db, await gatewayOf(gateway), i.rfp_id, principal.actor_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: "Reading the whole response." };
    },
  }),

  /** D-121: suggest where each open instruction on the compliance matrix is met. */
  placements_suggest: defineAction({
    name: "placements_suggest",
    title: "Suggest where instructions are met",
    describe: "Suggests where the response meets each open instruction on the list of mandatory requirements, in a background run; a person confirms each place.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => placementsPreview(db, i.rfp_id),
    lasting: "The search runs a model, charged to you, and its suggestions replace the last ones on the Checklist.",
    refresh: (i) => [`/rfps/${i.rfp_id}/submission`],
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      return startPlacements(db, await gatewayOf(gateway), i.rfp_id, principal.actor_id, chargedToStarter(principal.actor_id));
    },
  }),

  /** Final QA's sign-off with a note. The RFP stays at final_qa until the submission is authorized. */
  final_qa_sign_off: defineAction({
    name: "final_qa_sign_off",
    title: "Sign off final QA",
    describe: "Records a person's sign-off of final QA with a note saying what they checked.",
    class: "confirm",
    who: "writer",
    undo: "none",
    // D-528 (B10): the note is optional while final QA starts by itself; signOffFinalQa asks for it when the switch is off.
    input: z.object({ rfp_id, note: z.string().trim() }),
    // The note is the record of what was checked, the sign-off form's one field.
    person: [{ name: "note", label: "What you checked" }],
    preview: (i, { db }) => signOffPreview(db, i.rfp_id),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = signOffFinalQa(db, { rfp_id: i.rfp_id, signed_off_by: principal.actor_id, note: i.note });
      return r.ok ? { ok: true, message: "Final QA signed off. Authorizing the submission is next." } : { ok: false, message: r.error };
    },
  }),

  /** D-030: a person says where the response meets a mandatory instruction. */
  instruction_confirm: defineAction({
    name: "instruction_confirm",
    title: "Confirm where an instruction is met",
    describe: "Records a person's word on where the response meets a mandatory instruction on the list of mandatory requirements.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The instruction's id, from the RFP's Checklist: a mandatory_requirements row of type Instruction whose state is open."),
      how: z.string(),
    }),
    // Where the response meets it is the person's words, the matrix's Confirm field.
    person: [{ name: "how", label: "Where the response meets it", kind: "line", required: true }],
    preview: (i, { db }) => instructionPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => confirmInstruction(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, how: i.how, actor_id: principal.actor_id }),
  }),

  /** S-01. A person says the solicitation asks for no separate artifacts, and what they checked. */
  submission_no_artifacts: defineAction({
    name: "submission_no_artifacts",
    title: "Say no forms or exhibits are required",
    describe: "Records a person's word that the solicitation asks for no separate forms or exhibits, with what they checked.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, note: z.string() }),
    // What they checked is the record; confirmNoArtifacts refuses it empty.
    person: [{ name: "note", label: "What you checked", required: true }],
    preview: (i, { db }) => noArtifactsPreview(db, i.rfp_id),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => said(confirmNoArtifacts(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, note: i.note }), () => "Recorded: no forms or exhibits are required."),
  }),

  /** BR-010, rule 12. The final outcome against the CRM's disposition; a match closes the RFP. Works on a closed RFP too. */
  outcome_record: defineAction({
    name: "outcome_record",
    title: "Record an RFP's outcome",
    describe: "Records a person's final outcome for the RFP beside the CRM's final status, closing it when the two agree.",
    class: "confirm",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, deal_status: z.string().nullish(), final_outcome: outcome, outcome_reason: z.string(), client_feedback: z.string() }),
    // Every field is the person's, in the outcome form's order and words; the CRM's side is theirs to pick or leave unset.
    person: [
      { name: "final_outcome", label: "Final outcome", kind: "choice", required: true, options: OUTCOME_OPTIONS },
      { name: "deal_status", label: "CRM final status", kind: "choice", options: CRM_DISPOSITIONS.map((d) => ({ value: d, label: d })) },
      { name: "outcome_reason", label: "Why", kind: "words" },
      { name: "client_feedback", label: "Client feedback", kind: "words" },
    ],
    preview: (i, { db }) => outcomePreview(db, i.rfp_id),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = recordOutcome(db, { rfp_id: i.rfp_id, deal_status: i.deal_status || null, final_outcome: i.final_outcome, outcome_reason: i.outcome_reason, confirmed_by: principal.actor_id, client_feedback: i.client_feedback });
      if (!r.ok) return { ok: false, message: r.error };
      void readLossOnRecord(db, await gatewayOf(gateway), i.rfp_id);
      const row = r.value;
      return {
        ok: true,
        message:
          row.reconciliation_status === "mismatch"
            ? "Recorded as a mismatch: the CRM and this record disagree. Resolve it below."
            : row.reconciliation_status === "pending_confirmation"
              ? `Outcome recorded: ${label(row.final_outcome ?? "unknown")}. The RFP closes once the CRM's final status is recorded and matches.`
              : `Outcome recorded: ${label(row.final_outcome ?? "unknown")}.${passedOn(db, i.rfp_id) ? PASSED_STAYS : ""}`,
      };
    },
  }),

  /** Rule 12 "outcome mismatch resolution": a person picks the final outcome over two disagreeing sources. */
  outcome_resolve_mismatch: defineAction({
    name: "outcome_resolve_mismatch",
    title: "Resolve an outcome mismatch",
    describe: "Records a person's final outcome over a CRM final status that disagrees, with why; both sources stay on the record.",
    class: "confirm",
    who: "writer",
    undo: "none",
    closedOk: true,
    input: z.object({ rfp_id, final_outcome: outcome, rationale: z.string() }),
    // The pick and why, as the resolve form asks them; why is optional (D-545).
    person: [
      { name: "final_outcome", label: "Final outcome", kind: "choice", required: true, options: OUTCOME_OPTIONS },
      { name: "rationale", label: "Why" },
    ],
    preview: (i, { db }) => mismatchPreview(db, i.rfp_id),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = resolveOutcomeMismatch(db, { rfp_id: i.rfp_id, final_outcome: i.final_outcome, reason: i.rationale, resolved_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      void readLossOnRecord(db, await gatewayOf(gateway), i.rfp_id);
      return { ok: true, message: `Mismatch resolved: ${label(r.value.final_outcome ?? "unknown")}. Both sources stay on the record.${passedOn(db, i.rfp_id) ? PASSED_STAYS : ""}` };
    },
  }),
};
