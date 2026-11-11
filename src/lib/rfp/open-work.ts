import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { package_items, requirement_gates, requirements, workflow_events } from "@/lib/domain/schema";
import { blanksOf } from "@/lib/draft/blanks";
import { appendixLines } from "@/lib/exhibits/separate-files";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { finalQaStatus, notDoneWords } from "./final-qa-status";
import { buyerMatrix } from "@/lib/export/matrix";
import { onlyWhen } from "@/lib/extract/listed-forms";
import { refList } from "@/lib/format/ref-list";
import { count } from "@/lib/format/count";
import { checkedVersions } from "@/lib/governance/run";
import { stageRefusal, stageStatus } from "@/lib/ingest/stage-checks";
import { artifactLibraryStates } from "@/lib/library/artifact-match";
import { personnelStates } from "@/lib/library/key-personnel";
import { doneCounts, type DoneCounts } from "@/lib/review/question-done";
import { actorName } from "@/lib/shell/people";
import { labelFixer } from "./source-label";

/**
 * D-481. Open work: every check that holds back Final QA's start, its sign-off or the send, worked
 * out once. Send's checklist lists these checks (with its advisory rows beside them), and Final QA's
 * start and sign-off refuse with the first open check that stops them, so a refusal never rests on a
 * check the Send list does not show. What a check stops comes from facts on record (answers, ties,
 * gates, confirmations), never from the stored lifecycle state; whether the act itself is open in this
 * state (sign-off only in final QA) stays with the act.
 *
 * Step 2 of the plan (https://claude.ai/artifact/NQ2nwB8oewgPCA3KKtZa6r) moves the checks here
 * with their words unchanged. The pages, the next step and the words table come with step 3.
 */

/** The steps a check can hold back. */
export type Stop = "final_qa_start" | "sign_off" | "send";

/** What sort of work a check is (the plan's kinds). Several checks can share a kind. */
export type OpenKind =
  | "questions_not_done"
  | "answers_not_checked"
  | "to_confirm"
  | "gates_not_decided"
  | "buyer_forms"
  | "mandatory_open"
  | "portal_checks"
  | "final_qa_not_signed_off";

export interface WorkCheck {
  /** Send's key for the check; authorizations store the keys of the checks they went past. */
  key: string;
  kind: OpenKind;
  label: string;
  /** Not met: the steps in `stops` wait for it. */
  open: boolean;
  /** The steps this check holds back while it is open. */
  stops: Stop[];
  detail: string;
  /** The words a refused step uses, when they are not `detail`. */
  refusal?: Partial<Record<Stop, string>>;
  /** Not met because nobody has looked yet, rather than because something is missing (S-01). */
  unchecked?: boolean;
  /** The person whose confirmation makes this check met. */
  confirmed?: { by: string; at: string; note: string | null };
  /** Met only because there is nothing to check yet. */
  vacuous?: boolean;
  /** One line per part, each linking where it is fixed. */
  lines?: { text: string; href: string }[];
}

/** The facts the checks share, each read once and only when a check needs it. */
class Facts {
  constructor(
    readonly db: Db,
    readonly rfp_id: string,
    readonly now: Date,
  ) {}
  private memo = new Map<string, unknown>();
  private once<T>(key: string, read: () => T): T {
    if (!this.memo.has(key)) this.memo.set(key, read());
    return this.memo.get(key) as T;
  }
  get counts(): DoneCounts {
    return this.once("counts", () => doneCounts(this.db, this.rfp_id));
  }
  get latest() {
    return this.once("latest", () => latestResponses(this.db, this.rfp_id));
  }
  /** A requirement's name as the pages show it: its section label, else its place in the list. */
  get refOf(): (requirement_id: string, otherwise: string) => string {
    return this.once("refOf", () => {
      const fix = labelFixer(this.db, this.rfp_id);
      const reqs = new Map(
        this.db
          .select({ id: requirements.requirement_id, source_label: requirements.source_label, ordinal: requirements.ordinal })
          .from(requirements)
          .where(eq(requirements.rfp_id, this.rfp_id))
          .all()
          .map((r) => [r.id, r] as const),
      );
      return (id: string, otherwise: string) => {
        const r = reqs.get(id);
        return r ? (fix(r.source_label) ?? `#${r.ordinal + 1}`) : otherwise;
      };
    });
  }
}

