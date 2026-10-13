import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { fileQuote } from "@/lib/actions/wording";
import type { Db } from "@/lib/domain/db";
import { buyer_questions, requirements } from "@/lib/domain/schema";
import { count } from "@/lib/format/count";
import { dropAddendumAnswer, openAddendumAnswers, recordAddendumAnswer } from "./addendum-answers";
import { askBuyer, editBuyerQuestion, markBuyerQuestionsSent, recordBuyerAnswer, withdrawBuyerQuestion } from "./buyer-questions";
import { dropSuggestion, keepSuggestion, lastSuggested, openSuggestions, startBuyerSuggestions, suggestionsState } from "./buyer-suggestions";
import { questionsFromAddenda } from "./qa-page";

/**
 * D-102, the RFP › Q&A, defined once (WO-ask step 2, conversion slice A). The page's buttons serve
 * these through `serverAction` in `app/rfps/[rfp_id]/qa/actions.ts`; Ask runs the same definitions.
 * Each records one event under the person's name, and nothing sends: a question for the buyer stays
 * a draft until a person sends it and says so. Ask adds, words, keeps and drops questions itself,
 * and Undo this turn takes each back while nobody has touched it since (`./buyer-undo`); asking for
 * suggestions runs a model, so it goes on a card. Saying a question went to the buyer, and what the
 * buyer or an addendum answered, is a person's word about something outside the app (confirm).
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const rfp_id = z.string().min(1).describe("The RFP's id.");
const buyer_question_id = z.string().min(1).describe("The question's id, from the RFP's Q&A page (to_send[].id, or waiting_on_the_buyer[].id).");
const question = z.string().trim().min(1, { error: "Write the question first." }).max(4000, { error: "Keep it under 4,000 characters." });
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
/** Q&A, the Draft page that shows each question's buyer questions, the timeline and Today. */
const qaPages = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}/qa`, `/rfps/${i.rfp_id}/drafting`, `/rfps/${i.rfp_id}/timeline`, "/today"];

const nope = (message: string) => refuse("invalid_input", message);
const said = (r: { ok: boolean; message: string }): Said => ({ ok: r.ok, message: r.message });

/** One of this RFP's questions for the buyer. */
const questionOn = (db: Db, rfp: string, id: string) =>
  db
    .select()
    .from(buyer_questions)
    .where(and(eq(buyer_questions.buyer_question_id, id), eq(buyer_questions.rfp_id, rfp)))
    .get();

const atVersion = (q: typeof buyer_questions.$inferSelect) => ({ [`buyer_questions:${q.buyer_question_id}`]: digest(q.status, q.question_text) });

/** A question for the buyer as a card quotes it. One logged from an addendum is another bidder's, in the buyer's file. */
function quotedQuestion(db: Db, q: typeof buyer_questions.$inferSelect): { words: string; from?: "buyer_file" } {
  return { words: `“${q.question_text}”`, ...(questionsFromAddenda(db, q.rfp_id).has(q.buyer_question_id) ? { from: "buyer_file" as const } : {}) };
}

/** The suggestion list a card read: the run it came from, so a newer run moves the card on. */
const suggestionsAt = (db: Db, rfp: string) => ({ [`buyer_suggestions:${rfp}`]: digest(lastSuggested(db, rfp)?.event_id ?? null) });

function suggestionOf(db: Db, i: { rfp_id: string; key: string }) {
  return openSuggestions(db, i.rfp_id).find((s) => s.key === i.key);
}

function addendumAnswerOf(db: Db, i: { rfp_id: string; key: string }) {
  return openAddendumAnswers(db, i.rfp_id).find((a) => a.key === i.key);
}

const GONE_SUGGESTION = "That suggestion was already added or dropped. Read Q&A again to see where it stands.";
const GONE_ANSWER = "That answer was already recorded or dropped. Read Q&A again to see where it stands.";

function addPreview(db: Db, i: { rfp_id: string; requirement_id?: string | null; question: string }): Preview {
  const r = i.requirement_id ? db.select().from(requirements).where(and(eq(requirements.requirement_id, i.requirement_id), eq(requirements.rfp_id, i.rfp_id))).get() : null;
  if (i.requirement_id && !r) return nope("That question isn't on this RFP.");
  const about = r ? ` about ${r.source_label ?? `#${r.ordinal + 1}`}` : "";
  return {
    says: `Add a question for the buyer${about}: “${i.question}”`,
    shows: { about: r ? (r.source_label ?? `#${r.ordinal + 1}`) : null, question: i.question },
    versions: r ? { [`requirements:${r.requirement_id}`]: digest(r.status) } : { [`rfp_opportunities:${i.rfp_id}`]: digest(i.rfp_id) },
  };
}

