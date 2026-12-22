import { and, desc, eq, sql } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { fieldRow } from "@/lib/extract/field-value";
import { intake_events, package_items, portal_checklists, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { firstUrlIn } from "@/lib/extract/submission-method";
import { isClosed } from "@/lib/rfp/lifecycle";
import { monthDay } from "@/lib/format/date";
import { SUBMISSION_METHOD } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { peopleNames } from "@/lib/people/roster";
import { portalExpected } from "./portal-expected";
import { isReplaced, replacedIds } from "./replaces";
import { policy } from "@/config/policy";

/**
 * D-151. The portal checks, by the stage whose work they belong to: what was in the
 * portal at Triage, the questionnaire and upload sections at Draft, Q&A, addenda and the portal's
 * own limits at Review, the instructions and the whole package at Submit. Each stage's checks gate
 * that stage's human act. Every confirmation is a new `portal_checklists` row that carries the
 * earlier checks forward (the latest row is the state now, the earlier rows the paper trail), and a
 * `portal_checklist.attested` event that names the stage, the checks confirmed and any note.
 */

const CHECK_STAGES = ["triage", "draft", "review", "submit"] as const;
export type CheckStage = (typeof CHECK_STAGES)[number];

export const STAGE_NAME: Record<CheckStage, string> = { triage: "Triage", draft: "Draft", review: "Review", submit: "Submit" };

/** The act each stage's checks unlock, for "Confirm the Draft checks before starting final QA". */
export const STAGE_GATE: Record<CheckStage, string> = {
  triage: "recording a pursue decision",
  draft: "starting final QA",
  review: "signing off final QA",
  submit: "authorizing the submission",
};

export const BOOL_CHECKS = [
  "downloadable_files_checked",
  "questionnaire_sections_checked",
  "upload_sections_checked",
  "q_and_a_checked",
  "addenda_checked",
  "submission_instructions_checked",
  "non_downloadable_content_captured",
  "hidden_tabs_or_sections_checked",
  "character_limits_checked",
  "package_complete",
] as const;
export type BoolCheck = (typeof BOOL_CHECKS)[number];
/** `portal_named` is met by the portal name or link on the row, not a box. */
export type StageCheckKey = BoolCheck | "portal_named";

export interface StageCheckDef {
  key: StageCheckKey;
  label: string;
  /** Asked only when the RFP is submitted through a portal. */
  portal_only: boolean;
}

export const STAGE_CHECKS: Record<CheckStage, readonly StageCheckDef[]> = {
  triage: [
    { key: "portal_named", label: "Portal name and link", portal_only: true },
    { key: "downloadable_files_checked", label: "Downloadable files reviewed", portal_only: false },
  ],
  draft: [
    { key: "questionnaire_sections_checked", label: "Questionnaire sections reviewed", portal_only: true },
    { key: "upload_sections_checked", label: "Upload sections reviewed", portal_only: true },
  ],
  review: [
    { key: "q_and_a_checked", label: "Q&A reviewed", portal_only: false },
    { key: "addenda_checked", label: "Addenda reviewed", portal_only: false },
    { key: "non_downloadable_content_captured", label: "Non-downloadable content captured", portal_only: true },
    { key: "hidden_tabs_or_sections_checked", label: "Hidden tabs or sections checked", portal_only: true },
    { key: "character_limits_checked", label: "Character limits checked", portal_only: true },
  ],
  submit: [
    { key: "submission_instructions_checked", label: "Submission instructions reviewed", portal_only: false },
    { key: "package_complete", label: "Package complete: every file the response needs is here", portal_only: false },
  ],
};

export { portalExpected };

export type ChecklistRow = typeof portal_checklists.$inferSelect;

/** The checklist as it stands: the newest row (insert order breaks a same-millisecond tie). */
export function latestChecklist(db: Db, rfp_id: string): ChecklistRow | undefined {
  return db
    .select()
    .from(portal_checklists)
    .where(eq(portal_checklists.rfp_id, rfp_id))
    .orderBy(desc(portal_checklists.attested_at), desc(sql`rowid`))
    .get();
}

const named = (row: Pick<ChecklistRow, "portal_name" | "portal_url"> | undefined) => !!(row?.portal_name?.trim() || row?.portal_url?.trim());

export interface StageCheck extends StageCheckDef {
  done: boolean;
  /** A portal-only check on an RFP that has no portal: skipped, not failed. */
  not_applicable: boolean;
  by: string | null;
  at: string | null;
  note: string | null;
}

export interface StageStatus {
  stage: CheckStage;
  portal: boolean;
  methods: string[];
  checks: StageCheck[];
  /** Every check done or not applicable. */
  met: boolean;
  open: StageCheck[];
}

export function stageStatus(db: Db, rfp_id: string, stage: CheckStage): StageStatus {
  const methods = db.select({ m: rfp_opportunities.submission_method }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.m ?? [];
  const portal = portalExpected(methods);
  const row = latestChecklist(db, rfp_id);
  const events = row
    ? db
        .select({ actor_id: workflow_events.actor_id, event_at: workflow_events.event_at, metadata: workflow_events.metadata })
        .from(workflow_events)
        .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "portal_checklist.attested")))
        .orderBy(desc(workflow_events.sequence))
        .all()
    : [];
  const checks = STAGE_CHECKS[stage].map((def): StageCheck => {
    const done = def.key === "portal_named" ? named(row) : !!row?.[def.key];
    const not_applicable = def.portal_only && !portal;
    const ev = done ? events.find((e) => Array.isArray(e.metadata.confirmed) && (e.metadata.confirmed as string[]).includes(def.key)) : undefined;
    const notes = (ev?.metadata.notes ?? {}) as Record<string, string>;
    return {
      ...def,
      done,
      not_applicable,
      by: done ? (ev?.actor_id ?? row?.attested_by ?? null) : null,
      at: done ? (ev?.event_at ?? row?.attested_at ?? null) : null,
      note: notes[def.key] ?? null,
    };
  });
  const open = checks.filter((c) => !c.done && !c.not_applicable);
  return { stage, portal, methods, checks, met: open.length === 0, open };
}

