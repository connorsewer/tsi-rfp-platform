import { z } from "zod";
import { rowName } from "@/lib/extract/row-name";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { currentResponse, nextVersionNumber, type SavedFirst } from "@/lib/domain/latest-version";
import { savedFirstView, type SavedFirstView } from "./saved-first";
import { checkInBackground, isChecking } from "@/lib/draft/check-answer";
import { answerVersion, NO_QUESTION, versionOf } from "@/lib/draft/drafting-previews";
import { checkedVersions } from "@/lib/governance/run";
import { CHECKS_NOT_READ } from "./approved";
import { actorName } from "@/lib/shell/people";
import { people, accounts } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { AT_END, addWordsPlan, addWordsPreview } from "@/lib/write/answer-add-words";
import { approveRefusal, approveResponse, blockedClaimsOn, approveWithoutExpert, editResponse, openSentAsks, restoreVersion, sendBack, writeResponse } from "./states";
import { reasonOrNone } from "@/lib/domain/reasons";
import { sameFields } from "@/lib/write/field-values";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * An answer's own acts on Answers and Today, defined once. The
 * pages' buttons serve these through `serverAction` in `app/rfps/[rfp_id]/review/actions.ts`, which
 * turns the version a button shows into its question and version. Ask brings an earlier version's
 * words back itself, and Undo this turn withdraws them (`withdrawRestored`); it puts sending an
 * answer back on a card, because the reason wakes agents and the next revision reads it. Approving
 * is a person's word (confirm), and an answer's words are a person's own (line): Ask proposes new
 * words with `answer_revise` instead.
 */
type Said = { ok: boolean; message: string };

/**
 * D-430. A save refused because someone saved first is a `moved_on` refusal carrying who and which version, so the
 * page keeps the person's words and says so, and nothing sends the page again (`serverAction` refreshes on no refusal).
 */
function refused(db: Db, r: { error: string; saved_first?: SavedFirst }, requirement_id: string): Said | (ActionRefusal & { saved_first: SavedFirstView }) {
  return r.saved_first ? { ...refuse("moved_on", r.error), saved_first: savedFirstView(db, r.saved_first, requirement_id) } : { ok: false, message: r.error };
}

const rfp_id = z.string().min(1).describe("The RFP's id.");
// A button whose answer is gone since hands over no question; it is refused in a sentence, not a schema's words.
const requirement_id = z.string().min(1, NO_QUESTION).describe("The question's id, from the RFP's Answers or Draft page.");
/** The RFP's pages and Today, which lists the answers waiting on someone. */
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a check starts. */
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

/** The version a button showed, or the newest when it names none; a version that isn't the newest any more refuses as stale. */
function newestOf(db: Db, i: { rfp_id: string; requirement_id: string; version?: number | null }) {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return refuse("invalid_input", found);
  const newest = currentResponse(db, found.q.requirement_id)!;
  if (newest.response_item_id !== found.a.response_item_id) return refuse("invalid_input", `Version ${newest.version} of ${named(found.q)} was saved since. Read it first.`);
  return found;
}

function restorePreview(db: Db, i: { rfp_id: string; requirement_id: string; version: number }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return refuse("invalid_input", found);
  const { q, a } = found;
  const newest = currentResponse(db, q.requirement_id)!;
  if (newest.response_item_id === a.response_item_id) return refuse("invalid_input", `Version ${a.version} is already the newest of ${named(q)}.`);
  if (newest.response_text === a.response_text && sameFields(newest.fields, a.fields)) return refuse("invalid_input", `Version ${newest.version} of ${named(q)} already has version ${a.version}'s words.`);
  return {
    says: `Bring back version ${a.version}'s ${newest.response_text === a.response_text ? "cells beside the answer" : "words"} for ${named(q)}, as version ${nextVersionNumber(db, newest, newest.version)}`,
    shows: { question: named(q), from_version: a.version, version: nextVersionNumber(db, newest, newest.version) },
    versions: answerVersion(q, newest),
  };
}