/** WO-ask step 3 (2c): recording the buyer's answer to one of TSI's questions. The answer's words are on the card beside their source. */
function buyerAnswerPreview(db: Db, i: { rfp_id: string; buyer_question_id: string; answer: string; package_item_id?: string | null; send_back: boolean }): Preview {
  const q = questionOn(db, i.rfp_id, i.buyer_question_id);
  if (!q) return nope("That question isn't on this RFP. Read Q&A again for its id.");
  if (q.status === "withdrawn") return nope("That question was dropped.");
  if (!i.answer.trim()) return nope("Paste or write what the buyer said.");
  const quoted = quotedQuestion(db, q);
  return {
    says: `Record the buyer's answer to ${quoted.words}${i.send_back ? ", and send its drafted answer back to be read against it" : ""}`,
    shows: { question: q.question_text, status: q.status, send_back: i.send_back },
    versions: atVersion(q),
    ...(quoted.from ? { from: quoted.from } : {}),
  };
}

/** WO-ask step 3 (2c): an answer an addendum gives, with the addendum's own words (the reader's quote, checked against the file). */
function addendumAnswerPreview(db: Db, i: { rfp_id: string; key: string; answer: string; send_back: boolean }): Preview {
  const a = addendumAnswerOf(db, i);
  if (!a) return nope(GONE_ANSWER);
  const quote = fileQuote(db, { package_item_id: a.package_item_id, locator: a.locator, words: a.quote });
  if (!quote) return nope("That addendum is no longer in the package.");
  return {
    says: `Record the answer an addendum gives as the buyer's answer${a.buyer_question_id ? " to TSI's question" : ", and add its question to the log"}${i.send_back && a.drafted ? ", and send the drafted answer back to be read against it" : ""}`,
    shows: { file: a.file, locator: a.locator, send_back: i.send_back },
    versions: { [`addendum_answers:${a.key}`]: digest(a.quote, a.answer, a.buyer_question_id) },
    quotes: [quote],
  };
}

/** The drafts a person says went to the buyer, each listed on the card for them to uncheck any that didn't (WO-ask step 3). */
function sentPreview(db: Db, i: { rfp_id: string; buyer_question_ids: string[] }): Preview {
  const ids = [...new Set(i.buyer_question_ids)];
  if (!ids.length) return nope("Pick the questions you sent.");
  const drafts = ids.map((id) => questionOn(db, i.rfp_id, id)).filter((q): q is typeof buyer_questions.$inferSelect => q?.status === "draft");
  if (!drafts.length) return nope("Those were already sent. Read Q&A again to see where they stand.");
  const fromFile = questionsFromAddenda(db, i.rfp_id);
  return {
    says: `Record that ${count(drafts.length, "question")} for the buyer went to the buyer outside the app, under your name`,
    shows: { items: drafts.map((q) => ({ id: q.buyer_question_id, label: q.question_text })) },
    versions: Object.assign({}, ...drafts.map(atVersion)),
    ...(drafts.some((q) => fromFile.has(q.buyer_question_id)) ? { from: "buyer_file" as const } : {}),
  };
}

