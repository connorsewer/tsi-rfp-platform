import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction, seesLink } from "@/lib/actions/define";
import { policy } from "@/config/policy";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { SpendCeilingError } from "@/lib/ai-gateway/contracts";
import { mentionedIn } from "@/lib/ask/mentions";
import type { Db } from "@/lib/domain/db";
import { accounts, domain_owners, people, requirements, response_items, review_requests, sme_questions } from "@/lib/domain/schema";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { emailLink, linkNote } from "@/lib/email/send";
import { emailOn } from "@/lib/email/setting";
import { monthDay } from "@/lib/format/date";
import { coverFor, isAway, rfpLob } from "@/lib/people/directory";
import { label } from "@/lib/rfp/labels";
import { expertState } from "@/lib/write/expert-undo";
import { questionDomains } from "@/lib/write/owners";
import { dayInZone, endOfDayOrNull, teamZone } from "@/lib/time/zone";
import { expertMovedMessage, makeExpertRequest, moveQuestionToExpert } from "./expert-desk";
import { hasOpenPage, linkAgain } from "./expert-page";
import { dueInput, dueRefusal, dueSentence, sendDueAt } from "./due-choice";
import { approveDispatch, draftSmeQuestion, pickedDue, ownedDomains, QUESTION_BODY_MAX, QUESTION_SUBJECT_MAX, recordAnswer, recipientFor, setQuestionDue, setQuestionWords, wordsLocked } from "./sme";
import { readSmeReply } from "./sme-check";
import { expertEmailWords, sendToExpert } from "./send-to-expert";
import { askOnGates, planGateAsk, type GateAskSkipped } from "./gate-ask";
import { filesForRecord, markRecorded, WRITER_FILE_LIMIT } from "./writer-files";
import { draftFor, makeStatements, NO_DRAFT, setStatements, statementListProblem, statementQuestion, statementsFor, STATEMENT_LIMIT } from "./statements";

/**
 * Drafting a question to an expert, defined once. Ask runs it, as the person,
 * and Undo this turn takes it back while it still waits (`withdrawDraftedQuestion`). It drafts the
 * question as Review's "Ask an expert" does (AI-TASK-011) and leaves it waiting for a person to
 * approve sending it on Review: nothing is sent, and no review link is made. The page's own button
 * still drafts through its server action; sending stays a person's act on Review.
 *
 * Who is asked is the subject area's routing, as on the page, unless the person named the expert
 * (`to`) by picking them with @ in their own message on this turn. The act reads that from the
 * turn's saved message on the server, never from the model's input or anything Ask read, so a
 * name planted in a buyer's file or an expert's reply can never choose who is asked. Someone
 * away, or who can't be asked any more, is refused with who covers the area instead. Every check
 * runs before the drafter's model call, which is charged to the person under the turn.
 */

const rfp_id = z.string().min(1).describe("The RFP's id.");

const Input = z.object({
  rfp_id,
  requirement_id: z.string().min(1).describe("The question's id, from the RFP's requirements, Document or Answers page."),
  open_question: z.string().trim().min(5, { error: "Say what the expert needs to decide." }).max(600).describe("What the expert needs to decide, in the person's words."),
  // Nullable, not only optional: the model fills every field it is given, so null is how it leaves one out.
  domain: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .nullish()
    .describe("The subject area as Review names it, such as pricing or information_security. Null only with `to`, when it is the area that person answers for, or when the question has an expert a person chose."),
  to: z
    .string()
    .min(1)
    .max(100)
    .nullish()
    .describe('The id of someone the person picked with @ in this message, as "I mentioned" lists them, or null to ask the expert of the question (the one a person chose, else the one for the subject area). Never anyone else.'),
});
type Input = z.output<typeof Input>;

const today = () => dayInZone(new Date(), teamZone());
/** "Oct 14": a day as People shows who is away. */
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const area = (domain: string) => label(domain).toLowerCase();

function requirementOn(db: Db, i: Pick<Input, "rfp_id" | "requirement_id">) {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.requirement_id, i.requirement_id), eq(requirements.rfp_id, i.rfp_id)))
    .get();
}

/** The subject areas a person answers for on this RFP's line of business (or every line). */
function areasOf(db: Db, person_id: string, lob: string | null): string[] {
  const rows = db
    .select({ domain: domain_owners.domain, lob: domain_owners.line_of_business })
    .from(domain_owners)
    .where(and(eq(domain_owners.person_id, person_id), isNull(domain_owners.effective_to)))
    .all();
  return [...new Set(rows.filter((r) => r.lob === null || r.lob === lob).map((r) => r.domain))].sort();
}

/**
 * Who the question goes to and on which subject area, or the refusal that stops it. `to` must be
 * someone the person picked on this turn, still on People with a sign-in that isn't turned off, and
 * not away; the area is the one given, or the only one they answer for.
 */