interface CheckDef {
  key: string;
  kind: OpenKind;
  /** Every step this check can ever stop, so a refusal reads only the checks that can refuse it. */
  may: readonly Stop[];
  build: (f: Facts) => Omit<WorkCheck, "key" | "kind">;
}

/** The checks, in the order a refusal names them: the first open check that stops a step is its refusal. */
const CHECKS: readonly CheckDef[] = [
  {
    // The key stays as it was: authorizations store the keys of the items they went past.
    key: "questions_approved",
    kind: "questions_not_done",
    may: ["final_qa_start", "sign_off", "send"],
    build: (f) => {
      const { questions, done, toApprove } = f.counts;
      const notDone = questions - done;
      return {
        label: "Every question is done",
        open: !(questions > 0 && notDone === 0),
        // With no questions the sign-off has nothing to recount; Final QA cannot start, and the bid cannot go.
        stops: notDone > 0 ? ["final_qa_start", "sign_off", "send"] : ["final_qa_start", "send"],
        // D-480: done is a written answer a person approved, or a file or buyer form in its place.
        detail:
          questions === 0
            ? "No questions have been extracted yet, so there is nothing to finish."
            : notDone === 0
              ? `All ${count(questions, "question")} ${questions === 1 ? "is" : "are"} done.`
              : `${count(notDone, "question")} ${notDone === 1 ? "is" : "are"} not done yet.${toApprove > 0 ? ` ${count(toApprove, "written answer")} ${toApprove === 1 ? "is" : "are"} not approved yet.` : ""}`,
        refusal: {
          final_qa_start: `${notDoneWords(f.counts)} Final QA starts when every question is done.`,
          sign_off: `${notDone} of ${count(questions, "question")} ${notDone === 1 ? "is" : "are"} no longer done: an answer changed or a file came off during final QA. Approve or attach ${notDone === 1 ? "it" : "them"} again, then sign off.`,
        },
      };
    },
  },
  {
    // D-151: the portal's questionnaire and upload sections were read against the draft.
    key: "draft_checks",
    kind: "portal_checks",
    may: ["final_qa_start"],
    build: (f) => portalCheck(f, "draft", "final_qa_start", "The Draft checks are confirmed"),
  },
  {
    // D-151: Q&A, addenda and the portal's own limits were checked before the sign-off.
    key: "review_checks",
    kind: "portal_checks",
    may: ["sign_off"],
    build: (f) => portalCheck(f, "review", "sign_off", "The Review checks are confirmed"),
  },
  {
    key: "answers_checked",
    kind: "answers_not_checked",
    may: ["send"],
    build: (f) => {
      // The words that ship are the words the checks read. An answer approved before
      // checks were required, or whose checks never came back, is named here until someone runs them.
      const approvedNow = [...latestResponses(f.db, f.rfp_id, { approvedOnly: true })];
      const checked = checkedVersions(f.db, approvedNow.map(([, a]) => a.response_item_id));
      const unchecked = approvedNow.flatMap(([id, a]) => (checked.has(a.response_item_id) ? [] : [f.refOf(id, "an answer")]));
      return {
        label: "Every approved answer was checked as written",
        open: unchecked.length > 0,
        stops: ["send"],
        vacuous: approvedNow.length === 0,
        detail:
          approvedNow.length === 0
            ? "No answer is approved yet."
            : unchecked.length === 0
              ? "The checks read the approved version of every answer."
              : `Approved without the checks reading that version: ${refList(unchecked)}. Open each one and run the checks.`,
      };
    },
  },
  {
    // D-423 (Connor, 11-06): a best guess's blank stops the bid. A person fills it or takes it out.
    key: "no_guess_blanks",
    kind: "to_confirm",
    may: ["send"],
    build: (f) => {
      const guessBlanks = [...f.latest].flatMap(([id, a]) => {
        const n = blanksOf(a.response_text).length;
        return n ? [`${f.refOf(id, "an answer")} (${n === 1 ? "1 blank" : `${n} blanks`})`] : [];
      });
      return {
        label: "No answer has a blank to confirm",
        open: guessBlanks.length > 0,
        stops: ["send"],
        vacuous: f.latest.size === 0,
        detail: guessBlanks.length === 0 ? "Every blank to confirm is filled or removed." : `Fill or remove these blanks before the bid goes out: ${refList(guessBlanks)}.`,
      };
    },
  },
  {
    key: "final_qa",
    kind: "final_qa_not_signed_off",
    may: ["send"],
    build: (f) => {
      const qa = finalQaStatus(f.db, f.rfp_id);
      return {
        label: "Final QA is signed off",
        open: qa.state !== "signed_off",
        stops: ["send"],
        detail:
          qa.state === "signed_off"
            ? `Signed off by ${qa.signed_off_by} on ${qa.signed_off_at}.`
            : qa.state === "in_qa"
              ? `Final QA started${qa.started_by ? ` by ${qa.started_by}` : ""}. It needs a sign-off.`
              : qa.state === "ready"
                ? "Every question is done. Final QA has not started."
                : `Final QA cannot start yet. ${qa.reason}`,
      };
    },
  },
  {
    // D-151: the portal's submission instructions read and the whole package on hand, each confirmed by a person.
    key: "submit_checks",
    kind: "portal_checks",
    may: ["send"],
    build: (f) => {
      const s = stageStatus(f.db, f.rfp_id, "submit");
      return {
        label: "The Submit checks are confirmed",
        open: !s.met,
        stops: ["send"],
        detail: s.met
          ? s.checks.map((c) => (c.not_applicable ? `${c.label}: not applicable` : `${c.label}${c.by ? ` (${actorName(c.by)})` : ""}`)).join("; ") + "."
          : `Still to confirm: ${s.open.map((c) => c.label.split(":")[0].toLowerCase()).join(", ")}.`,
      };
    },
  },
  { key: "required_artifacts", kind: "buyer_forms", may: ["send"], build: requiredArtifacts },
  {
    // D-030: every mandatory requirement has to show where the response meets it.
    key: "compliance_matrix",
    kind: "mandatory_open",
    may: ["sign_off", "send"],
    build: (f) => {
      const matrix = complianceMatrix(f.db, f.rfp_id, f.now);
      const open = matrix.blocking;
      const refs = open.slice(0, 5).map((r) => r.ref).join(", ");
      return {
        label: "Every mandatory requirement is met",
        open: open.length > 0,
        stops: ["sign_off", "send"],
        detail:
          open.length === 0
            ? `All ${matrix.rows.filter((r) => r.type !== "Document").length} mandatory requirements show where the response meets them.`
            : `${open.length} mandatory ${open.length === 1 ? "requirement" : "requirements"} still open: ${refList(open.map((r) => r.ref))}.`,
        refusal: {
          sign_off: `The list of mandatory requirements has ${count(open.length, "open row")} (${refs}${open.length > 5 ? ", ..." : ""}). Close ${open.length === 1 ? "it" : "them"}, then sign off.`,
        },
      };
    },
  },
  {
    // A pursue settles the gates as Triage work; any left undecided are conditions to confirm here.
    key: "open_gates",
    kind: "gates_not_decided",
    may: ["send"],
    build: (f) => {
      const openGates = f.db
        .select({ requirement_id: requirement_gates.requirement_id })
        .from(requirement_gates)
        .where(and(eq(requirement_gates.rfp_id, f.rfp_id), eq(requirement_gates.final_disposition, "unresolved")))
        .all()
        .map((g) => f.refOf(g.requirement_id, "a requirement"));
      return {
        label: "Every gate is decided",
        open: openGates.length > 0,
        stops: ["send"],
        detail:
          openGates.length === 0
            ? "No requirement that can make TSI not eligible is left undecided."
            : `${openGates.length === 1 ? "1 requirement" : `${openGates.length} requirements`} that can make TSI not eligible ${openGates.length === 1 ? "is" : "are"} still undecided: ${refList(openGates)}. Confirm TSI meets each one, or say why not.`,
      };
    },
  },
  {
    key: "pricing_form",
    kind: "buyer_forms",
    may: ["send"],
    build: (f) => {
      const pricing = packageItemsOf(f, "pricing_form");
      return {
        label: "The pricing form is in the package",
        open: pricing.length === 0,
        stops: ["send"],
        detail: pricing.length > 0 ? pricing.map((p) => p.original_filename ?? p.normalized_display_name).join(", ") : "No package item is marked as a pricing form.",
      };
    },
  },
  {
    key: "signed_forms",
    kind: "buyer_forms",
    may: ["send"],
    build: (f) => {
      const signed = packageItemsOf(f, "submission_form");
      return {
        label: "The signed forms are in the package",
        open: signed.length === 0,
        stops: ["send"],
        detail: signed.length > 0 ? signed.map((s) => s.original_filename ?? s.normalized_display_name).join(", ") : "No package item is marked as a submission form.",
      };
    },
  },
];

