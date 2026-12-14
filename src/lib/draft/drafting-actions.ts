import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import type { Db } from "@/lib/domain/db";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { plainError } from "@/lib/ai-gateway/plain-error";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { decideProposed, pageDecision } from "@/lib/changes/proposed";
import { chargedToStarter } from "@/lib/domain/charge";
import { currentResponse } from "@/lib/domain/latest-version";
import { proposed_changes, response_items } from "@/lib/domain/schema";
import { resolveThread } from "@/lib/comments/comments";
import { threadsOnChange } from "@/lib/comments/on-change";
import { touchedFacts } from "@/lib/facts/fact-home";
import { touchedEntries } from "@/lib/library/change-home";
import { approveResponse, restoreVersion } from "@/lib/review/states";
import { checkedVersions } from "@/lib/governance/run";
import { actorName } from "@/lib/shell/people";
import { approveCleanAnswers, cleanAnswerIds, cleanInSection } from "@/lib/write/clean-approve";
import { startFromLastTime } from "@/lib/write/last-time";
import { copySameAnswer, unlinkSameQuestion } from "@/lib/write/reworded";
import { stopDraftingAs, stoppedLine } from "./batch";
import { putBackPreview, putBackRun, takeBackPreview, takeBackRun } from "./take-back";
import { putBackRedrafted, redraftBackPreview } from "./redraft";
import { NOTHING_TO_REDRAFT, redraftLine, redraftPreview, startRedraft } from "./redraft-run";
import { draftingRefusal } from "./draft";
import { refuse } from "@/lib/actions/refusal";
import { checkAnswer, checkInBackground, isChecking } from "./check-answer";
import { startConsistency } from "./consistency";
import { draftResponse } from "./draft";
import { applyDraftingNotes, setDraftingNotes } from "./notes";
import { setDraftingSpeed } from "./speed";
import { DRAFTING_SPEED } from "@/lib/domain/enums";
import { personNote, revisedFrom, revisionNotes } from "./revise";
import * as P from "./drafting-previews";
import { mayGiveWord, recordWord, settleWords } from "@/lib/write/writer-word";

/**
 * Drafting, defined once. The Draft page's buttons, Today's Run checks and
 * the Changes pages serve these through `serverAction` in `app/rfps/[rfp_id]/drafting/*actions.ts`;
 * Ask and outside agents run the same definitions. A draft, a restore and a copy write the
 * question's next version, which Undo this turn withdraws while nobody has touched it since
 * (`lib/draft/draft-undo.ts`); the checks that read each new version are the person's (D-182), so
 * Undo waits for them. Approving the clean answers is a person's claim (confirm), and writing a
 * revision straight into a version, or deciding a proposed change, stays on the page (line).
 */
type Said = { ok: boolean; message: string };

// What each field is, and where its id is found: the words Ask's tools carry.
const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The question's id, from the RFP's Draft page (sections[].questions[].requirement_id).");
const version = z.number().int().positive().nullish().describe("The answer's version, from the open answer on the Draft page, or null for its newest.");
/** The RFP's pages and Today, which lists the answers waiting on someone. */
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a run starts. */
/** The open threads on the words a pending answer change rewrites, as it would be saved. */
function settledThreads(db: Db, change_id: string, edited_text: string | undefined): string[] {
  const c = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, change_id)).get();
  if (!c || c.decision !== "pending" || c.target_type !== "response_item") return [];
  return threadsOnChange(db, c.target_id, c.base_text, edited_text ?? c.edited_text ?? c.proposed_text);
}

const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