function routed(db: Db, i: Input, requirement: NonNullable<ReturnType<typeof requirementOn>>, turn_id: string | undefined): { domain: string; to?: string; name: string | null } | ActionRefusal {
  const lob = rfpLob(db, i.rfp_id);
  const owned = ownedDomains(db);
  if (i.domain && !owned.includes(i.domain)) return refuse("invalid_input", `domain: nobody answers for "${i.domain}". Review's areas: ${owned.join(", ")}.`);
  if (!i.to) {
    // D-537: the row's expert as a person chose it, else the subject area's; null when that names nobody yet.
    // A chosen expert needs no area to be found, so the row's own area files the question when none is given.
    const domain = i.domain ?? (requirement.expert_set_by ? questionDomains(requirement)[0] : undefined);
    if (!domain) return refuse("invalid_input", `domain: name the subject area. Review's areas: ${owned.join(", ")}.`);
    const to = recipientFor(db, requirement, domain);
    return { domain, name: to.person_id ? to.name : null };
  }
  // A form error, never a sentence for the person: they named nobody the model put here. The model
  // makes `to` null, so the question's expert is asked, or tells them to pick the person they named with @.
  const mentioned = turn_id ? mentionedIn(db, turn_id) : [];
  const picked = mentioned.find((m) => m.person_id === i.to);
  if (!picked)
    return refuse(
      "invalid_input",
      mentioned.length
        ? `to: only someone picked with @ in this message: ${mentioned.map((m) => `${m.name} (${m.person_id})`).join(", ")}. Otherwise make it null and the question's expert is asked.`
        : "to: nobody was picked with @ in this message, so make it null and the question's expert is asked. If the person named someone in their own words, draft nothing and tell them to pick that person with @.",
    );
  const theirs = areasOf(db, i.to, lob);
  let domain = i.domain ?? undefined;
  if (!domain) {
    if (theirs.length > 1) return refuse("invalid_input", `domain: ${picked.name} answers for more than one area: ${theirs.join(", ")}. Name the one this question is about.`);
    domain = theirs[0];
    if (!domain) return refuse("invalid_input", `domain: ${picked.name} answers for no saved subject area. Name the area. Review's areas: ${owned.join(", ")}.`);
  }
  const cover = (who: string) => {
    const c = coverFor(db, domain, { lob }).ask;
    return c && c.person_id !== who ? c.name : null;
  };
  const person = db.select().from(people).where(eq(people.person_id, i.to)).get();
  const off = person && db.select({ at: accounts.turned_off_at }).from(accounts).where(eq(accounts.person_id, person.person_id)).get()?.at;
  if (!person || off) return refusal("sme_to_gone", { who: picked.name, area: area(domain), cover: cover(i.to) });
  if (isAway(person, today())) return refusal("sme_to_away", { who: person.name, until: day(person.away_until!), area: area(domain), cover: cover(i.to) });
  return { domain, to: person.person_id, name: person.name };
}

/** The question as Undo names it ("4.2", or "#34" by place where the RFP numbers nothing). */
const nameOf = (r: { source_label: string | null; ordinal: number }) => r.source_label ?? `#${r.ordinal + 1}`;