/**
 * D-298: a matrix the response carries prints every row's place or approved notes, and a Comply on
 * each. Only while the RFP carries the buyer's matrix, so it is outside the list above.
 */
function printedMatrix(f: Facts): WorkCheck | null {
  const m = buyerMatrix(f.db, f.rfp_id);
  if (!m.settings.on) return null;
  const printing = m.rows.filter((r) => r.print);
  const unset = printing.filter((r) => !r.comply).length;
  const parts = [
    m.notes_open ? `${m.notes_open === 1 ? "1 row needs" : `${m.notes_open} rows need`} approved notes` : null,
    unset ? `${unset === 1 ? "1 row has" : `${unset} rows have`} no Comply` : null,
    m.stale_yes ? `${m.stale_yes === 1 ? "1 row says" : `${m.stale_yes} rows say`} Yes although ${m.stale_yes === 1 ? "its gate is not" : "their gates are not"} met` : null,
  ].filter(Boolean);
  return {
    key: "printed_matrix",
    kind: "mandatory_open",
    label: "Every row of the compliance matrix says where it is answered and what Comply says",
    open: parts.length > 0,
    stops: ["send"],
    detail: parts.length ? `${parts.join("; ")}. Notes go in the matrix only once approved.` : `All ${printing.length} included rows are answered, with Comply set.`,
    lines: [{ text: "Open the compliance matrix", href: `/rfps/${f.rfp_id}/drafting/matrix` }],
  };
}