export const DRAFTING_ACTIONS = {
  /** Draft one answer. The checks then read every claim back in the background, charged to the person. */
  answer_draft: defineAction({
    name: "answer_draft",
    title: "Draft an answer",
    describe: "Drafts one question's answer from the library as its next version, charged to the person; more than one question goes through draft_all, in one run.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id }),
    preview: (i, { db, principal }) => P.draftPreview(db, i, principal),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const q = P.questionOf(db, i.rfp_id, i.requirement_id);
      if (!q) return { ok: false, message: P.NO_QUESTION };
      // The page's own Redraft is the person's call on any answer; Ask and agents leave settled or sent-back words alone (hold 6).
      const held = principal.via === "button" ? null : P.draftHeld(db, q, currentResponse(db, q.requirement_id));
      if (held) return { ok: false, message: held };
      const g = await gatewayOf(gateway);
      try {
        const drafted = await draftResponse(db, g, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, correlation_id: `draft-${i.requirement_id}-${Date.now()}` });
        if (drafted.status !== "ok" || !drafted.response_item) return { ok: false, message: drafted.reason ?? "No draft." };
        checkInBackground(db, g, drafted.response_item.response_item_id, chargedToStarter(principal.actor_id));
        return { ok: true, message: `Drafted version ${drafted.response_item.version}. The checks are reading each sentence against its sources now.` };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),

  /** Ends the drafting run after the draft in progress. What it drafted stays, and the stop is on the record with the run. */
  draft_all_stop: defineAction({
    name: "draft_all_stop",
    title: "Stop drafting",
    describe: "Stops the RFP's drafting run after the draft in progress; the drafts so far stay.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.stopPreview(db, i),
    lasting: "The questions the run had not reached stay without a draft until someone drafts them.",
    run: (i, { db, principal }): Said => {
      const stopped = stopDraftingAs(db, i.rfp_id, { actor_type: principal.via === "mcp" ? "integration" : "user", actor_id: principal.actor_id, via: principal.via });
      return stopped ? { ok: true, message: stoppedLine(stopped) } : { ok: false, message: "No drafting run is going." };
    },
  }),

  /**
   * D-506 step 2: Take back this run. First drafts start with no press, so the person can take a whole run back: every
   * draft and expert question it wrote that nobody changed since, and every best guess still waiting. Undo this turn does
   * not reverse it, so Ask puts it on a card, and only a person's press withdraws the run. Put back the first drafts
   * (D-506b) brings it back: nothing is final until the RFP is sent.
   */
  take_back_first_drafts: defineAction({
    name: "take_back_first_drafts",
    title: "Take back the first drafts",
    describe: "Withdraws the drafts, expert questions and waiting best guesses the RFP's newest first-drafts run wrote, where nobody changed them since.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "put_back_first_drafts" },
    input: z.object({ rfp_id }),
    preview: (i, { db }) => {
      const run = takeBackPreview(db, i.rfp_id);
      if (!run.ok) return refuse("invalid_input", run.message);
      const n = run.changes.size + run.guesses;
      return { says: `Take back ${n} ${n === 1 ? "change" : "changes"} from the first drafts`, shows: { changes: run.changes.size, best_guesses: run.guesses }, versions: { [`first-drafts:${i.rfp_id}`]: run.correlation_id } };
    },
    lasting: "Each question goes back to empty or to its version before the draft, and a draft or guess someone changed stays.",
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = takeBackRun(db, principal, i);
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * D-506b: Put back the first drafts. What Take back withdrew comes back as it was, with no model run: each draft with its
   * sources, and each best guess waiting for a person again. One whose question was answered since stays out.
   */
  put_back_first_drafts: defineAction({
    name: "put_back_first_drafts",
    title: "Put back the first drafts",
    describe: "Brings back the drafts and best guesses that Take back the first drafts withdrew, where the question has no answer since.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "take_back_first_drafts" },
    input: z.object({ rfp_id }),
    preview: (i, { db }) => {
      const run = putBackPreview(db, i.rfp_id);
      if (!run.ok) return refuse("invalid_input", run.message);
      const n = run.drafts + run.guesses;
      return { says: `Put back ${n} ${n === 1 ? "change" : "changes"} from the first drafts`, shows: { drafts: run.drafts, best_guesses: run.guesses }, versions: { [`first-drafts:${i.rfp_id}`]: run.correlation_id } };
    },
    lasting: "Each draft and best guess is back as it was before the take back, and first drafts may start again.",
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = putBackRun(db, principal, i);
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * D-595: Redraft untouched answers. Each answer only the older drafter wrote, that nobody has changed, and each question
   * it declined, is drafted again by the current drafter in one run under the first-draft budget. Undo this turn does not
   * reverse a background run, so its way back is Undo the redraft, which puts the old versions and best guesses back.
   */
  redraft_untouched_answers: defineAction({
    name: "redraft_untouched_answers",
    title: "Redraft untouched answers",
    describe: "Drafts again, under the first-draft budget, each answer or decline from the older drafter that nobody has changed.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "undo_redraft" },
    input: z.object({ rfp_id }),
    preview: async (i, { db }) => {
      const refusal = draftingRefusal(db, i.rfp_id);
      if (refusal) return refuse("invalid_input", refusal);
      const p = await redraftPreview(db, i.rfp_id);
      if (!p.count) return refuse("invalid_input", NOTHING_TO_REDRAFT);
      if (!p.fits) return refuse("invalid_input", "The first-draft budget for this RFP is used.");
      return { says: redraftLine(p), shows: { answers: p.fits, not_covered: p.count - p.fits, estimated_usd: p.estimated_usd }, versions: { [`redraft:${i.rfp_id}`]: `${p.count}:${p.fits}` } };
    },
    lasting: "Each redrafted answer is a new draft; the old versions are kept, and Undo the redraft puts them back while nobody has changed the new one.",
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }) => {
      const refusal = draftingRefusal(db, i.rfp_id);
      if (refusal) return { ok: false, message: refusal };
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      const r = await startRedraft(db, g, principal, i.rfp_id);
      return r.ok ? { ok: true, message: r.message, job_id: r.job_id } : { ok: false, message: r.message };
    },
  }),

  /** D-595: Undo the redraft. The newest redraft's new versions nobody has changed are withdrawn, and the old ones come back. */
  undo_redraft: defineAction({
    name: "undo_redraft",
    title: "Undo the redraft",
    describe: "Puts back the answers and best guesses the newest Redraft untouched answers replaced, where nobody has changed the new draft since.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "redraft_untouched_answers" },
    input: z.object({ rfp_id }),
    preview: (i, { db }) => {
      const p = redraftBackPreview(db, i.rfp_id);
      if (!p.ok) return refuse("invalid_input", p.message);
      return { says: `Put back ${p.back} ${p.back === 1 ? "answer" : "answers"} as they were before the redraft`, shows: { answers: p.back, kept: p.kept }, versions: { [`redraft:${i.rfp_id}`]: p.correlation_id } };
    },
    lasting: "Each answer is back as it was before the redraft; one someone changed since stays as it is.",
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = putBackRedrafted(db, principal, i.rfp_id);
      return { ok: r.ok, message: r.message };
    },
  }),

  /** D-025: matched questions start from what was sent to this client last time. No model call; the checks after are the person's. */
  answer_reuse_last_time: defineAction({
    name: "answer_reuse_last_time",
    title: "Start from last time",
    describe: "Starts each question that matches the client's last bid, sent or cancelled before it went out, from its sent or approved answer, as a draft to check.",
    class: "show",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.reusePreview(db, i),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const before = new Set(db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, i.rfp_id)).all().map((r) => r.id));
      const result = startFromLastTime(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id });
      // Answers carried over from last time are new versions here, so they are checked like any other.
      const g = await gatewayOf(gateway);
      for (const { id } of db.select({ id: response_items.response_item_id }).from(response_items).where(eq(response_items.rfp_id, i.rfp_id)).all()) {
        if (!before.has(id)) checkInBackground(db, g, id, chargedToStarter(principal.actor_id));
      }
      return result;
    },
  }),

  /**
   * Approves every clean answer, each on its own record; re-read at the moment of approval. A person's claim (rule 12).
   * On Ask's always-human card the person may leave any of them out (`leave_out`); the page's button approves all.
   */
  answer_approve_clean: defineAction({
    name: "answer_approve_clean",
    title: "Approve the clean answers",
    describe: "Approves every answer whose checks are green and that nothing asks a person about, each as a separate record under the person's name.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "answer_send_back" },
    input: z.object({
      rfp_id,
      section_id: z.string().min(1).nullish().describe("D-530: one section's clean answers only, from the RFP's Document page; null for every section."),
      leave_out: z.array(z.string()).default([]).describe("The answers the person left out, which only they choose."),
    }),
    person: [{ name: "leave_out", label: "Answers to leave out", kind: "leave_out" }],
    preview: (i, { db }) => P.approveCleanPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const clean = i.section_id ? cleanInSection(db, i.rfp_id, i.section_id) : cleanAnswerIds(db, i.rfp_id);
      if (!clean.length) return { ok: false, message: i.section_id ? "No answer in this section is clean right now. Each needs a read." : "No answer is clean right now. Each needs a read." };
      const ids = clean.filter((id) => !i.leave_out.includes(id));
      if (!ids.length) return { ok: false, message: "Every clean answer is left out, so nothing was approved." };
      const { approved } = approveCleanAnswers(db, i.rfp_id, principal.actor_id, ids, i.section_id ?? undefined);
      return approved
        ? { ok: true, message: `Approved ${approved} clean ${approved === 1 ? "answer" : "answers"} as ${actorName(principal.actor_id)}, each as a separate record.` }
        : { ok: false, message: "None could be approved. Open them one at a time." };
    },
  }),

  /**
   * D-115. Revise with a note: the next version of the answer as it stands, changing what the notes
   * on it ask and what the writer typed. It writes model words straight into a version, so it stays
   * the page's; Ask proposes a revision instead (`answer_revise`).
   */
  answer_revise_version: defineAction({
    name: "answer_revise_version",
    title: "Revise an answer straight into its next version",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, note: z.string() }),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said & { response_item_id?: string }> => {
      if (!P.questionOf(db, i.rfp_id, i.requirement_id)) return { ok: false, message: P.NO_QUESTION };
      const typed = personNote(i.note, principal.actor_id);
      const notes = [...revisionNotes(db, i.requirement_id), ...(typed ? [typed] : [])];
      if (!notes.length) return { ok: false, message: "Say what to change. Nothing on this answer asks for a change yet." };
      const g = await gatewayOf(gateway);
      // D-591: what the writer typed is their word, a source for this revision, kept only if the new version cites it.
      const recorded = typed && mayGiveWord(principal) ? recordWord(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, actor_id: principal.actor_id, words: i.note, via: "page" }) : null;
      let cited: readonly string[] = [];
      try {
        const drafted = await draftResponse(db, g, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, correlation_id: `revise-${i.requirement_id}-${Date.now()}`, revise: { notes, ...(recorded ? { words: [recorded] } : {}) } });
        if (drafted.status !== "ok" || !drafted.response_item) return { ok: false, message: drafted.reason ?? "No revision." };
        cited = drafted.response_item.source_content_item_ids;
        checkInBackground(db, g, drafted.response_item.response_item_id, chargedToStarter(principal.actor_id));
        return { ok: true, message: `Revised into version ${drafted.response_item.version}. The checks are reading it now; Undo puts the previous words back.`, response_item_id: drafted.response_item.response_item_id };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      } finally {
        settleWords(db, { recorded, carried: [], cited, proposed_change_id: null });
      }
    },
  }),

  /** D-115. Undo a revision: the version it revised comes back as the next version. */
  answer_restore_version: defineAction({
    name: "answer_restore_version",
    title: "Bring back the words before a revision",
    describe: "Brings back the words a revision replaced, as the answer's next version; the revision stays in its history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, version: version.describe("The revised version to take back, from the open answer on the Draft page (its version, when it shows revised_from), or null for the newest.") }),
    preview: (i, { db }) => P.restorePreview(db, i),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const found = P.versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      const from = revisedFrom(db, found.a.response_item_id);
      if (!from) return { ok: false, message: "This version is not a revision." };
      const older = db.select().from(response_items).where(and(eq(response_items.requirement_id, found.q.requirement_id), eq(response_items.version, from.from_version))).get();
      if (!older) return { ok: false, message: `Version ${from.from_version} is gone.` };
      try {
        const r = restoreVersion(db, { response_item_id: older.response_item_id, actor_id: principal.actor_id });
        if (!r.ok) return { ok: false, message: r.error };
        checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
        return { ok: true, message: `Version ${from.from_version}'s words are back, as version ${r.response_item.version}.` };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),

  /** D-124. This question's next version from the answer to the question it repeats. No model call. */
  answer_copy_same: defineAction({
    name: "answer_copy_same",
    title: "Use the same answer",
    describe: "Writes the question's next version from the answer to the question it repeats in other words; it is checked and approved separately.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, open: z.number().int().nullish().describe("The version the person has open, so a newer one refuses, or null when none is open.") }),
    preview: (i, { db }) => P.copyPreview(db, i),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = copySameAnswer(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, actor_id: principal.actor_id, ...(i.open != null ? { open: i.open } : {}) });
      if (r.response_item) checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: r.ok, message: r.message };
    },
  }),

  /** D-124. "Not the same": the question leaves its group for good. */
  requirement_unlink_same: defineAction({
    name: "requirement_unlink_same",
    title: "Not the same question",
    describe: "Takes a question out of the group of questions that repeat it in other words, so each keeps its own answer.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id }),
    preview: (i, { db }) => P.unlinkPreview(db, i),
    lasting: "The question stays unlinked for good, so the same answer is not offered for it again.",
    run: (i, { db, principal }): Said => unlinkSameQuestion(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-178. The RFP's drafting notes: new drafts and revisions follow them. Undo this turn puts the words before back. */
  drafting_notes_save: defineAction({
    name: "drafting_notes_save",
    title: "Save the drafting notes",
    describe: "Saves the RFP's drafting notes, the words every new draft and revision follows; empty notes clear them.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, notes: z.string().describe("The whole notes as they should read, or an empty string to clear them.") }),
    preview: (i, { db }) => P.notesPreview(db, i),
    run: (i, { db, principal }): Said => setDraftingNotes(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-515. The RFP's drafting speed: Standard or Full. New drafts and revisions follow it. Undo this turn puts the speed before back. */
  drafting_speed_set: defineAction({
    name: "drafting_speed_set",
    title: "Set the drafting speed",
    describe: "Sets how fully new drafts on the RFP answer, standard (short and direct) or full (every part in depth), and leaves answers already drafted as they are.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, speed: z.enum(DRAFTING_SPEED).describe("standard for short, direct answers; full for every part answered in depth.") }),
    preview: (i, { db }) => P.speedPreview(db, i),
    run: (i, { db, principal }): Said => setDraftingSpeed(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-178. The consistency pass: every drafted answer read together, edits proposed. Approved answers are read, never edited. */
  drafting_check_consistency: defineAction({
    name: "drafting_check_consistency",
    title: "Make answers agree",
    describe: "Reads every drafted answer together in a background run charged to the person and proposes edits where they disagree, each waiting for review.",
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.consistencyPreview(db, i),
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      return startConsistency(db, await gatewayOf(gateway), { rfp_id: i.rfp_id, actor_id: principal.actor_id });
    },
  }),

  /** D-178. Brings the drafted answers in line with the notes, each as a change to review. Approved answers are left alone. */
  drafting_notes_apply: defineAction({
    name: "drafting_notes_apply",
    title: "Apply the drafting notes",
    describe: "Brings the drafted answers in line with the drafting notes in a background run charged to the person, each as a change waiting for review.",
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.applyNotesPreview(db, i),
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      return applyDraftingNotes(db, await gatewayOf(gateway), { rfp_id: i.rfp_id, actor_id: principal.actor_id });
    },
  }),

  /**
   * Accept or reject one proposed change on this RFP, from Word, the drafting notes or the consistency pass. Accepting writes the next version.
   * Writer view W2: an accepted answer change also names the library entries whose words it changed, for "Where should the change live?".
   * The person's side of every proposal (D-178): in the conversation it is the proposal's own buttons.
   */
  change_decide: defineAction({
    name: "change_decide",
    title: "Decide a proposed change",
    class: "line",
    who: "writer",
    undo: "none",
    // The page's fields are picked one by one (`pageDecision`), so nothing else a request carries reaches the record.
    input: z.object({ rfp_id, change_id: z.string(), decision: z.string(), edited_text: z.unknown().optional().describe("The words as the person edited them, or null for the proposal as written."), seen_version: z.unknown().optional().describe("The version the person saw the proposal against, or null when not known."), resolve: z.unknown().optional().describe("True to also resolve the open comment threads on the words the change rewrites, or null to leave them.") }),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }) => {
      const input = pageDecision(i);
      // D-204: "Accept and resolve", one press. The threads it settles are read before the words move.
      const settles = i.resolve === true && input?.decision === "accepted" && principal.via !== "ask" ? settledThreads(db, input.change_id, input.edited_text) : [];
      if (!input) return { ok: false, message: "A change is accepted or rejected." };
      const result = decideProposed(db, { ...input, rfp_id: i.rfp_id, actor_id: principal.actor_id });
      if (!(result.ok && result.version && result.target.target_type === "response_item")) return { ok: result.ok, message: result.message };
      const resolved = settles.filter((thread_id) => resolveThread(db, principal, { rfp_id: i.rfp_id, thread_id }).ok).length;
      const message = resolved ? `${result.message} Resolved ${resolved === 1 ? "the comment on its words" : `${resolved} comments`}.` : result.message;
      // An accepted answer is a new version: the checks read it, as after any edit.
      const latest = currentResponse(db, result.target.target_id);
      if (latest) checkInBackground(db, await gatewayOf(gateway), latest.response_item_id);
      const touched = touchedEntries(db, input.change_id);
      const facts = touchedFacts(db, input.change_id);
      return { ok: result.ok, message, ...(touched.length ? { touched } : {}), ...(facts.length ? { facts } : {}) };
    },
  }),

  /**
   * D-250: "Accept and approve", one press, for a change to an answer that was approved (an edited Word copy, say), so
   * approved words aren't approved twice. It accepts the change, waits while the checks read the new version, and approves
   * it under the person's name only where Approve would: never over a blocked claim, and not over a contradicted one,
   * which needs the person's reason on Review. Whatever stops the approval, the change stays accepted.
   */
  change_accept_approve: defineAction({
    name: "change_accept_approve",
    title: "Accept a change and approve it",
    describe: "Accepts one proposed change to an approved answer and approves the new version under the person's name once the checks pass.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "answer_send_back" },
    input: z.object({ rfp_id, change_id: z.string().min(1).describe("The proposed change's id, from the changes page."), seen_version: z.number().int().nonnegative().nullish().describe("The version the person saw the proposal against, or null when not known.") }),
    // The press is the person's approval; the card asks nothing more, as a contradicted claim sends it to Review for the reason.
    person: [],
    preview: (i, { db }) => P.acceptApprovePreview(db, i),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }) => {
      // A page's press reads the same refusals as the card: only a pending change to an approved answer.
      const held = P.acceptApprovePreview(db, i);
      if (!("says" in held)) return { ok: false, message: held.message };
      const result = decideProposed(db, { change_id: i.change_id, decision: "accepted", ...(i.seen_version != null ? { seen_version: i.seen_version } : {}), rfp_id: i.rfp_id, actor_id: principal.actor_id });
      if (!(result.ok && result.version && result.target.target_type === "response_item")) return { ok: result.ok, message: result.message };
      // Writer view W2: where the change lives in the library is asked here as after a plain Accept.
      const touched = touchedEntries(db, i.change_id);
      const facts = touchedFacts(db, i.change_id);
      const said = (message: string) => ({ ok: true, message, ...(touched.length ? { touched } : {}), ...(facts.length ? { facts } : {}) });
      const latest = currentResponse(db, result.target.target_id);
      if (!latest) return said(result.message);
      // The checks read the new words before anything is approved; the press waits for them.
      try {
        await checkAnswer(db, await gatewayOf(gateway), latest.response_item_id, principal.correlation_id);
      } catch (err) {
        checkInBackground(db, await gatewayOf(gateway), latest.response_item_id);
        return said(`Accepted as version ${latest.version}. The checks did not finish (${plainError(err)}), so approve it on Review once they have.`);
      }
      const checked = currentResponse(db, result.target.target_id);
      if (!checked || checked.response_item_id !== latest.response_item_id) return said(`Accepted as version ${latest.version}. A newer version was saved since, so approve that one on Review.`);
      if (!checkedVersions(db, [checked.response_item_id]).has(checked.response_item_id)) return said(`Accepted as version ${checked.version}. The checks have not finished reading it, so approve it on Review once they have.`);
      if (checked.governance_flags.some((f) => f.verdict === "red")) return said(`Accepted as version ${checked.version}. A check found a statement in it that may not be correct, so approve it on Review once you have read it.`);
      const r = approveResponse(db, { response_item_id: checked.response_item_id, actor_id: principal.actor_id });
      return said(r.ok ? `Accepted and approved version ${checked.version}.` : `Accepted as version ${checked.version}, not approved: ${r.error}`);
    },
  }),

  /** Every check over one version: each sentence against its sources, then the governance checks, charged to the person. */
  answer_run_checks: defineAction({
    name: "answer_run_checks",
    title: "Run the checks",
    describe: "Reads one answer version's sentences against its sources, then its numbers, certifications and promises, in the background, charged to the person.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, version }),
    preview: (i, { db }) => P.checksPreview(db, i),
    lasting: "The checks' reads are charged to you, and their flags replace the version's earlier ones.",
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const found = P.versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      try {
        if (isChecking(db, found.a.response_item_id)) return { ok: true, message: "The checks are already reading this version." };
        checkInBackground(db, await gatewayOf(gateway), found.a.response_item_id, chargedToStarter(principal.actor_id));
        return { ok: true, message: "Checking each sentence against its sources, then the numbers and promises." };
      } catch (err) {
        return { ok: false, message: plainError(err) };
      }
    },
  }),
};