export const BUYER_ACTIONS = {
  /** A question for the buyer. It stays a draft until a person sends it and says so. */
  buyer_question_add: defineAction({
    name: "buyer_question_add",
    title: "Add a question for the buyer",
    describe: "Adds a question for the buyer to the RFP's Q&A as a draft, waiting with the others for a person to send.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).nullish().describe("The RFP question it's about, from the Requirements or Draft page, or null for the RFP as a whole."),
      question: question.describe("The question for the buyer, in the person's words."),
    }),
    preview: (i, { db }) => addPreview(db, i),
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(askBuyer(db, { rfp_id: i.rfp_id, requirement_id: i.requirement_id ?? null, text: i.question, actor_id: principal.actor_id })),
  }),

  /** Change the wording while it is still a draft. Once sent, the buyer has what was sent. */
  buyer_question_edit: defineAction({
    name: "buyer_question_edit",
    title: "Change a question for the buyer",
    describe: "Changes the words of a question for the buyer that hasn't been sent yet.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, buyer_question_id: buyer_question_id.describe("The question's id, from the RFP's Q&A page (to_send[].id)."), question: question.describe("The question's new words, in the person's words.") }),
    preview: (i, { db }) => {
      const q = questionOn(db, i.rfp_id, i.buyer_question_id);
      if (!q) return nope("That question is gone. Read Q&A again.");
      if (q.status !== "draft") return nope("It was already sent, so the wording stays as sent.");
      if (q.question_text === i.question) return nope("Those are already its words.");
      return { says: `Change the question for the buyer to “${i.question}”`, shows: { before: q.question_text, after: i.question }, versions: atVersion(q) };
    },
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(editBuyerQuestion(db, { rfp_id: i.rfp_id, id: i.buyer_question_id, text: i.question, actor_id: principal.actor_id })),
  }),

  /** Drop a question: not needed, answered elsewhere, or the deadline passed. The row stays on the record. */
  buyer_question_drop: defineAction({
    name: "buyer_question_drop",
    title: "Drop a question for the buyer",
    describe: "Drops a question for the buyer that hasn't been answered; it stays on the record as dropped.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, buyer_question_id }),
    preview: (i, { db }) => {
      const q = questionOn(db, i.rfp_id, i.buyer_question_id);
      if (!q) return nope("That question is gone. Read Q&A again.");
      if (q.status === "withdrawn") return nope("It was dropped already.");
      if (q.status === "answered") return nope("The buyer already answered it.");
      const { words, from } = quotedQuestion(db, q);
      return { says: `Drop the question for the buyer ${words}`, shows: { question: q.question_text, status: q.status }, versions: atVersion(q), ...(from ? { from } : {}) };
    },
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(withdrawBuyerQuestion(db, { rfp_id: i.rfp_id, id: i.buyer_question_id, actor_id: principal.actor_id })),
  }),

  /** D-120: a suggested question joins the ones to send, in the person's wording if they changed it. */
  buyer_suggestion_keep: defineAction({
    name: "buyer_suggestion_keep",
    title: "Add a suggested question for the buyer",
    describe: "Adds one of the questions suggested from what the RFP leaves unclear to the ones to send, as a draft.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      key: z.string().min(1).describe("The suggestion's key, from the RFP's Q&A page (suggested[].key)."),
      question: question.nullish().describe("The person's own wording when they changed it, or null to keep the suggestion's words."),
    }),
    preview: (i, { db }) => {
      const s = suggestionOf(db, i);
      if (!s) return nope(GONE_SUGGESTION);
      const own = i.question?.trim();
      return {
        says: `Add the suggested question to the ones to send: “${own || s.question}”`,
        shows: { about: s.label, question: own || s.question },
        versions: suggestionsAt(db, i.rfp_id),
        // The suggestion is made of the RFP's words.
        ...(own ? {} : { from: "buyer_file" as const }),
      };
    },
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(keepSuggestion(db, { rfp_id: i.rfp_id, key: i.key, text: i.question ?? undefined, actor_id: principal.actor_id })),
  }),

  buyer_suggestion_drop: defineAction({
    name: "buyer_suggestion_drop",
    title: "Drop a suggested question for the buyer",
    describe: "Drops one of the questions suggested from what the RFP leaves unclear, so it leaves the list.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, key: z.string().min(1).describe("The suggestion's key, from the RFP's Q&A page (suggested[].key).") }),
    preview: (i, { db }) => {
      const s = suggestionOf(db, i);
      if (!s) return nope(GONE_SUGGESTION);
      return { says: `Drop the suggested question “${s.question}”`, shows: { about: s.label, question: s.question }, versions: suggestionsAt(db, i.rfp_id), from: "buyer_file" };
    },
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(dropSuggestion(db, { rfp_id: i.rfp_id, key: i.key, actor_id: principal.actor_id })),
  }),

  /** D-120: suggest questions again, from the RFP as it reads now. A model reads it, charged to the person who starts it. */
  buyer_questions_suggest: defineAction({
    name: "buyer_questions_suggest",
    title: "Suggest questions for the buyer",
    describe: "Reads the RFP for what it leaves unclear and suggests questions for the buyer on Q&A, in the background.",
    class: "do",
    who: "writer",
    undo: "none",
    lasting: "A model reads the RFP, charged to you, and its suggestions replace the open ones.",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => {
      const s = suggestionsState(db, i.rfp_id);
      if (!s.can_suggest) return nope("The questions deadline has passed.");
      if (s.running) return nope("Already suggesting questions.");
      return {
        says: "Suggest questions for the buyer from what the RFP leaves unclear, charged to you",
        shows: { open: s.open.length, last_at: s.last_at },
        versions: suggestionsAt(db, i.rfp_id),
      };
    },
    rfp: onRfp,
    refresh: qaPages,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      return said(startBuyerSuggestions(db, g, i.rfp_id, { actor_id: principal.actor_id }));
    },
  }),

  /** AG-14: an answer an addendum gives drops out of the list: not about this bid, or already in hand. It stays on the record. */
  addendum_answer_drop: defineAction({
    name: "addendum_answer_drop",
    title: "Drop an answer found in an addendum",
    describe: "Drops one answer read from an addendum that nobody has recorded, so it leaves Q&A's list.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, key: z.string().min(1).describe("The answer's key, from the RFP's Q&A page (answers_in_the_addenda[].key).") }),
    preview: (i, { db }) => {
      const a = addendumAnswerOf(db, i);
      if (!a) return nope(GONE_ANSWER);
      return {
        says: `Drop the answer the addendum gives to “${a.question}”`,
        shows: { file: a.file, question: a.question, answer: a.answer },
        versions: { [`package_items:${a.package_item_id}`]: digest(a.key) },
        from: "buyer_file",
      };
    },
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(dropAddendumAnswer(db, { rfp_id: i.rfp_id, key: i.key, actor_id: principal.actor_id })),
  }),

  /** A person sent these drafts to the buyer, outside the app. One record for the batch. */
  buyer_questions_mark_sent: defineAction({
    name: "buyer_questions_mark_sent",
    title: "Mark questions for the buyer sent",
    describe: "Records that drafted questions for the buyer were sent to the buyer outside the app.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, buyer_question_ids: z.array(z.string()) }),
    // WO-ask step 3: the press is the person's word that these went out; the card lists each draft to uncheck.
    person: [],
    items: "buyer_question_ids",
    preview: (i, { db }) => sentPreview(db, i),
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(markBuyerQuestionsSent(db, { rfp_id: i.rfp_id, ids: i.buyer_question_ids, actor_id: principal.actor_id })),
  }),

  /** The buyer answered, by email, on a call or in an addendum. With `send_back`, a drafted answer to the same question goes back to be read against it. */
  buyer_answer_record: defineAction({
    name: "buyer_answer_record",
    title: "Record the buyer's answer",
    describe: "Records the buyer's answer to a question, and can send a drafted answer to the same question back to be read against it.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      buyer_question_id,
      answer: z.string().describe("What the buyer said, in their words."),
      package_item_id: z.string().nullish().describe("The RFP file the answer came in, or null when it came another way."),
      send_back: z.boolean().describe("Whether a drafted answer to the same question goes back to be read against the buyer's answer."),
    }),
    // WO-ask step 3 (2c): the buyer's words are the record. The card shows Ask's wording beside the words it came from, which
    // the person may change; whether a draft goes back is fixed on the card and changed on Q&A.
    person: [],
    wording: [{ name: "answer", label: "The buyer's answer" }],
    preview: (i, { db }) => buyerAnswerPreview(db, i),
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said =>
      said(recordBuyerAnswer(db, { rfp_id: i.rfp_id, id: i.buyer_question_id, answer: i.answer, package_item_id: i.package_item_id || null, send_back: i.send_back, actor_id: principal.actor_id })),
  }),

  /** AG-14: an answer an addendum gives goes into the log, in the person's wording if they changed it: they vouch for the reader's quote. */
  addendum_answer_record: defineAction({
    name: "addendum_answer_record",
    title: "Record an answer found in an addendum",
    describe: "Records an answer an addendum gives as the buyer's answer, and can send a drafted answer back to be read against it.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      key: z.string().describe("The answer's key, from the RFP's Q&A page (addendum_answers[].key)."),
      answer: z.string().describe("The answer as it should be logged."),
      send_back: z.boolean().describe("Whether a drafted answer to the same question goes back to be read against this one."),
    }),
    // WO-ask step 3 (2c): the card shows the addendum's own words, from the reader's quote, beside Ask's wording of the answer.
    person: [],
    wording: [{ name: "answer", label: "The answer" }],
    ownSource: true,
    preview: (i, { db }) => addendumAnswerPreview(db, i),
    rfp: onRfp,
    refresh: qaPages,
    run: (i, { db, principal }): Said => said(recordAddendumAnswer(db, { rfp_id: i.rfp_id, key: i.key, answer: i.answer, send_back: i.send_back, actor_id: principal.actor_id })),
  }),
};