/**
 * The latest Triage attestation (an event from before D-151 has no stage and was one). A later
 * stage's confirmation isn't one: files that arrive after it still count as after the attestation.
 */
export function lastTriageEvent(db: Db, rfp_id: string): { sequence: number; actor_id: string; event_at: string } | undefined {
  return db
    .select({ sequence: workflow_events.sequence, actor_id: workflow_events.actor_id, event_at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "portal_checklist.attested")))
    .orderBy(desc(workflow_events.sequence))
    .all()
    .find((e) => e.metadata.stage === undefined || e.metadata.stage === "triage");
}

/** The Triage checks are on the record: the paper trail of what the portal held when the files were pulled. */
export function triageAttested(db: Db, rfp_id: string): boolean {
  return !!latestChecklist(db, rfp_id) && stageStatus(db, rfp_id, "triage").met;
}

/**
 * D-520 (Signet Lite stop A3): whether a pursue waits on the Triage checks. The record, the decision page, Ask's confirm
 * card, Files and checks, Today and the RFP's landing all read this one rule. Off by default: the checks stay as questions.
 */
export function pursueWaitsOnTriage(db: Db, rfp_id: string): boolean {
  const on = process.env.TRIAGE_CHECKS_BLOCK?.trim() === "on" || policy.decision.triage_checks_block_pursue.value;
  return on && !triageAttested(db, rfp_id);
}

/** "Confirm the Draft checks before starting final QA: Questionnaire sections reviewed, Upload sections reviewed." */
export function stageRefusal(status: StageStatus): string | null {
  if (status.met) return null;
  return `Confirm the ${STAGE_NAME[status.stage]} checks before ${STAGE_GATE[status.stage]}: ${status.open.map((c) => c.label).join(", ")}.`;
}

export type ConfirmChecksResult = { ok: true; status: StageStatus; portal_checklist_id: string } | { ok: false; error: string };

/**
 * A person confirms one or more checks of a Draft, Review or Submit stage, each with an optional
 * note on what they found ("No Q&A posted yet"). Triage is recorded with the attestation itself
 * (`attestPackage`), which also sets the package's completeness.
 */
