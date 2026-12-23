import { and, desc, eq } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { BLANK, blanksOf } from "@/lib/draft/blanks";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { buyerMatrix, matrixSettings } from "@/lib/export/matrix";
import { checkedVersions } from "@/lib/governance/run";
import { stageStatus, type CheckStage, type StageStatus } from "@/lib/ingest/stage-checks";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { personnelStates } from "@/lib/library/key-personnel";
import { leftoversIn } from "@/lib/retrieve/import/tidy";
import { sourceChanges } from "@/lib/library/source-changes";
import { sendChecksAtApproval } from "@/lib/export/send-rules";
import { countDone, questionStates, type DoneCounts } from "@/lib/review/question-done";
import { questionExperts } from "@/lib/write/experts";
import { rowNames } from "@/lib/extract/row-name";

/**
 * D-481: the facts each open-work kind reads, one function per kind. Each returns what is open and the
 * facts its words need; it never builds words (Send's checklist and Final QA keep theirs) and never
 * reads the lifecycle state. Final QA's own state lives in `open-work.ts`, so final-qa.ts can read
 * these kinds without a cycle.
 */

/** One RFP's shared reads, made once and passed to every kind. */
export interface OpenWorkReads {
  db: Db;
  rfp_id: string;
  now: Date;
  /** A requirement's label as people see it: its fixed source label, else "#n". */
  ref: (requirement_id: string, fallback: string) => string;
  /** D-481 step 3: a question's writer; null when nobody writes it yet. */
  writerOf: (requirement_id: string) => string | null;
  /**
   * D-481 step 3: who a row's gate waits on, its expert as D-509 reads it (`questionExperts`): a person's id,
   * a department as `dept:<id>`, or null for no expert. While nobody chose, it is Signet's suggested expert,
   * the same one Requirements shows.
   */
  expertOf: (requirement_id: string) => string | null;
}

/** How many of a kind's open things wait on each person; null holds the ones nobody is set for. */
export type ByPerson = Map<string | null, number>;

const tally = (people: (string | null)[]): ByPerson => {
  const by: ByPerson = new Map();
  for (const p of people) by.set(p, (by.get(p) ?? 0) + 1);
  return by;
};

export function openWorkReads(db: Db, rfp_id: string, now: Date): OpenWorkReads {
  // Rows are read only for an answer with blanks or an open gate; experts (the subject-area covers) only for an open gate.
  let experts: ReturnType<typeof questionExperts> | null = null;
  const expertLookup = () => (experts ??= questionExperts(db, rfp_id, now));
  const cols = { requirement_id: requirements.requirement_id, proposed_domain_owner_id: requirements.proposed_domain_owner_id, category: requirements.category, requirement_text: requirements.requirement_text, expert_person_id: requirements.expert_person_id, expert_department_id: requirements.expert_department_id, expert_set_by: requirements.expert_set_by };
  let byId: Map<string, { [K in keyof typeof cols]: (typeof requirements.$inferSelect)[K] }> | null = null;
  const reqs = () => (byId ??= new Map(db.select(cols).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all().map((r) => [r.requirement_id, r] as const)));
  const names = rowNames(db, rfp_id);
  return {
    db,
    rfp_id,
    now,
    ref: (id, fallback) => {
      return names.get(id) ?? fallback;
    },
    writerOf: (id) => reqs().get(id)?.proposed_domain_owner_id ?? null,
    expertOf: (id) => {
      const row = reqs().get(id);
      const e = row ? expertLookup()(row) : null;
      return e?.kind === "person" ? e.id : e?.kind === "department" ? `dept:${e.id}` : null;
    },
  };
}

/** Questions not done (D-480), and how many of them wait on each writer. */
export const questionsNotDone = (r: OpenWorkReads): DoneCounts & { open: boolean; byWriter: ByPerson } => {
  const states = questionStates(r.db, r.rfp_id);
  const c = countDone(states);
  return { ...c, open: !(c.questions > 0 && c.questions - c.done === 0), byWriter: tally(states.filter((q) => !q.done).map((q) => q.owner)) };
};

/** Approved answers whose approved version the checks never read. */
export function answersNotChecked(r: OpenWorkReads): { approved: number; unchecked: string[]; changed: string[]; open: boolean } {
  const approvedNow = [...latestResponses(r.db, r.rfp_id, { approvedOnly: true })];
  const checked = checkedVersions(r.db, approvedNow.map(([, a]) => a.response_item_id));
  const unchecked = approvedNow.flatMap(([id, a]) => (checked.has(a.response_item_id) ? [] : [r.ref(id, "an answer")]));
  // D-529 (B12): with the send reading the checks made at approval, an approved version whose cited Library text changed after it stops the send too.
  const approvedIds = new Set(approvedNow.map(([, a]) => a.response_item_id));
  const changed = sendChecksAtApproval() ? [...new Set(sourceChanges(r.db, { rfp_id: r.rfp_id }).filter((c) => approvedIds.has(c.response_item_id)).map((c) => r.ref(c.requirement_id, "an answer")))] : [];
  return { approved: approvedNow.length, unchecked, changed, open: unchecked.length > 0 || changed.length > 0 };
}