function sendBackPreview(db: Db, i: { rfp_id: string; requirement_id: string; version?: number | null; reason: string }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const found = newestOf(db, i);
  if ("ok" in found) return found;
  const { q, a } = found;
  return {
    says: `Send ${named(q)} back to drafting: “${i.reason}”`,
    shows: { question: named(q), version: a.version, reason: i.reason },
    versions: answerVersion(q, a),
  };
}

/**
 * D-560. Approve never waits on the checks (D-545): a person may approve words the checks have not read yet, and the
 * approval records that (`checks_read: false` on its event). This says so on the card and in the result, or null once they have.
 */
function notReadOf(db: Db, response_item_id: string): string | null {
  if (checkedVersions(db, [response_item_id]).has(response_item_id)) return null;
  return isChecking(db, response_item_id) ? "The checks are still reading this version" : "The checks have not read this version";
}

/**
 * Approving one version on Ask's always-human card. It refuses what Approve refuses, in its words: a
 * version that isn't this question's, then what `approveRefusal` says (already approved, a newer version saved since).
 * Words the checks have not read are approved anyway (D-560), and the card says so. The reason why it can ship is asked, as the page asks it, only while a
 * blocked or contradicted claim stands on those words; a blocked one is approved and recorded, never refused (D-632). The card reads the version's status and what the checks found on it.
 */
function approvePreview(db: Db, i: { rfp_id: string; requirement_id: string; version: number }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
  if (typeof found === "string") return refuse("invalid_input", found);
  const { q, a } = found;
  const held = approveRefusal(db, a);
  if (held) return refuse("invalid_input", held);
  const contradicted = [...blockedClaimsOn(db, a), ...a.governance_flags.filter((f) => f.verdict === "red").map((f) => f.claim_text)];
  const over = contradicted.length ? ` over ${contradicted.length} ${contradicted.length === 1 ? "flag" : "flags"},` : "";
  const notRead = notReadOf(db, a.response_item_id);
  return {
    says: `Approve version ${a.version} of ${named(q)}${over} under your name${notRead ? `. ${notRead}, and the approval records that` : ""}`,
    shows: { question: named(q), version: a.version, contradicted, checks_read: !notRead },
    versions: { ...answerVersion(q, a), [`response_items:${a.response_item_id}`]: digest(a.status, a.governance_flags.map((f) => [f.kind, f.verdict, f.claim_text])) },
    offers: { override_reason: { asked: contradicted.length > 0 } },
  };
}