export function confirmStageChecks(
  db: Db,
  input: { rfp_id: string; stage: CheckStage; keys: string[]; notes?: Record<string, string>; actor_id: string; correlation_id?: string },
): ConfirmChecksResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, error: "No such RFP." };
  if (isClosed(rfp.lifecycle_state)) return { ok: false, error: "This RFP is closed. Reopen it from its details to record more checks." };
  const actor_id = input.actor_id.trim();
  if (!actor_id) return { ok: false, error: "Name the person confirming these checks." };
  if (!CHECK_STAGES.includes(input.stage)) return { ok: false, error: "Choose a stage." };
  if (input.stage === "triage") return { ok: false, error: "The Triage checks are recorded with the attestation on Triage › Files and checks." };
  const defs = STAGE_CHECKS[input.stage];
  const keys = [...new Set(input.keys)].filter((k): k is BoolCheck => defs.some((d) => d.key === k) && (BOOL_CHECKS as readonly string[]).includes(k));
  if (keys.length === 0) return { ok: false, error: `Choose a ${STAGE_NAME[input.stage]} check to confirm.` };

  const notes = Object.fromEntries(
    keys.flatMap((k) => {
      const n = input.notes?.[k]?.trim().slice(0, 300);
      return n ? [[k, n] as const] : [];
    }),
  );
  const before = stageStatus(db, input.rfp_id, input.stage);
  const previous = latestChecklist(db, input.rfp_id);
  const now = new Date().toISOString();
  const carried = Object.fromEntries(BOOL_CHECKS.map((k) => [k, keys.includes(k) || !!previous?.[k]])) as Record<BoolCheck, boolean>;
  const row = db
    .insert(portal_checklists)
    .values({
      rfp_id: input.rfp_id,
      portal_name: previous?.portal_name ?? null,
      portal_url: previous?.portal_url ?? null,
      ...carried,
      known_gaps: previous?.known_gaps ?? [],
      access_blockers: previous?.access_blockers ?? [],
      new_updates_found: previous?.new_updates_found ?? false,
      attested_by: actor_id,
      attested_at: now,
      last_checked_at: now,
    })
    .returning()
    .get();

  const labels = keys.map((k) => defs.find((d) => d.key === k)!.label);
  recordEvent(db, {
    correlation_id: input.correlation_id ?? `checks-${input.rfp_id}-${input.stage}`,
    rfp_id: input.rfp_id,
    event_type: "portal_checklist.attested",
    actor_type: "user",
    actor_id,
    related_object_type: "portal_checklist",
    related_object_id: row.portal_checklist_id,
    reason: `${STAGE_NAME[input.stage]} checks: ${labels.join(", ")}${Object.keys(notes).length ? `. ${Object.values(notes).join(" ")}` : ""}`,
    metadata: {
      stage: input.stage,
      confirmed: keys,
      notes,
      not_applicable: before.checks.filter((c) => c.not_applicable).map((c) => c.key),
      state: rfp.package_completeness_state,
    },
  });

  return { ok: true, status: stageStatus(db, input.rfp_id, input.stage), portal_checklist_id: row.portal_checklist_id };
}

/** A stage's checks as a page shows them: who confirmed each one and when, in words. */
function stageCheckViews(status: StageStatus, name: (actorId: string | null) => string) {
  return status.checks.map((c) => ({
    key: c.key,
    label: c.label,
    done: c.done,
    not_applicable: c.not_applicable,
    who: c.done ? [c.by ? name(c.by) : null, c.at ? monthDay(c.at) : null].filter(Boolean).join(", ") || null : null,
    note: c.note,
  }));
}

/**
 * How the RFP is submitted, said once where the checks ask. Email or hard copy turns the
 * portal checks off; the RFP header's details can change it later.
 */