function portalCheck(f: Facts, stage: "draft" | "review", stop: Stop, label: string): Omit<WorkCheck, "key" | "kind"> {
  const s = stageStatus(f.db, f.rfp_id, stage);
  const refused = stageRefusal(s);
  return { label, open: !s.met, stops: [stop], detail: refused ?? "Confirmed.", ...(refused ? { refusal: { [stop]: refused } } : {}) };
}

function packageItemsOf(f: Facts, document_type: string) {
  return f.db
    .select()
    .from(package_items)
    .where(and(eq(package_items.rfp_id, f.rfp_id), eq(package_items.document_type, document_type)))
    .all();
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

function requiredArtifacts(f: Facts): Omit<WorkCheck, "key" | "kind"> {
  const { db, rfp_id } = f;
  const artifacts = artifactLibraryStates(db, rfp_id, f.now);
  // D-150: only what goes in with the bid blocks (an unsorted one counts); on-award and only-if ones are named, not blocking.
  const dueNow = artifacts.filter((a) => a.timing === null || a.timing === "with_bid");
  const dueLater = artifacts.filter((a) => a.timing === "on_award" || a.timing === "only_if");
  const dueIds = new Set(dueNow.map((a) => a.required_artifact_id));
  const missing = dueNow.filter((a) => !a.provided);
  // D-021: a library file attached earlier that has since expired or been replaced doesn't count.
  const outdated = dueNow.filter((a) => a.provided && (a.attached?.state === "expired" || a.attached?.state === "replaced"));
  // D-024: a resume or bio chosen earlier doesn't count once it is replaced or its person has left.
  const staleTeam = [...personnelStates(db, rfp_id)]
    .filter(([id]) => dueIds.has(id))
    .flatMap(([, p]) => p.attached.filter((x) => x.state !== "current").map((x) => ({ f: x, kind: p.kind })));
  const laterNote = dueLater.length
    ? `Not needed with the bid: ${dueLater.map((a) => (a.timing === "on_award" ? `${a.name} (on award)` : `${a.name} (${onlyWhen(a.condition)})`)).join(", ")}.`
    : "";
  // S-01: nothing extracted is not the same as nothing required. A person has to say so.
  const noneConfirmed = artifacts.length === 0 ? noArtifactsConfirmation(db, rfp_id) : undefined;
  const ok = artifacts.length === 0 ? noneConfirmed !== undefined : missing.length === 0 && outdated.length === 0 && staleTeam.length === 0;
  return {
    label: "Forms and exhibits are provided",
    open: !ok,
    stops: ["send"],
    unchecked: artifacts.length === 0 && !noneConfirmed,
    confirmed: noneConfirmed ? { by: noneConfirmed.actor_id, at: noneConfirmed.event_at, note: noneConfirmed.reason } : undefined,
    detail:
      artifacts.length === 0
        ? noneConfirmed
          ? `${actorName(noneConfirmed.actor_id)} checked the solicitation: none are required.${noneConfirmed.reason ? ` ${noneConfirmed.reason}` : ""}`
          : "When Signet read the RFP, it found no forms or exhibits. It may have missed them. Check the solicitation and confirm none are required."
        : [
            missing.length ? `Still missing: ${missing.map((a) => a.name).join(", ")}.` : "",
            outdated.length
              ? `Attached file out of date: ${outdated.map((a) => `${a.attached!.title} (${a.attached!.state === "expired" ? `expired ${a.attached!.valid_through}` : "replaced by a newer version"})`).join(", ")}.`
              : "",
            staleTeam.length
              ? `Choose the team again: ${staleTeam.map(({ f: x, kind }) => (x.state === "left" ? `${x.person} has left` : `${x.person}'s ${kind} was replaced`)).join(", ")}.`
              : "",
            missing.length || outdated.length || staleTeam.length ? "" : dueNow.length ? `All ${dueNow.length} due with the bid are provided.` : "None are due with the bid.",
            laterNote,
            // D-419: marked provided, going as a separate file, with no file the .zip can carry.
            ...(() => {
              const loose = appendixLines(db, rfp_id).filter((l) => l.required_artifact_id && l.place === "upload" && !l.file && artifacts.some((a) => a.required_artifact_id === l.required_artifact_id && a.provided));
              return loose.length ? [`Not in the .zip yet: ${loose.map((l) => l.title).join(", ")}. Choose ${loose.length === 1 ? "its file" : "each one's file"} on Plan.`] : [];
            })(),
          ]
            .filter(Boolean)
            .join(" "),
  };
}

/**
 * Every check on one RFP, met or open, in refusal order. With `stop`, only the checks that can hold
 * that step back are read, so a refusal costs only its own checks.
 */
export function workChecks(db: Db, rfp_id: string, opts: { now?: Date; stop?: Stop } = {}): WorkCheck[] {
  const f = new Facts(db, rfp_id, opts.now ?? new Date());
  const checks = CHECKS.filter((c) => !opts.stop || c.may.includes(opts.stop)).map((c): WorkCheck => ({ key: c.key, kind: c.kind, ...c.build(f) }));
  const printed = !opts.stop || opts.stop === "send" ? printedMatrix(f) : null;
  return printed ? [...checks, printed] : checks;
}

/** The open checks: the work left on this RFP before it can go. */
export const openWork = (checks: readonly WorkCheck[]): WorkCheck[] => checks.filter((c) => c.open);

/** Whether this check holds back this step now. */
export const stopsStep = (c: WorkCheck, stop: Stop): boolean => c.open && c.stops.includes(stop);

/** Why a step cannot happen yet, in the words of the first open check that stops it, or null when nothing does. */
export function refusalFor(db: Db, rfp_id: string, stop: Stop, now?: Date): string | null {
  const f = new Facts(db, rfp_id, now ?? new Date());
  // One check at a time, so a refusal stops reading at the first check that refuses.
  for (const def of CHECKS) {
    if (!def.may.includes(stop)) continue;
    const c: WorkCheck = { key: def.key, kind: def.kind, ...def.build(f) };
    if (stopsStep(c, stop)) return c.refusal?.[stop] ?? c.detail;
  }
  const printed = stop === "send" ? printedMatrix(f) : null;
  return printed && stopsStep(printed, stop) ? printed.detail : null;
}