export const REVIEW_ANSWER_ACTIONS = {
  /** An older version's words, saved as the next version and checked like any edit, charged to the person. */
  answer_restore: defineAction({
    name: "answer_restore",
    title: "Bring back an earlier version's words",
    describe: "Brings back one earlier version's words as the answer's next version, which the checks then read; every version stays in its history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().describe("The earlier version whose words come back, from the answer's versions on the Answers page."),
    }),
    preview: (i, { db }) => restorePreview(db, i),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const shown = restorePreview(db, i);
      if ("ok" in shown) return shown;
      const older = versionOf(db, i.rfp_id, i.requirement_id, i.version) as Exclude<ReturnType<typeof versionOf>, string>;
      const r = restoreVersion(db, { response_item_id: older.a.response_item_id, actor_id: principal.actor_id });
      // No typed words to keep here: the same moved_on refusal, without the page's notice.
      if (!r.ok) return r.saved_first ? refuse("moved_on", r.error) : { ok: false, message: r.error };
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: `Version ${i.version} restored as version ${r.response_item.version}. Checking it now.` };
    },
  }),

  /**
   * Back to drafting with a reason. A card: the reason wakes agents that watch for it, and the next
   * revision reads it as a note (`draft/revise.ts`), so Undo can't take it back.
   */
  answer_send_back: defineAction({
    name: "answer_send_back",
    title: "Send an answer back to drafting",
    describe: "Sends one answer's newest version back to drafting with a reason its drafter reads.",
    class: "do",
    who: "writer",
    undo: "none",
    lasting: "The answer goes back to drafting with the reason, which its drafter and the next revision read.",
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().nullish().describe("The answer's version, from the open answer on the Answers page, or null for its newest."),
      reason: z.string().trim().min(1, { error: "Say what is missing first; the drafter reads it." }).max(2000).describe("What is missing or wrong, in the person's words: the drafter reads it."),
    }),
    preview: (i, { db }) => sendBackPreview(db, i),
    editable: ["reason"],
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const found = newestOf(db, i);
      if ("ok" in found) return found;
      const r = sendBack(db, { response_item_id: found.a.response_item_id, actor_id: principal.actor_id, reason: i.reason });
      if (!r.ok) return { ok: false, message: r.error };
      // B5's way back: a question it closed returns to its expert, unless their link no longer works.
      const again = r.needs_sending ?? [];
      return { ok: true, message: again.length ? `Sent back to drafting. The questions to ${again.join(" and ")} need sending again: their link no longer works.` : "Sent back to drafting." };
    },
  }),

  /** Words the checks have not read are approved and recorded so (D-560); a written reason rides along over blocked or contradicted claims, which are recorded (D-632). */
  answer_approve: defineAction({
    name: "answer_approve",
    title: "Approve an answer",
    describe: "Approves one version of an answer under the person's name, also before the checks have read it; the approval records whether they had.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "answer_send_back" },
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().describe("The version to approve, from the open answer on the Answers page: its newest."),
      override_reason: z.string().trim().nullish().describe("Why it is approved though a check doubts a statement, in the person's words, or null (D-545: optional)."),
    }),
    // The press is the person's approval; the reason why it can ship is theirs, offered only over a doubted statement and
    // never required (D-545): with none, the record says "No reason given."
    person: [{ name: "override_reason", label: "Why this can go to the buyer as written" }],
    preview: (i, { db }) => approvePreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      const id = found.a.response_item_id;
      const notRead = notReadOf(db, id);
      const r = approveResponse(db, { response_item_id: id, actor_id: principal.actor_id, override_reason: i.override_reason || undefined, over_doubts: true });
      return r.ok ? { ok: true, message: `Approved version ${r.response_item.version}.${notRead ? ` ${CHECKS_NOT_READ}` : ""}` } : { ok: false, message: r.error };
    },
  }),

  /**
   * Signet Lite B5 (D-489). Approve, and close the expert questions already sent for this answer, with the person's name
   * and reason, when the answer came another way. The expert's link says the question is no longer needed. Send back on
   * this version opens them again. One the expert answered since the dialog opened is never closed.
   */
  answer_approve_without_expert: defineAction({
    name: "answer_approve_without_expert",
    title: "Approve without the expert's input",
    describe: "Approves one version of an answer and closes the expert questions sent for it, with the person's reason.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "answer_send_back" },
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().describe("The version to approve, from the open answer on the Answers page: its newest."),
      reason: z.string().trim().max(300).default("").describe("Why the answer needs no expert input now, in the person's words, or an empty string (D-545: optional)."),
      sme_question_ids: z.array(z.string().min(1)).max(50).describe("The expert questions the dialog showed as open for this answer, from the RFP's expert questions."),
      override_reason: z.string().trim().nullish().describe("Why it is approved though a check doubts a statement, in the person's words, or null (D-545: optional)."),
    }),
    person: [
      { name: "reason", label: "Why it can be approved without the expert" },
      { name: "override_reason", label: "Why this can go to the buyer as written" },
    ],
    preview: (i, { db }) => {
      const shown = approvePreview(db, i);
      if ("ok" in shown) return shown;
      const open = openSentAsks(db, i.requirement_id);
      if (!open.length) return refuse("invalid_input", "No expert question is open on this answer, so use Approve.");
      const names = [...new Set(open.map((q) => (q.sme_person_id ? db.select({ name: people.name }).from(people).where(eq(people.person_id, q.sme_person_id)).get()?.name : null) ?? "the expert"))];
      return {
        ...shown,
        says: `${shown.says}, and close the ${open.length === 1 ? "question" : `${open.length} questions`} to ${names.join(" and ")}`,
        versions: { ...shown.versions, ...Object.fromEntries(open.map((q) => [`sme_questions:${q.sme_question_id}`, digest(q.status)])) },
      };
    },
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      const r = approveWithoutExpert(db, { response_item_id: found.a.response_item_id, actor_id: principal.actor_id, reason: i.reason, seen: i.sme_question_ids, override_reason: i.override_reason || undefined });
      if (!r.ok) return { ok: false, message: r.error };
      const names = [...new Set(r.closed.map((c) => c.name ?? "the expert"))];
      const by = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, principal.actor_id)).get()?.name ?? actorName(principal.actor_id);
      return { ok: true, message: `Approved by ${by} without ${names.map((n) => `${n}'s`).join(" and ")} input: ${reasonOrNone(i.reason)}` };
    },
  }),

  /** Edits never overwrite: this writes version n+1, and an approved answer goes back to review. A person's own words. */
  answer_edit: defineAction({
    name: "answer_edit",
    title: "Edit an answer's words",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, version: z.number().int().positive(), response_text: z.string() }),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const found = versionOf(db, i.rfp_id, i.requirement_id, i.version);
      if (typeof found === "string") return { ok: false, message: found };
      const r = editResponse(db, { response_item_id: found.a.response_item_id, response_text: i.response_text, actor_id: principal.actor_id });
      if (!r.ok) return refused(db, r, found.q.requirement_id);
      // Checks run by themselves after every edit, sentence by sentence, charged to whoever saved it.
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: `Saved ${rowName(db, i.requirement_id) ?? "the answer"} as version ${r.response_item.version}. Checking the new words now.` };
    },
  }),

  /**
   * D-421. A writer's own words, from their message to Ask, added to an answer as their own paragraph. They have no
   * source, so the checks mark the words and the answer names who added them; no expert is asked (D-540). The writer presses it on Ask's card.
   */
  answer_add_words: defineAction({
    name: "answer_add_words",
    title: "Add these words",
    describe: "Adds the person's own words from their message to one answer as a new paragraph, marked as theirs with no source.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().describe("The answer's newest version, from the open answer on the Answers page."),
      words: z.string().min(1).describe("The person's own words from their message, as they wrote them: trim them or fix a typo, never reword."),
      place: z.string().min(1).optional().describe("Where the words go: the end of the answer, or the end of one of its sections."),
    }),
    // Where the words go is the person's pick; the words are theirs, from their message alone.
    person: [{ name: "place", label: "Where the words go", kind: "choice", required: true }],
    wording: [{ name: "words", label: "Your words", heading: true }],
    messageOnly: true,
    refresh: rfpAndToday,
    preview: (i, { db }) => addWordsPreview(db, { ...i, place: i.place ?? AT_END }),
    lasting: "This sentence has no source, so it stays marked as your words.",
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const name = db.select({ name: people.name }).from(accounts).innerJoin(people, eq(people.person_id, accounts.person_id)).where(eq(accounts.actor_id, principal.actor_id)).get()?.name ?? actorName(principal.actor_id);
      const plan = addWordsPlan(db, i, name);
      if ("code" in plan) return { ok: false, message: plan.message };
      const r = editResponse(db, { response_item_id: plan.response_item_id, response_text: plan.response_text, actor_id: principal.actor_id, added: plan.added });
      if (!r.ok) return { ok: false, message: r.error };
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: `Added your words to ${plan.label} as version ${r.response_item.version}${plan.heading ? `, with the heading “${plan.heading}”` : ""}. They stay marked as your words, with no source. Checking the new words now.` };
    },
  }),

  /** No draft yet: the person's own words become version 1. */
  answer_write: defineAction({
    name: "answer_write",
    title: "Write an answer in your own words",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, response_text: z.string() }),
    refresh: rfpAndToday,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const r = writeResponse(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, response_text: i.response_text, actor_id: principal.actor_id });
      if (!r.ok) return refused(db, r, i.requirement_id);
      checkInBackground(db, await gatewayOf(gateway), r.response_item.response_item_id, chargedToStarter(principal.actor_id));
      return { ok: true, message: `Saved ${rowName(db, i.requirement_id) ?? "the answer"} as version 1. Checking it now.` };
    },
  }),
};
