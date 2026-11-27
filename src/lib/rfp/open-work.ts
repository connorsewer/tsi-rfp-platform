import { cache } from "react";
import type { Db } from "@/lib/domain/db";
import { finalQaStatus, type FinalQaStatus } from "@/lib/export/final-qa";
import { qaStartsItself } from "@/lib/export/final-qa-start";
import { ADDENDA_CHECK, SUBMIT_CHECK, sendChecksAtApproval } from "@/lib/export/send-rules";
import { rawClient } from "@/lib/retrieve/fts";
import { answersNotChecked, buyerForms, type ByPerson, gatesNotDecided, mandatoryOpen, openWorkReads, portalChecks, questionsNotDone, toConfirm } from "./open-work-kinds";

/**
 * D-481: open work, the one list of what is left on an RFP. Each item is one thing a person still has
 * to do, read from facts on record, never from the lifecycle state, and the same for every viewer.
 * Ready to send is no item that stops the send. Send's checklist reads its blocking rows from here, and
 * Final QA's start and sign-off read the same kinds (`open-work-kinds.ts`), so a refusal and a page can
 * not disagree. Step 2 keeps every rule and every word as they were; the items' own words come with
 * the Send page.
 */

export const OPEN_WORK_KINDS = [
  "questions_not_done",
  "answers_not_checked",
  "to_confirm",
  "gates_not_decided",
  "buyer_forms",
  "mandatory_open",
  "portal_checks",
  "final_qa_not_signed_off",
] as const;
export type OpenWorkKind = (typeof OPEN_WORK_KINDS)[number];

/** The steps an item holds back. */
export type OpenWorkStop = "final_qa_start" | "sign_off" | "send";

/**
 * D-481 step 5: ready to send is worked out here and nowhere else. The checks of the items (or lines) that stop
 * the send; none means ready to send. A guard (`open-work-proof.test.ts`) fails on a verdict made elsewhere.
 */
export const sendStopChecks = (items: readonly { check: string; stops: readonly OpenWorkStop[] }[]): ReadonlySet<string> =>
  new Set(items.filter((i) => i.stops.includes("send")).map((i) => i.check));

/** It stops the send and not final QA's start: Today ranks it as a package blocker. */
export const stopsOnlyTheSend = (i: { stops: readonly OpenWorkStop[] }) => i.stops.includes("send") && !i.stops.includes("final_qa_start");

export interface OpenItem {
  kind: OpenWorkKind;
  /** The Send checklist row that carries it (its key, which authorizations store); draft_checks and review_checks are no Send row. */
  check: string;
  stops: readonly OpenWorkStop[];
  /** The rows or names it is about, as people see them. */
  refs: string[];
  /**
   * D-481 step 3: for the kinds a person holds (questions by writer, To confirm by writer, gates by
   * expert), how many wait on each; null counts the ones nobody is set for. Absent for the other kinds.
   */
  people?: ByPerson;
}

function readOpenWork(db: Db, rfp_id: string, now: Date) {
  const r = openWorkReads(db, rfp_id, now);
  const facts = {
    questions: questionsNotDone(r),
    checked: answersNotChecked(r),
    confirm: toConfirm(r),
    gates: gatesNotDecided(r),
    forms: buyerForms(r),
    mandatory: mandatoryOpen(r),
    draftChecks: portalChecks(r, "draft"),
    reviewChecks: portalChecks(r, "review"),
    submit: portalChecks(r, "submit"),
    qa: finalQaStatus(db, rfp_id) as FinalQaStatus,
  };
  const { questions, checked, confirm, gates, forms, mandatory, draftChecks, reviewChecks, submit, qa } = facts;
  const startsItself = qaStartsItself();
  const atApproval = sendChecksAtApproval();
  // D-529 (B11): one Submit check and an unread addendum stop the send; the other portal checks stay on Files and checks.
  const unread = (status: typeof submit, key: string) => status.open.some((c) => c.key === key);
  // An item that stops no step is not open work: it stays a fact on its own page.
  const item = (on: boolean, kind: OpenWorkKind, check: string, stops: readonly OpenWorkStop[], refs: string[] = [], people?: ByPerson): OpenItem[] =>
    on && stops.length > 0 ? [people ? { kind, check, stops, refs, people } : { kind, check, stops, refs }] : [];
  const items: OpenItem[] = [
    ...item(questions.open, "questions_not_done", "questions_approved", ["final_qa_start", "sign_off", "send"], [], questions.byWriter),
    ...item(checked.open, "answers_not_checked", "answers_checked", ["send"], [...checked.unchecked, ...checked.changed]),
    ...item(confirm.open, "to_confirm", "no_guess_blanks", ["send"], confirm.blanks, confirm.byWriter),
    ...item(gates.open, "gates_not_decided", "open_gates", ["send"], gates.refs, gates.byExpert),
    ...item(forms.artifactsOpen, "buyer_forms", "required_artifacts", ["send"], forms.missing.map((a) => a.name)),
    // D-529 (B13): with the send reading the checks made at approval, the pricing and signed-form rows go: a form the buyer sent is a required file, and its own artifact row stops the send.
    ...item(!atApproval && forms.pricing.length === 0, "buyer_forms", "pricing_form", ["send"]),
    ...item(!atApproval && forms.signed.length === 0, "buyer_forms", "signed_forms", ["send"]),
    ...item(mandatory.open, "mandatory_open", "compliance_matrix", startsItself ? ["send"] : ["sign_off", "send"], mandatory.matrix.blocking.map((m) => m.ref)),
    ...item(mandatory.printedOpen, "mandatory_open", "printed_matrix", ["send"]),
    // D-151: each stage's checks hold back their own step. D-528 (B16): with final QA starting by itself, all three stop the send.
    ...item(!draftChecks.met, "portal_checks", "draft_checks", atApproval && startsItself ? [] : startsItself ? ["send"] : ["final_qa_start"]),
    ...item(!reviewChecks.met, "portal_checks", "review_checks", atApproval && startsItself ? [] : startsItself ? ["send"] : ["sign_off"]),
    ...item(atApproval && unread(reviewChecks, ADDENDA_CHECK), "portal_checks", "addenda_read", ["send"]),
    ...item(atApproval ? unread(submit, SUBMIT_CHECK) : !submit.met, "portal_checks", "submit_checks", ["send"]),
    ...item(qa.state !== "signed_off", "final_qa_not_signed_off", "final_qa", ["send"]),
  ];
  return { facts, items };
}
export type OpenWork = ReturnType<typeof readOpenWork>;