export const SME_ACTIONS = {
  sme_question_draft: defineAction({
    name: "sme_question_draft",
    title: "Draft a question to an expert",
    describe: "Drafts a question to a subject expert about one RFP question, left waiting on Review for a person to approve sending it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: Input,
    // The page's sheet goes straight on to the question's link; Ask never reads the drafter's words.
    buttonResult: ["question"],
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/review`],
    // A marked conversation may put it on a card (ASK_ACTS_MARKED=cards): the card says who it goes to, read as the press will.
    preview: (i, { db, principal }) => {
      const requirement = requirementOn(db, i);
      if (!requirement) return refuse("invalid_input", "requirement_id: that question is not on this RFP.");
      const r = routed(db, i, requirement, principal.turn_id);
      if ("ok" in r) return r;
      return {
        says: r.name
          ? `Draft a question to ${r.name} about ${nameOf(requirement)}. It waits on Review for a person to approve sending it.`
          : `Draft a question about ${nameOf(requirement)}. It waits on Review for a person to pick who to ask and approve sending it.`,
        // The row's expert decides who is asked (D-537), so a change of expert since the card makes it stale.
        versions: { [`requirements:${requirement.requirement_id}`]: digest(requirement.status, r.domain, r.to ?? null, expertState(requirement)) },
      };
    },
    run: async (i, { db, principal, gateway }) => {
      const requirement = requirementOn(db, i);
      if (!requirement) return refuse("invalid_input", "requirement_id: that question is not on this RFP.");
      const r = routed(db, i, requirement, principal.turn_id);
      if ("ok" in r) return r;
      const answer = db
        .select({ id: response_items.response_item_id })
        .from(response_items)
        .where(eq(response_items.requirement_id, requirement.requirement_id))
        .orderBy(desc(response_items.version))
        .get();
      // The gateway is the app's unless an eval run stores or replays the drafter's call; it is loaded only when the act runs.
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      let drafted: Awaited<ReturnType<typeof draftSmeQuestion>>;
      try {
        drafted = await draftSmeQuestion(db, g, {
          ...(answer ? { response_item_id: answer.id } : { requirement_id: requirement.requirement_id }),
          domain: r.domain,
          open_question: i.open_question,
          correlation_id: principal.correlation_id,
          ...(r.to ? { to: r.to } : {}),
          actor: { actor_id: principal.actor_id },
        });
      } catch (err) {
        // As answer_revise: the allowance by name, and a drafter whose answer never fit (logged by the gateway) as the act failing.
        if (err instanceof SpendCeilingError) return refusal("drafter_stopped", { scope: err.scope, period: err.period });
        if (err instanceof Error && err.name === "GenerateError") return refusal("act_failed", { act: "Draft a question to an expert" });
        throw err;
      }
      // The drafter's own reason is the model's words, so the person reads the app's sentence instead.
      if (!drafted.ok) return refusal("act_failed", { act: "Draft a question to an expert" });
      const to = drafted.recipient.person_id ? `to ${drafted.recipient.name} ` : "";
      const who = drafted.recipient.person_id ? "approve sending it" : "pick who to ask and approve sending it";
      const q = drafted.question;
      return {
        ok: true as const,
        message: `Drafted a question ${to}about ${nameOf(requirement)}. It waits on Review for a person to ${who}.`,
        question: { id: q.sme_question_id, subject: q.subject, body: q.body, to: drafted.recipient.person_id ? drafted.recipient.name : null },
      };
    },
  }),

  /**
   * A question's due date moves, before or after its link is made. An open link carries the new
   * date; its expiry stays, so the message says when a link stops before the due day. Undo this turn
   * puts the earlier date back (`./review-undo`).
   */
  sme_question_due_set: defineAction({
    name: "sme_question_due_set",
    title: "Move an expert question's due date",
    describe: "Moves when an expert question is due, and the date its open link shows.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      sme_question_id: z.string().min(1).describe("The question's id, from the RFP's Expert questions page (questions[].id)."),
      due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: "Choose a due date." }).describe("The new due day, as YYYY-MM-DD in TSI time: today or later."),
    }),
    preview: (i, { db }) => {
      const q = questionOn(db, i);
      if (!q) return refuse("invalid_input", NO_SME_QUESTION);
      if (q.status === "answered" || q.status === "withdrawn") return refuse("invalid_input", `This question is ${q.status}, so it has no due date to move.`);
      if (i.due < today()) return refuse("invalid_input", "Pick today or a later day.");
      if (q.due_at === endOfDayOrNull(i.due)) return refuse("invalid_input", "That is already the due date.");
      return {
        says: `Make the expert question ${aboutOf(db, q)} due ${day(i.due)}`,
        shows: { question: aboutOf(db, q), from: q.due_at, due: i.due },
        versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, q.due_at) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: (i, { db, principal }) => {
      if (!questionOn(db, i)) return { ok: false, message: NO_SME_QUESTION };
      const result = setQuestionDue(db, { sme_question_id: i.sme_question_id, due: i.due, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      if (!result.changed) return { ok: true, message: "That is already the due date." };
      const due = Date.parse(result.question.due_at ?? "");
      const short = result.links.find((l) => Date.parse(l.expires_at) < due);
      const link = result.links.length ? " The link shows the new date too." : "";
      const warn = short ? ` The link stops working ${monthDay(short.expires_at)}, before it is due. Make a new link if they need the time.` : "";
      return { ok: true, message: `Due date saved.${link}${warn}` };
    },
  }),

  /**
   * D-210. A person rewrites a drafted question before the expert answers: its subject, its words, or both.
   * The link shows the new words; an email already sent kept the earlier ones. Undo this turn puts the
   * earlier words back (`./review-undo`).
   */
  sme_question_edit: defineAction({
    name: "sme_question_edit",
    title: "Reword an expert question",
    describe: "Changes the subject or the words of an expert question before the expert answers it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      sme_question_id: z.string().min(1).describe("The question's id, from the RFP's Expert questions page (questions[].id)."),
      subject: z.string().max(QUESTION_SUBJECT_MAX).nullish().describe("The new subject line, or null to keep the one it has."),
      body: z.string().max(QUESTION_BODY_MAX).nullish().describe("The whole question as the expert reads it, or null to keep the words it has."),
    }),
    preview: (i, { db }) => {
      const q = questionOn(db, i);
      if (!q) return refuse("invalid_input", NO_SME_QUESTION);
      const locked = wordsLocked(q);
      if (locked) return refuse("invalid_input", locked);
      const subject = i.subject == null ? q.subject : i.subject.replace(/\s+/g, " ").trim();
      const body = i.body == null ? q.body : i.body.trim();
      if (!subject) return refuse("invalid_input", "Give the question a subject.");
      if (!body) return refuse("invalid_input", "Write the question.");
      if (subject === q.subject && body === q.body) return refuse("invalid_input", "Nothing changed: the question already says that.");
      const sent = q.status !== "draft" && q.status !== "pending_dispatch_approval";
      return {
        says: `Reword the expert question ${aboutOf(db, q)}${sent ? ". Its link shows the new words; an email already sent keeps the earlier ones" : ""}`,
        shows: { question: aboutOf(db, q), before: { subject: q.subject, body: q.body }, after: { subject, body } },
        versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, q.subject, q.body) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: (i, { db, principal }) => {
      if (!questionOn(db, i)) return { ok: false, message: NO_SME_QUESTION };
      const result = setQuestionWords(db, { sme_question_id: i.sme_question_id, subject: i.subject, body: i.body, actor_id: principal.actor_id });
      if (!result.ok) return { ok: false, message: result.error };
      if (!result.changed) return { ok: true, message: "Nothing changed." };
      return { ok: true, message: result.sent ? "Question reworded. The link shows the new words; an email already sent kept the earlier ones." : "Question reworded." };
    },
  }),

  /**
   * D-338. Short statements the expert checks with Yes, No or Change. With no list, Signet makes them
   * from the draft answer (only before the question is sent, so the expert never sees words no person
   * read); with a list, the person sets them: kept ones by id, new ones without, left-out ones removed.
   */
  sme_statements_set: defineAction({
    name: "sme_statements_set",
    title: "Set statements for an expert to check",
    describe: "Sets the short statements an expert checks on an expert question, or makes them from its draft answer when none are given.",
    lasting: "The statements show on the expert's link until they answer; a writer can change them on Expert questions until then.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      sme_question_id: z.string().min(1).describe("The question's id, from the RFP's Expert questions page (questions[].id)."),
      statements: z
        .array(
          z.object({
            id: z.string().min(1).nullish().describe("A statement's id to keep it (questions[].statements[].id), or null for a new one."),
            text: z.string().max(300).describe("The statement as the expert reads it: one short sentence."),
          }),
        )
        .max(STATEMENT_LIMIT)
        .nullish()
        .describe("The whole list in order, or null for Signet to make statements from the question's draft answer."),
    }),
    preview: (i, { db }) => {
      const q = statementQuestion(db, i.rfp_id, i.sme_question_id);
      if ("ok" in q) return refuse("invalid_input", q.message);
      if (i.statements == null) {
        if (q.status !== "draft" && q.status !== "pending_dispatch_approval") return refuse("invalid_input", "The expert already has this question. Give the statements to set.");
        if (!draftFor(db, q)) return refuse("invalid_input", NO_DRAFT);
        return {
          says: `Make short statements from the draft answer for the expert question ${aboutOf(db, q)}. They wait on Review, where a person can change them before approving the question`,
          shows: { question: aboutOf(db, q) },
          versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, statementsFor(db, q.sme_question_id).map((s) => s.text).join("\n")) },
        };
      }
      const problem = statementListProblem(db, q.sme_question_id, i.statements);
      if (problem) return refuse("invalid_input", problem);
      const before = statementsFor(db, q.sme_question_id);
      return {
        says: `Set ${i.statements.length} statement${i.statements.length === 1 ? "" : "s"} for the expert to check on the question ${aboutOf(db, q)}`,
        shows: { question: aboutOf(db, q), before: before.map((s) => s.text), after: i.statements.map((s) => s.text.trim()) },
        versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, before.map((s) => s.text).join("\n")) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/review`],
    run: async (i, { db, principal, gateway }) => {
      if (i.statements != null) {
        const r = setStatements(db, { rfp_id: i.rfp_id, sme_question_id: i.sme_question_id, statements: i.statements, actor_id: principal.actor_id });
        return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message };
      }
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      try {
        const r = await makeStatements(db, g, { rfp_id: i.rfp_id, sme_question_id: i.sme_question_id, actor_id: principal.actor_id, correlation_id: principal.correlation_id, via: principal.via === "ask" ? "ask" : "button" });
        return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message };
      } catch (err) {
        if (err instanceof SpendCeilingError) return refusal("drafter_stopped", { scope: err.scope, period: err.period });
        if (err instanceof Error && err.name === "GenerateError") return refusal("act_failed", { act: "Make statements from the draft" });
        throw err;
      }
    },
  }),

  /**
   * A person passes an expert question to someone else, before or after it is out (D-212). A link made
   * for the earlier expert stops, so the card says so; when the new expert already has a link on this RFP
   * and the question was out, it goes on that link. Nothing is sent, and the earlier expert's link can't
   * be brought back, so this is a card and not Undo.
   */
  sme_question_expert_set: defineAction({
    name: "sme_question_expert_set",
    title: "Pass an expert question to someone else",
    describe: "Passes an expert question to another person; its earlier link stops, and it goes on the new person's expert link if they have one.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "sme_question_expert_set" },
    input: z.object({
      rfp_id,
      sme_question_id: z.string().min(1).describe("The question's id, from the RFP's Expert questions page (questions[].id)."),
      sme_person_id: z.string().min(1, { error: "Choose who to ask." }).describe("The new expert's id, from the People list."),
    }),
    person: [],
    preview: (i, { db }) => {
      const q = questionOn(db, i);
      if (!q) return refuse("invalid_input", NO_SME_QUESTION);
      if (q.status === "answered" || q.status === "withdrawn") return refuse("invalid_input", `This question is ${q.status}, so it cannot be passed to someone else.`);
      const to = db.select({ name: people.name }).from(people).where(eq(people.person_id, i.sme_person_id)).get();
      if (!to) return refuse("invalid_input", "Choose someone on People.");
      if (q.sme_person_id === i.sme_person_id) return refuse("invalid_input", "They are already the one asked.");
      const stops = !!db.select({ id: review_requests.review_id }).from(review_requests).where(and(eq(review_requests.sme_question_id, q.sme_question_id), eq(review_requests.status, "open"))).get();
      return {
        says: `Pass the expert question ${aboutOf(db, q, null)} to ${to.name}${stops ? ". Their earlier link for it stops working" : ""}`,
        shows: { question: aboutOf(db, q), to: to.name },
        versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, q.sme_person_id) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: (i, { db, principal }) => {
      if (!questionOn(db, i)) return { ok: false, message: NO_SME_QUESTION };
      const moved = moveQuestionToExpert(db, { sme_question_id: i.sme_question_id, sme_person_id: i.sme_person_id, actor_id: principal.actor_id });
      if (!moved.ok) return { ok: false, message: moved.error };
      return { ok: true, message: expertMovedMessage(moved) };
    },
  }),

  /**
   * Approving a question puts it on its expert's one link (D-212, D-273): the expert opens the questions on any
   * device and answers under their own name. With email on (D-142) the expert gets it by email;
   * either way the link is shown once for the approver to copy, under `path`, which `runAction`
   * keeps for the button (`TOKEN_KEYS`). An already approved question gets a new link. Sending
   * anything outside the app is a person's own act (confirm).
   */
  sme_question_send: defineAction({
    name: "sme_question_send",
    title: "Approve sending a question to an expert",
    describe: "Approves sending a drafted expert question and puts it on the expert's one link across RFPs, made and shown once if they have none.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      sme_question_id: z.string().min(1),
      sme_person_id: z.string().nullish().describe("The person on the People list to ask when the question names no one yet, or null for the one it names."),
      // D-300: the day it's due, picked as it goes out. Only a question waiting for approval takes one; a sent one moves with sme_question_due_set.
      due: dueInput,
    }),
    // The press alone is the person's word; the card names the question, who it goes to and how.
    person: [],
    preview: (i, { db }) => {
      const q = questionOn(db, i);
      if (!q) return refuse("invalid_input", NO_SME_QUESTION);
      if (q.status === "answered" || q.status === "withdrawn") return refuse("invalid_input", `This question is ${q.status}. It needs no link.`);
      const picked = !q.sme_person_id && i.sme_person_id ? db.select({ id: people.person_id }).from(people).where(eq(people.person_id, i.sme_person_id)).get()?.id : null;
      if (!q.sme_person_id && !picked) return refuse("invalid_input", "Choose who to ask first.");
      const about = aboutOf(db, q, q.sme_person_id ?? picked ?? null);
      const how = emailOn(db) ? "emailed" : "shown once to paste";
      const person = q.sme_person_id ?? picked ?? "";
      const has = hasOpenPage(db, person);
      const out = !!db.select({ id: review_requests.review_id }).from(review_requests).where(and(eq(review_requests.target_type, "sme_question"), eq(review_requests.target_id, q.sme_question_id), eq(review_requests.reviewer_person_id, person), eq(review_requests.status, "open"))).get();
      const onLink = has ? ", which they already have" : `, ${how}`;
      const waiting = q.status === "pending_dispatch_approval";
      if (i.due && !waiting) return refuse("invalid_input", "This question is already approved. To change its due date, use Change due date.");
      const refused = i.due ? dueRefusal(i.due) : null;
      if (refused) return refuse("invalid_input", refused);
      return {
        says:
          waiting
            ? `Approve sending the expert question ${about}, under your name, and put it on their expert link${onLink}. ${dueSentence(sendDueAt(i.due, policy.sme.default_question_due_days.value, pickedDue(db, q)))}`
            : out
              ? `Make a new link for the expert question ${about}, ${how}. Their earlier link stops working, for everything on it, on every RFP`
              : `Put the expert question ${about} on their expert link${onLink}`,
        shows: { question: about },
        versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, q.sme_person_id) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: async (i, { db, principal, forPerson }) => {
      const existing = questionOn(db, i);
      if (!existing) return { ok: false, message: "No such question." };
      if (existing.status === "pending_dispatch_approval") {
        const approved = approveDispatch(db, { sme_question_id: existing.sme_question_id, approved_by: principal.actor_id, sme_person_id: i.sme_person_id || null, due: i.due });
        if (!approved.ok) return { ok: false, message: approved.error };
      } else if (existing.status === "answered" || existing.status === "withdrawn") {
        return { ok: false, message: `This question is ${existing.status}. It needs no link.` };
      } else if (i.due) {
        return { ok: false, message: "This question is already approved. To change its due date, use Change due date." };
      }
      const q = db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, existing.sme_question_id)).get()!;
      if (!q.sme_person_id) return { ok: false, message: "Choose who to ask first." };
      const link = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: q.sme_person_id, requested_by: principal.actor_id, requested_action: expertQuestionText(q.subject), due_at: q.due_at });
      if (!link.ok) return { ok: false, message: `Approved, but the link failed: ${link.message}` };
      const who = db.select({ name: people.name }).from(people).where(eq(people.person_id, q.sme_person_id)).get()?.name ?? "them";
      // D-273: they already have a link, so the question is on it. Nothing new to hand over.
      if (!link.path) {
        // D-470: the sender gets that link here to send again, when Signet kept it.
        const kept = linkAgain(db, { person_id: q.sme_person_id, actor_id: principal.actor_id, sees: seesLink({ principal, forPerson }) });
        if (kept) return { ok: true, message: `This is on the link ${who} already has. Here it is, to send to them.`, path: kept.path, expires_at: kept.expires_at, emailed_to: null, again: true as const };
        return { ok: true, message: `On ${who}'s expert link now, which works until ${monthDay(link.expires_at)}. Tell them it is there. If they have lost the link, copy it again or make a new one on People › Expert links.`, expires_at: link.expires_at, emailed_to: null };
      }
      // D-142: with email on, the expert gets the approved question and the link by email.
      const mailed = await emailLink(db, {
        kind: "expert_question",
        person_id: q.sme_person_id,
        path: link.path,
        requested_by: link.request.requested_by,
        review_ids: [link.request.review_id],
        rfp_id: q.rfp_id,
        due_at: q.due_at,
        expires_at: link.expires_at,
        topic: expertQuestionText(q.subject),
        body: expertQuestionText(q.body),
      });
      return {
        ok: true,
        message: `${link.replaced ? `Link made. ${who}'s earlier link stopped working. ` : "Link made. "}${linkNote(mailed, "Nothing was sent: paste it into your own email or text.")}`,
        path: link.path,
        expires_at: link.expires_at,
        emailed_to: mailed.sent ? mailed.to : null,
      };
    },
  }),

  /**
   * Signet Lite B6: one press sends one expert every question waiting for them on this RFP that the press names,
   * on their one link, with one email naming every question when a new link is made. The ids are the questions
   * the person saw, so one that arrived since stays waiting. The page holds the press 6 s for Undo before it
   * runs; once run, sending is a person's act outside the app (confirm), with no Undo, like sme_question_send.
   */
  sme_questions_send_to_expert: defineAction({
    name: "sme_questions_send_to_expert",
    title: "Send an expert their waiting questions",
    describe: "Sends one expert the named questions waiting for them on this RFP, all on their one link, in one email when a new link is made.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { outside: "The questions are with the expert, on their link and in any email, outside Signet." },
    input: z.object({
      rfp_id,
      sme_person_id: z.string().min(1).describe("The expert on the People list the questions are for."),
      sme_question_ids: z.array(z.string().min(1)).min(1, { error: "Choose at least one question." }).max(200).describe("The exact questions the person saw waiting for this expert, from the RFP's expert questions."),
    }),
    // The press is the person's word; the button names the count and the expert, and the questions' words are on the page.
    person: [],
    preview: (i, { db }) => {
      // In the order the press named them, as the page listed them.
      const order = new Map(i.sme_question_ids.map((id, n) => [id, n]));
      const qs = db
        .select()
        .from(sme_questions)
        .where(and(eq(sme_questions.rfp_id, i.rfp_id), inArray(sme_questions.sme_question_id, i.sme_question_ids)))
        .all()
        .sort((a, b) => order.get(a.sme_question_id)! - order.get(b.sme_question_id)!);
      if (qs.length !== new Set(i.sme_question_ids).size) return refuse("invalid_input", "A question on this press is not on this RFP.");
      if (qs.some((q) => q.sme_person_id !== i.sme_person_id || q.status !== "pending_dispatch_approval")) return refuse("invalid_input", "A question on this press was already sent, closed or moved to someone else.");
      const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, i.sme_person_id)).get()?.name ?? "them";
      const how = hasOpenPage(db, i.sme_person_id) ? "on the link they already have" : emailOn(db) ? "on a new link, emailed once" : "on a new link, shown once to paste";
      return {
        says: `Send ${qs.length === 1 ? "1 question" : `${qs.length} questions`} to ${name} under your name, ${how}`,
        shows: { questions: qs.map((q) => expertQuestionText(q.subject)) },
        versions: Object.fromEntries(qs.map((q) => [`sme_questions:${q.sme_question_id}`, digest(q.status, q.sme_person_id)])),
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: async (i, { db, principal, forPerson }) => {
      const r = sendToExpert(db, { rfp_id: i.rfp_id, sme_person_id: i.sme_person_id, sme_question_ids: i.sme_question_ids, actor_id: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.message };
      const s = r.sent;
      const n = s.count === 1 ? "1 question" : `${s.count} questions`;
      if (!s.path) {
        // D-273, D-470: they already have a link, so the questions are on it; nothing went out. Not "Sent".
        const kept = linkAgain(db, { person_id: s.person_id, actor_id: principal.actor_id, sees: seesLink({ principal, forPerson }) });
        if (kept) return { ok: true, message: `On ${s.name}'s link now: ${n}. Here is the link, to send to them.`, path: kept.path, expires_at: kept.expires_at, emailed_to: null, again: true as const };
        return { ok: true, message: `On ${s.name}'s link now: ${n}. It works until ${monthDay(s.expires_at)}. Tell them it is there.`, expires_at: s.expires_at, emailed_to: null };
      }
      // Code's read: one email after the commit, naming every question; if it fails, the questions stay on the link.
      const words = expertEmailWords(s);
      const mailed = await emailLink(db, {
        kind: "expert_question",
        person_id: s.person_id,
        path: s.path,
        requested_by: principal.actor_id,
        review_ids: s.review_ids,
        rfp_id: i.rfp_id,
        due_at: s.due_at,
        expires_at: s.expires_at,
        count: words.count,
        topic: words.topic,
        body: words.body,
      });
      return {
        ok: true,
        message: `${mailed.sent ? `Sent ${n} to ${s.name}.` : `${n[0].toUpperCase()}${n.slice(1)} on ${s.name}'s new link.`} ${s.replaced ? "Their earlier link stopped working. " : ""}${linkNote(mailed, "Nothing was emailed: paste the link into your own email or text.")}`,
        path: s.path,
        expires_at: s.expires_at,
        emailed_to: mailed.sent ? mailed.to : null,
      };
    },
  }),

  /**
   * D-235, D-302. Open gates picked on Triage > Requirements go to the one person the press names (the dialog
   * pre-picks each row's suggested expert; nothing falls back to the Writer), one expert question per gate, all on each person's one link (D-212, D-273). The question's
   * words are the app's (`gateQuestion`), the press approves sending them, and a new link is shown once per person
   * under `packets`, which only the button and the card's maker read (`TOKEN_KEYS`). Deciding the gate stays a
   * person's act on its own form.
   */
  gate_ask_experts: defineAction({
    name: "gate_ask_experts",
    title: "Send gates to their experts",
    describe: "Sends open gates to the one person chosen, as expert questions on their link, each only to the gate's suggested expert unless a person chooses on the page.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1, { error: "Choose at least one gate." }).max(200).describe("The gates' requirement ids, from the RFP's requirements page."),
      sme_person_id: z.string({ error: "Choose who to ask." }).min(1, { error: "Choose who to ask." }).describe("The person on the People list to send these gates to. Required: nothing falls back to a row's Writer."),
      due: dueInput,
    }),
    person: [],
    preview: (i, { db, principal }) => {
      // D-302: Ask and agents send a gate only to the expert its subject area suggests.
      const plan = planGateAsk(db, { ...i, suggested_only: principal.via !== "button" });
      if (!plan.ok) return refuse("invalid_input", plan.message);
      if (!plan.items.length) return refuse("invalid_input", `Nothing to send. ${leftOut(plan.skipped)}`);
      const per = new Map<string, { name: string; n: number }>();
      for (const it of plan.items) {
        const p = per.get(it.person.person_id) ?? { name: it.person.name, n: 0 };
        p.n += 1;
        per.set(it.person.person_id, p);
      }
      const how = emailOn(db) ? "emailed" : "shown once to paste";
      const to = [...per.values()].map((p) => `${p.n === 1 ? "1 gate" : `${p.n} gates`} to ${p.name}`).join(", ");
      const refused = i.due ? dueRefusal(i.due) : null;
      if (refused) return refuse("invalid_input", refused);
      return {
        says: `Send ${to} as expert questions, under your name, on their expert links. ${dueSentence(sendDueAt(i.due, policy.sme.default_question_due_days.value))} A new link is ${how}.${plan.skipped.length ? ` ${leftOut(plan.skipped)}` : ""}`,
        shows: { gates: plan.items.map((it) => `${it.label} to ${it.person.name}`) },
        versions: Object.fromEntries(plan.items.map((it) => [`requirement_gates:${it.gate.gate_id}`, digest(it.gate.final_disposition, it.person.person_id)])),
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: async (i, { db, principal, forPerson }) => {
      const sent = askOnGates(db, { rfp_id: i.rfp_id, requirement_ids: i.requirement_ids, sme_person_id: i.sme_person_id, suggested_only: principal.via !== "button", due: i.due, actor_id: principal.actor_id });
      if (!sent.ok) return { ok: false, message: sent.message };
      if (!sent.sent.length) return { ok: false, message: `Nothing was sent. ${leftOut(sent.skipped)}` };
      const packets: { path: string; expires_at: string; reviewer: string; gates: number; emailed_to: string | null; again?: true }[] = [];
      const lines: string[] = [];
      for (const s of sent.sent) {
        const gates = s.labels.length === 1 ? `Gate ${s.labels[0]}` : `${s.labels.length} gates`;
        if (!s.path) {
          // D-470: they already have a link, so the gates are on it. The sender gets that link here to send again.
          const kept = linkAgain(db, { person_id: s.person_id, actor_id: principal.actor_id, sees: seesLink({ principal, forPerson }) });
          if (kept) {
            packets.push({ path: kept.path, expires_at: kept.expires_at, reviewer: s.name, gates: s.labels.length, emailed_to: null, again: true });
            lines.push(`${gates} ${s.labels.length === 1 ? "is" : "are"} on the link ${s.name} already has. Here it is, to send to them.`);
          } else {
            lines.push(`${gates} on ${s.name}'s expert link, which works until ${monthDay(s.expires_at)}. Tell them it is there.`);
          }
          continue;
        }
        const mailed = await emailLink(db, {
          kind: "expert_question",
          person_id: s.person_id,
          path: s.path,
          requested_by: principal.actor_id,
          review_ids: s.review_ids,
          rfp_id: i.rfp_id,
          due_at: s.due_at,
          expires_at: s.expires_at,
          topic: s.labels.length === 1 ? s.topic : `${s.labels.length} gates: can TSI meet them?`,
          body: s.labels.length === 1 ? s.body : `Gates ${s.labels.join(", ")} are on your link. Each says what the RFP asks and what we need to know.`,
        });
        packets.push({ path: s.path, expires_at: s.expires_at, reviewer: s.name, gates: s.labels.length, emailed_to: mailed.sent ? mailed.to : null });
        // The link's own note says to paste it when nothing was emailed, so the message doesn't say it twice.
        lines.push(`${gates} for ${s.name}: ${s.replaced ? "new link, and their earlier one stopped working." : "link made."} ${linkNote(mailed, "")}`.trim());
      }
      return { ok: true, message: [...lines, sent.skipped.length ? leftOut(sent.skipped) : ""].filter(Boolean).join(" "), packets };
    },
  }),

  /** What the expert said, pasted by a person. D-037: the reply is read against the question and its draft before it is recorded. */
  sme_answer_record: defineAction({
    name: "sme_answer_record",
    title: "Record an expert's answer",
    describe: "Records an expert's reply to their question, read first against the question and its draft.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      sme_question_id: z.string().min(1).describe("The question's id, from the RFP's Expert questions page (questions[].id)."),
      answer_text: z.string().describe("What the expert said, in their words."),
      expert_file_read_ids: z
        .array(z.string().min(1))
        .max(WRITER_FILE_LIMIT)
        .nullish()
        .describe("D-337b2: files the expert emailed that a writer added on this question (Expert questions' open question, files.files[].expert_file_read_id), recorded with this answer, or null for none."),
    }),
    // The expert's words are the record. The card shows Ask's wording of them beside the words they came
    // from (the person's message, or a record Ask read), the person may change it, and the press is their word that it's so.
    person: [],
    wording: [{ name: "answer_text", label: "The expert's answer" }],
    preview: (i, { db }) => {
      const q = questionOn(db, i);
      if (!q) return refuse("invalid_input", NO_SME_QUESTION);
      if (q.status === "withdrawn") return refuse("invalid_input", "This question is withdrawn, so it takes no answer.");
      if (!i.answer_text.trim()) return refuse("invalid_input", "Paste what the expert said.");
      const files = filesForRecord(db, { rfp_id: i.rfp_id, sme_question_id: q.sme_question_id, expert_file_read_ids: i.expert_file_read_ids ?? [] });
      if ("ok" in files) return refuse("invalid_input", files.message);
      return {
        says: `Record the expert's answer to the question ${aboutOf(db, q)}, read first against the question and its draft${files.length ? `, with ${files.length === 1 ? "the file" : "the files"} ${files.map((f) => f.file_name).join(", ")}` : ""}`,
        shows: { question: aboutOf(db, q), status: q.status, ...(files.length ? { files: files.map((f) => f.file_name) } : {}) },
        versions: { [`sme_questions:${q.sme_question_id}`]: digest(q.status, q.answer_text) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: async (i, { db, principal, gateway }) => {
      const question = questionOn(db, i);
      if (!question) return { ok: false, message: "No such question." };
      const g = gateway ?? (await import("@/lib/ai-gateway/index")).gateway;
      // D-337b2: every file is checked before anything is read or recorded; one that fails refuses them all.
      const files = filesForRecord(db, { rfp_id: i.rfp_id, sme_question_id: question.sme_question_id, expert_file_read_ids: i.expert_file_read_ids ?? [] });
      if ("ok" in files) return { ok: false, message: files.message };
      const reply_read = i.answer_text.trim() ? await readSmeReply(db, g, question, i.answer_text, `sme-reply-${question.sme_question_id}-${Date.now()}`) : null;
      // Checked again after the model call: a Remove pressed while it ran must not be recorded.
      const still = filesForRecord(db, { rfp_id: i.rfp_id, sme_question_id: question.sme_question_id, expert_file_read_ids: i.expert_file_read_ids ?? [] });
      if ("ok" in still) return { ok: false, message: still.message };
      const result = recordAnswer(db, {
        sme_question_id: question.sme_question_id,
        answer_text: i.answer_text,
        actor_id: principal.actor_id,
        reply_read,
        files: still.map((f) => ({ expert_file_read_id: f.expert_file_read_id, file_name: f.file_name })),
      });
      if (!result.ok) return { ok: false, message: result.error };
      markRecorded(db, still, question.sme_question_id);
      return { ok: true, message: "Answer recorded." };
    },
  }),
};

const NO_SME_QUESTION = "That expert question is not on this RFP. Read Expert questions again for its id.";

const questionOn = (db: Db, i: { rfp_id: string; sme_question_id: string }) =>
  db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.sme_question_id, i.sme_question_id), eq(sme_questions.rfp_id, i.rfp_id)))
    .get();

/**
 * An expert question as a card names it, in TSI's words: who it went to and the question it's about ("to Neil Carter about 4.2").
 * `person_id` names someone else to ask, for a question that names no one yet.
 */
function aboutOf(db: Db, q: typeof sme_questions.$inferSelect, person_id: string | null = q.sme_person_id): string {
  const who = person_id ? db.select({ name: people.name }).from(people).where(eq(people.person_id, person_id)).get()?.name : null;
  const r = q.requirement_id ? db.select({ source_label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.requirement_id, q.requirement_id)).get() : null;
  return [who ? `to ${who}` : `on ${area(q.domain)}`, r ? `about ${nameOf(r)}` : null].filter(Boolean).join(" ");
}

const WHY: Record<GateAskSkipped["why"], string> = { decided: "already decided", already_asked: "already out to them", not_a_gate: "not a gate", not_suggested: "not the gate's suggested expert, so a person picks on Requirements" };

/** "Left out: 4.2 (no owner), 4.5 (already decided)." */
function leftOut(skipped: GateAskSkipped[]): string {
  if (!skipped.length) return "";
  return `Left out: ${skipped.map((s) => `${s.label} (${WHY[s.why]})`).join(", ")}.`;
}
