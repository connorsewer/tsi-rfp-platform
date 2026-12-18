import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { rfpShortName } from "@/lib/rfp/short-name";
import type { Act, ActKind } from "@/lib/today/acts";
import { hiddenPractice } from "@/lib/tour/practice-scope";

/**
 * The ghost next move in Ask's composer, one sentence the person can take with Tab. It comes
 * from this person's open acts on the page's RFP (Today's own list), never from a model. Each sentence is the app's, says "this RFP", and asks Ask
 * to read; on Today the RFP's name takes the place of "this RFP". The acts on the always-human list,
 * and those only a person takes on their page, have none.
 */
export const NEXT_MOVE = {
  assign_owner: "Who could own this RFP?",
  confirm_fields: "Which fields on this RFP still need confirming?",
  draft_assigned: "Which sections of this RFP are mine to draft?",
  section_returned: "What came back on my sections of this RFP?",
  addendum_review: "What did the latest addendum change on this RFP?",
  send_buyer_questions: "Which buyer questions on this RFP are ready to send?",
  start_final_qa: "What is left before final QA on this RFP?",
  waiting_sme: "Which expert questions on this RFP are still waiting?",
  waiting_buyer: "What are we waiting on the buyer for on this RFP?",
} as const satisfies Partial<Record<ActKind, string>>;

/**
 * The kinds with no ghost, each with its reason. The type takes every kind NEXT_MOVE leaves out, so a
 * new kind of act doesn't compile until it is placed in one list or the other.
 */
export const NO_NEXT_MOVE: Readonly<Record<Exclude<ActKind, keyof typeof NEXT_MOVE>, string>> = {
  decide_gates: "always-human: a gate is a person's call",
  open_line: "open work's own line: its words say what is open and its press opens the page (D-481)",
  remind_expert: "across RFPs, not this RFP: Ask gives the reminder through expert_reminder_copy",
  remind_department: "across RFPs, not this RFP: Ask gives the reminder through department_reminder_copy",
  waiting_department: "waiting on a department: its page lists what is with it",
  comment_for_you: "a person's own words: the reply to a comment is theirs to write",
  record_decision: "always-human: whether to pursue",
  assign_tier: "always-human: tier assignment",
  approve_plan: "always-human: approving",
  review_section: "always-human: approving an answer",
  review_answers: "always-human: approving an answer",
  recheck_override: "always-human: overriding a check",
  approve_dispatch: "always-human: approving",
  attest_package: "always-human: attesting",
  sign_off_final_qa: "always-human: signing off",
  authorize_submission: "always-human: authorizing submission",
  record_receipt: "always-human: recording the outcome",
  add_final: "a person adds the file that went out: only they have it",
  confirm_sent: "always-human: recording the outcome",
  record_outcome: "always-human: recording the outcome",
  crm_create: "a CRM write waits for its own preview and press",
  crm_match: "a CRM link is a person's call",
  agent_request: "an agent's ask for an always-human act",
  classify_intake: "not on an RFP",
  routed_intake: "not on an RFP",
  library_review: "not on an RFP; trust is always-human",
  recheck_library: "not on an RFP",
  source_changed: "not on an RFP",
  expert_verdicts: "not on an RFP",
  renew_documents: "not on an RFP",
  directory_gaps: "not on an RFP",
  check_freshness: "not on an RFP",
  background_stalled: "not on an RFP",
  sign_in_locked: "not on an RFP",
  feedback_answered: "not on an RFP: the answer is read on My feedback",
  pre_bid_meeting: "a reminder: the meeting is attended outside the app",
  buyer_answers_posted: "a reminder: the answers come in as a file a person adds",
};

type ActAt = Pick<Act, "kind" | "rfpId">;

const MOVES: Partial<Record<ActKind, string>> = NEXT_MOVE;

/** Each RFP's short name, as Today's rows say it, by id. An RFP missing from it is one the person can't see. */
export type RfpNames = ReadonlyMap<string, string>;

/**
 * The names behind the acts that have a sentence, in one read. A practice RFP is its person's own
 * (D-132, `hiddenRfp`'s rule): someone else's, or a retired one, has no name, so no sentence names it.
 */
export function rfpNames(db: Db, acts: readonly ActAt[], actor_id: string): RfpNames {
  const ids = [...new Set(acts.flatMap((a) => (a.rfpId && MOVES[a.kind] ? [a.rfpId] : [])))];
  if (!ids.length) return new Map();
  const hidden = hiddenPractice(db, actor_id);
  const rows = db.select().from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, ids)).all();
  return new Map(rows.filter((r) => !hidden.has(r.rfp_id)).map((r) => [r.rfp_id, rfpShortName(r)] as const));
}

/** An act's sentence with its RFP's name in place of "this RFP", or null when it has none to say. */
function named(act: ActAt, names: RfpNames): string | null {
  const sentence = MOVES[act.kind];
  const name = act.rfpId ? names.get(act.rfpId) : undefined;
  return sentence && name ? sentence.replace("this RFP", name) : null;
}

/** Today's ghost act: the first of the person's acts, in Today's order, with a sentence that names its RFP. */
const ghostAct = (acts: readonly ActAt[], names: RfpNames): ActAt | undefined => acts.find((a) => named(a, names));

/**
 * The ghost. On an RFP's page, the first of the person's open acts on it that has one, in Today's
 * order. On Today, with no RFP in the address, `names` is given and it is the first across their
 * RFPs, naming its RFP. Anywhere else, nothing.
 */
export function nextMove(acts: readonly ActAt[], rfp_id: string | null, names?: RfpNames): string | null {
  if (!rfp_id) {
    if (!names) return null;
    const act = ghostAct(acts, names);
    return act ? named(act, names) : null;
  }
  const act = acts.find((a) => a.rfpId === rfp_id && MOVES[a.kind]);
  return act ? (MOVES[act.kind] ?? null) : null;
}

/**
 * Ask's empty state off an RFP: the app's own three. ask-panel.tsx says the same in its `Empty`
 * (next-move.test.ts keeps the two equal); Today's suggestions fill from them.
 */
export const appMoves = (viewer: boolean): string[] => ["What needs me today?", "Which RFPs are due next?", viewer ? "How have we answered SOC 2 questions before?" : "What is waiting on my review?"];

export const TODAY_MOVES = 3;

/**
 * Ask's suggestions on Today: questions about the person's open acts, in Today's order, each naming
 * its RFP, one per kind of act. The ghost already says the first act's sentence, so the chips start
 * after it and leave its kind out: no sentence shows twice on the screen (rule 6). Another RFP than
 * those already named comes first, so the chips don't all name one bid. Fewer than three, and `fill`
 * (the app's own) gives the rest. Nothing comes from a model, and an always-human act has no sentence.
 */
export function todayMoves(acts: readonly ActAt[], names: RfpNames, fill: readonly string[]): string[] {
  const ghost = ghostAct(acts, names);
  const kinds = new Set<ActKind>(ghost ? [ghost.kind] : []);
  const rfps = new Set<string | null>(ghost ? [ghost.rfpId] : []);
  const moves: string[] = [];
  for (const anotherRfp of [true, false]) {
    for (const act of acts) {
      if (moves.length === TODAY_MOVES) break;
      if (act === ghost || kinds.has(act.kind) || (anotherRfp && rfps.has(act.rfpId))) continue;
      const sentence = named(act, names);
      if (!sentence) continue;
      kinds.add(act.kind);
      rfps.add(act.rfpId);
      moves.push(sentence);
    }
  }
  for (const f of fill) if (moves.length < TODAY_MOVES && !moves.includes(f)) moves.push(f);
  return moves;
}