/** D-423: a best guess's [To confirm] blanks, per answer. Also the advisory leftovers (a blank or an unfilled [ClientName]). */
export function toConfirm(r: OpenWorkReads): { answers: number; blanks: string[]; leftovers: string[]; open: boolean; byWriter: ByPerson } {
  const latest = [...latestResponses(r.db, r.rfp_id)];
  const withBlanks = latest.filter(([, a]) => blanksOf(a.response_text).length > 0);
  const blanks = withBlanks.map(([id, a]) => {
    const n = blanksOf(a.response_text).length;
    return `${r.ref(id, "an answer")} (${n === 1 ? "1 blank" : `${n} blanks`})`;
  });
  // A best guess's blanks have their own line, which stops the bid; the leftovers are a person's read.
  const leftovers = latest.flatMap(([id, a]) => (leftoversIn(a.response_text.replace(BLANK, " ")).length ? [r.ref(id, "an answer")] : []));
  return { answers: latest.length, blanks, leftovers, open: blanks.length > 0, byWriter: tally(withBlanks.map(([id]) => r.writerOf(id))) };
}

/** Gates a person has not decided, and how many wait on each expert (a person, or a department as `dept:<id>`). */
export function gatesNotDecided(r: OpenWorkReads): { ids: string[]; refs: string[]; open: boolean; byExpert: ByPerson } {
  const ids = r.db
    .select({ requirement_id: requirement_gates.requirement_id })
    .from(requirement_gates)
    .where(and(eq(requirement_gates.rfp_id, r.rfp_id), eq(requirement_gates.final_disposition, "unresolved")))
    .all()
    .map((g) => g.requirement_id);
  return { ids, refs: ids.map((id) => r.ref(id, "a requirement")), open: ids.length > 0, byExpert: tally(ids.map((id) => r.expertOf(id))) };
}

/** The buyer's forms and exhibits (D-150, D-021, D-024), and the package items marked pricing or submission form. */
export function buyerForms(r: OpenWorkReads) {
  const artifacts = artifactLibraryStates(r.db, r.rfp_id, r.now);
  // D-150: only what goes in with the bid blocks (an unsorted one counts); on-award and only-if ones are named, not blocking.
  const dueNow = artifacts.filter((a) => a.timing === null || a.timing === "with_bid");
  const dueLater = artifacts.filter((a) => a.timing === "on_award" || a.timing === "only_if");
  const dueIds = new Set(dueNow.map((a) => a.required_artifact_id));
  const missing = dueNow.filter((a) => !a.provided);
  // D-021: a library file attached earlier that has since expired or been replaced doesn't count.
  const outdated = dueNow.filter((a) => a.provided && (a.attached?.state === "expired" || a.attached?.state === "replaced"));
  // D-024: a resume or bio chosen earlier doesn't count once it is replaced or its person has left.
  const staleTeam = [...personnelStates(r.db, r.rfp_id, r.now)]
    .filter(([id]) => dueIds.has(id))
    .flatMap(([, p]) => p.attached.filter((f) => f.state !== "current").map((f) => ({ f, kind: p.kind })));
  const items = r.db.select().from(package_items).where(onPackage(r.rfp_id)).all();
  const pricing = items.filter((i) => i.document_type === "pricing_form");
  const signed = items.filter((i) => i.document_type === "submission_form");
  // S-01: nothing extracted is not the same as nothing required. A person has to say so.
  const noneConfirmed = artifacts.length === 0 ? noArtifactsConfirmation(r.db, r.rfp_id) : undefined;
  const artifactsOpen = artifacts.length === 0 ? noneConfirmed === undefined : missing.length > 0 || outdated.length > 0 || staleTeam.length > 0;
  return { artifacts, dueNow, dueLater, missing, outdated, staleTeam, noneConfirmed, artifactsOpen, pricing, signed };
}

/** The latest "the solicitation asks for no separate artifacts" from a person (S-01). */
export function noArtifactsConfirmation(db: Db, rfp_id: string) {
  return db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "required_artifact.none_confirmed")))
    .orderBy(desc(workflow_events.sequence))
    .get();
}

/**
 * D-030: mandatory requirements with no place in the response. D-298: when the response carries the buyer's
 * matrix (`printed`, null when it does not), every printed row has its place or approved notes and a Comply.
 */
export function mandatoryOpen(r: OpenWorkReads) {
  const matrix = complianceMatrix(r.db, r.rfp_id, r.now);
  const m = matrixSettings(r.db, r.rfp_id).on ? buyerMatrix(r.db, r.rfp_id) : null;
  const printing = m ? m.rows.filter((row) => row.print) : [];
  const printed = m ? { rows: printing.length, notes_open: m.notes_open, no_comply: printing.filter((row) => !row.comply).length, stale_yes: m.stale_yes } : null;
  const printedOpen = !!printed && (printed.notes_open > 0 || printed.no_comply > 0 || printed.stale_yes > 0);
  return { matrix, open: matrix.blocking.length > 0, printed, printedOpen };
}

/** D-151: a stage's portal checks, confirmed by a person. */
export function portalChecks(r: OpenWorkReads, stage: CheckStage): StageStatus {
  return stageStatus(r.db, r.rfp_id, stage);
}