export function setSubmissionMethod(db: Db, input: { rfp_id: string; method: string; actor_id: string }): { ok: true; message: string } | { ok: false; message: string } {
  if (!(SUBMISSION_METHOD as readonly string[]).includes(input.method)) return { ok: false, message: "Pick how this is submitted." };
  const rfp = db.select({ methods: rfp_opportunities.submission_method, updated_at: rfp_opportunities.updated_at }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  const after = [input.method];
  const updated_at = new Date().toISOString();
  db.update(rfp_opportunities).set({ submission_method: after, updated_at }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
  recordEvent(db, {
    correlation_id: input.rfp_id,
    rfp_id: input.rfp_id,
    event_type: "rfp.details_edited",
    actor_type: "user",
    actor_id: input.actor_id,
    reason: "Submission method said where the checks asked.",
    related_object_type: "rfp_opportunity",
    related_object_id: input.rfp_id,
    // The RFP's last change, both sides, so Undo this turn can put it back while nothing else has changed it (`rfp/details-undo`).
    metadata: { before: { submission_method: rfp.methods }, after: { submission_method: after }, updated_at_before: rfp.updated_at, updated_at },
  });
  return { ok: true, message: portalExpected(after) ? "Recorded: submitted through a portal." : "Recorded. The portal checks do not apply." };
}

/** What the StageChecks card shows for a Draft, Review or Submit stage, or null once its checks are met. */
/**
 * The card for one stage's open checks, or null when they are met. `before` names the act they stand before
 * when a switch moves it (D-528: sending); `only` keeps the checks that still stand (D-529: an unread addendum).
 */
export function stageCard(db: Db, rfp_id: string, stage: Exclude<CheckStage, "triage">, { before = STAGE_GATE[stage], only }: { before?: string; only?: readonly StageCheckKey[] } = {}) {
  const all = stageStatus(db, rfp_id, stage);
  const checks = only ? all.checks.filter((c) => only.includes(c.key)) : all.checks;
  const open = checks.filter((c) => !c.done && !c.not_applicable);
  const status = { ...all, checks, open, met: open.length === 0 };
  if (status.met) return null;
  const roster = peopleNames(db);
  return {
    stage,
    title: `${STAGE_NAME[stage]} checks`,
    note: `Usually checked before ${before}. Each is recorded with your name${status.portal ? "" : "; the portal ones do not apply"}.`,
    checks: stageCheckViews(status, (id) => actorName(id, roster)),
    /** The files never said how it's submitted, and a portal check is still open: ask once, first. */
    ask_method: status.methods.length === 0 && status.open.some((c) => c.portal_only),
  };
}

export interface TriageDefaults {
  portal_name: string | null;
  portal_url: string | null;
  /** Where the portal came from when nobody has attested yet: "the intake notice" or "the files". */
  portal_found_in: string | null;
  downloadable_files_checked: boolean;
  known_gaps: string[];
  access_blockers: string[];
  /** The RFP's submission methods, and whether the portal checks apply. */
  methods: string[];
  portal: boolean;
  files: number;
}

/**
 * What the Triage attestation starts from (D-151): the last record when there is one; otherwise the
 * portal the intake notice named, or a link in the submission method the files state.
 */
export function triageDefaults(db: Db, rfp_id: string): TriageDefaults {
  const rfp = db.select({ methods: rfp_opportunities.submission_method, intake: rfp_opportunities.intake_event_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const methods = rfp?.methods ?? [];
  const last = latestChecklist(db, rfp_id);
  // D-524: a file a later copy replaces doesn't count, whatever its name.
  const fileRows = db.select().from(package_items).where(onPackage(rfp_id)).all();
  const files = fileRows.filter((f) => !isReplaced(f, replacedIds(fileRows))).length;
  const base = { methods, portal: portalExpected(methods), files: Number(files ?? 0) };
  if (last) {
    return { ...base, portal_name: last.portal_name, portal_url: last.portal_url, portal_found_in: null, downloadable_files_checked: last.downloadable_files_checked, known_gaps: last.known_gaps, access_blockers: last.access_blockers };
  }
  const intake = rfp?.intake ? db.select({ name: intake_events.portal_name, url: intake_events.portal_url }).from(intake_events).where(eq(intake_events.intake_event_id, rfp.intake)).get() : undefined;
  // Every word the field holds is scanned for a link, not only its value (D-485 picks the row).
  const field = fieldRow(db, rfp_id, "submission_method");
  const fromFiles = field ? firstUrlIn([field.human_value, field.extracted_value, field.normalized_value].filter(Boolean).join(" ")) : null;
  const named = intake?.name?.trim() || null;
  const linked = intake?.url?.trim() || null;
  return {
    ...base,
    portal_name: named,
    portal_url: linked ?? fromFiles,
    portal_found_in: named || linked ? "the intake notice" : fromFiles ? "the files" : null,
    downloadable_files_checked: false,
    known_gaps: [],
    access_blockers: [],
  };
}