/**
 * Speed (Connor's rule; Code on #1133): a page reads one RFP's open work once per request. The layout,
 * the page, Today, the RFP list and the Checklist all ask for it, so each request keeps what it read,
 * by RFP and minute. A write since the read (this connection's `total_changes()`, another's through
 * `data_version`, as the Library's fingerprint does) reads again, so an act that writes and then reads
 * sees its own write. Outside a server request (scripts, tests) nothing is kept.
 */
const perRequest = cache(() => new WeakMap<Db, Map<string, OpenWork>>());

function writeMark(db: Db): string {
  const client = rawClient(db);
  const t = (client.prepare("SELECT total_changes() AS t").get() as { t: number }).t;
  return `${client.pragma("data_version", { simple: true }) as number}:${t}`;
}

export function openWork(db: Db, rfp_id: string, now: Date = new Date()): OpenWork {
  const memo = perRequest();
  let kept = memo.get(db);
  if (!kept) memo.set(db, (kept = new Map()));
  const key = `${rfp_id}|${Math.floor(now.getTime() / 60_000)}|${writeMark(db)}`;
  const hit = kept.get(key);
  if (hit) return hit;
  const work = readOpenWork(db, rfp_id, now);
  kept.set(key, work);
  return work;
}

/**
 * One RFP's open work kept across requests, for the side menu only: an act on one RFP then works out that
 * RFP again, not every open one. It is kept until an event is written for this RFP or for the whole team,
 * a row is added for this RFP to a table open work reads, a job of this RFP starts or ends, or the minute
 * turns. A change in place that writes no event shows within the minute, which the side menu already allows
 * (railActs). Every other page reads `openWork`, which is exact. One entry per RFP, replaced in place.
 */
const held = new WeakMap<Db, Map<string, { stamp: string; work: OpenWork }>>();

export function openWorkHeld(db: Db, rfp_id: string, now: Date = new Date()): OpenWork {
  // The stamp is read before the work, so a write during the work moves it and the next read works it out again.
  const row = rawClient(db)
    .prepare(
      `SELECT (SELECT max(sequence) FROM workflow_events WHERE rfp_id = $rfp) AS mine,
              (SELECT max(sequence) FROM workflow_events WHERE rfp_id IS NULL) AS team,
              coalesce((SELECT max(rowid) FROM requirements WHERE rfp_id = $rfp), '') || '.' ||
              coalesce((SELECT max(rowid) FROM response_items WHERE rfp_id = $rfp), '') || '.' ||
              coalesce((SELECT max(rowid) FROM package_items WHERE rfp_id = $rfp), '') || '.' ||
              coalesce((SELECT max(rowid) FROM requirement_gates WHERE rfp_id = $rfp), '') || '.' ||
              coalesce((SELECT max(rowid) FROM required_artifacts WHERE rfp_id = $rfp), '') || '.' ||
              coalesce((SELECT max(rowid) FROM sme_questions WHERE rfp_id = $rfp), '') || '.' ||
              (SELECT count(*) FROM jobs WHERE rfp_id = $rfp AND status IN ('queued', 'running')) || '.' ||
              coalesce((SELECT max(finished_at) FROM jobs WHERE rfp_id = $rfp), '') AS rows`,
    )
    .get({ rfp: rfp_id }) as { mine: number | null; team: number | null; rows: string | null };
  const stamp = `${row.mine ?? 0}|${row.team ?? 0}|${row.rows ?? ""}|${Math.floor(now.getTime() / 60_000)}`;
  let byRfp = held.get(db);
  if (!byRfp) held.set(db, (byRfp = new Map()));
  const hit = byRfp.get(rfp_id);
  if (hit?.stamp === stamp) return hit.work;
  const work = openWork(db, rfp_id, now);
  byRfp.set(rfp_id, { stamp, work });
  return work;
}

/** The items that stop a step, in the order the work happens. */
export const stopping = (work: OpenWork, step: OpenWorkStop): OpenItem[] => work.items.filter((i) => i.stops.includes(step));
