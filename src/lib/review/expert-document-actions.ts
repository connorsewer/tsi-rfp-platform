import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, seesLink } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { expert_documents, people, sme_questions } from "@/lib/domain/schema";
import { emailLink, linkNote } from "@/lib/email/send";
import { emailOn } from "@/lib/email/setting";
import { monthDay } from "@/lib/format/date";
import { policy } from "@/config/policy";
import { dueInput, dueRefusal, dueSentence, sendDueAt } from "./due-choice";
import { LOST_LINK } from "./link-words";
import { makeExpertRequest } from "./expert-desk";
import { linkAgain } from "./expert-page";
import { planDocumentSend, sendDocument, type AskKind, type DocumentPlan, type DocumentTarget, type OthersRows } from "./expert-document";
import { closeDocument } from "./expert-document-view";
import { askKind } from "./ask-kinds";

/**
 * D-270. Send a file, or a heading's section, whole to one expert; close the review; make a new link
 * when the person lost theirs. Sending is a person's press (class confirm): Ask may offer it on a card,
 * and never answers or decides for the expert. The link shows once, under `packets`, like D-235's.
 */

const rfp_id = z.string().min(1).describe("The RFP's id.");

const SendInput = z.object({
  rfp_id,
  package_item_id: z.string().min(1).nullish().describe("The file to send whole, from the RFP's Files page. Null when sending a heading's section."),
  heading_requirement_id: z.string().min(1).nullish().describe("A heading's requirement id, to send only its section. Null when sending a whole file."),
  sme_person_id: z.string().min(1).describe("The person on People who reviews it."),
  others: z.enum(["add", "move"]).nullish().describe("Rows someone else owns: add puts them on this person's link too and keeps their owner; move makes this person their owner; or null for add."),
  ask_kind: z.enum(["answer_and_confirm", "confirm_only"]).nullish().describe("answer_and_confirm (the default): questions to answer and gates to confirm, row by row; confirm_only: one confirm for the whole range, nothing to answer; or null for answer_and_confirm."),
  due: dueInput,
});
type SendInput = z.output<typeof SendInput>;

function targetOf(i: SendInput): DocumentTarget | null {
  if (i.package_item_id && !i.heading_requirement_id) return { package_item_id: i.package_item_id };
  if (i.heading_requirement_id && !i.package_item_id) return { heading_requirement_id: i.heading_requirement_id };
  return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the send would put on the person's link, in the words the dialog and the card share. */
export function sendSummary(plan: DocumentPlan, others: OthersRows, ask_kind: AskKind = "answer_and_confirm"): { total: number; gates: number; questions: number; says: string } {
  const first = plan.person.name.split(" ")[0];
  // D-312: nothing in the section to answer or decide, so it goes as one gate row under its heading.
  if (plan.adds_gate && plan.covers_section) return { total: 1, gates: 1, questions: 0, says: `Add one gate row under its heading, "Accept ${plan.adds_gate.title} as written", owned by ${plan.person.name}, and ask ${first} that one thing on their expert link, with the section's rows to read. When the gate passes, every mandatory row in the section with no gate of its own counts as met.` };
  if (plan.adds_gate) return { total: 1, gates: 1, questions: 0, says: `Nothing in ${plan.title} is a gate or a question, so add one gate row under its heading, "Accept ${plan.adds_gate.title} as written", owned by ${plan.person.name}, and put it on their expert link with the section's rows to read.` };
  if (plan.one_ask) {
    const names = [...new Set(plan.owned_elsewhere.map((o) => o.owner))];
    const owners = names.length === 1 ? ` ${names[0]} owns the gate and is asked too. ${first} is asked as well.` : names.length ? ` ${names.join(" and ")} own the gate and are asked too. ${first} is asked as well.` : "";
    const open = plan.items.length + plan.owned_elsewhere.length + plan.already.length;
    return { total: open ? 1 : 0, gates: open ? 1 : 0, questions: 0, says: `Ask ${plan.person.name} one thing on their expert link: can TSI accept ${plan.title} as written? ${first} sees the section's rows to read.${others !== "move" ? owners : ""}` };
  }
  if (askKind(ask_kind).coversGates && plan.mode === "items") {
    const open = plan.items.length + plan.owned_elsewhere.length + plan.already.length;
    return { total: open ? 1 : 0, gates: open ? 1 : 0, questions: 0, says: `Ask ${plan.person.name} one thing on their expert link: can TSI meet everything in ${plan.title}? ${first} sees its rows for context and answers nothing else; no row changes owner.` };
  }
  const moving = others !== "leave" ? plan.owned_elsewhere : [];
  const gates = plan.items.filter((i) => i.kind === "gate").length + moving.filter((o) => o.requirement.kind !== "question").length + (plan.mode === "whole_file" ? 1 : 0);
  const questions = plan.items.filter((i) => i.kind === "question").length + moving.filter((o) => o.requirement.kind === "question").length;
  const total = gates + questions + plan.already.length;
  const parts = [gates ? `${plural(gates, "gate")} (${first} sees "Can TSI meet this?")` : null, questions ? plural(questions, "question") : null, plan.already.length ? `${plural(plan.already.length, "item")} already on their link` : null].filter(Boolean).join(", ");
  const says =
    plan.mode === "whole_file"
      ? `Add one gate row, "Accept ${plan.title} as written", owned by ${plan.person.name}, and put it on their expert link with the file to open beside it.`
      : `Put ${plural(total, "thing")} from ${plan.title} on ${plan.person.name}'s expert link, in the document's order: ${parts}.`;
  const owners = [...new Set(plan.owned_elsewhere.map((o) => o.owner))].join(" and ");
  const left = others === "leave" && plan.owned_elsewhere.length ? ` ${plural(plan.owned_elsewhere.length, "row")} that belong to someone else stay with them.` : "";
  const added = others === "add" && plan.owned_elsewhere.length ? ` ${plural(plan.owned_elsewhere.length, "row")} ${owners} has stay with ${owners} too.` : "";
  const moved = others === "move" && plan.owned_elsewhere.length ? ` ${plural(plan.owned_elsewhere.length, "row")} become ${plan.person.name.split(" ")[0]}'s, moved from their owners.` : "";
  return { total, gates, questions, says: `${says}${left}${added}${moved}` };
}

export const EXPERT_DOCUMENT_ACTIONS = {
  expert_document_send: defineAction({
    name: "expert_document_send",
    title: "Send a document to an expert",
    describe: "Sends a file, or a heading's section of it, to one expert: its gates and questions go on their one expert link, in the document's order.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "expert_document_close" },
    input: SendInput,
    person: [],
    preview: (i, { db }) => {
      const target = targetOf(i);
      if (!target) return refuse("invalid_input", "Choose a file or a heading, not both.");
      const planned = planDocumentSend(db, { rfp_id: i.rfp_id, target, person_id: i.sme_person_id, ask_kind: i.ask_kind ?? "answer_and_confirm" });
      if (!planned.ok) return refuse("invalid_input", planned.message);
      const s = sendSummary(planned.plan, i.others ?? "add", i.ask_kind ?? "answer_and_confirm");
      if (!s.total) return refuse("invalid_input", "Nothing there is open to send.");
      const how = emailOn(db) ? "emailed" : "shown once to send yourself";
      const refused = i.due ? dueRefusal(i.due) : null;
      if (refused) return refuse("invalid_input", refused);
      return {
        says: `${s.says} ${dueSentence(sendDueAt(i.due, policy.sme.default_question_due_days.value))} A new link is ${how}.`,
        shows: { document: planned.plan.title, to: planned.plan.person.name, items: s.total },
        versions: { [`expert_documents:${i.rfp_id}:${i.sme_person_id}`]: digest(planned.plan.items.length, planned.plan.owned_elsewhere.length, planned.plan.already.length) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: async (i, { db, principal, forPerson }) => {
      const target = targetOf(i);
      if (!target) return { ok: false, message: "Choose a file or a heading, not both." };
      const sent = sendDocument(db, { rfp_id: i.rfp_id, target, person_id: i.sme_person_id, actor_id: principal.actor_id, others: i.others ?? "add", ask_kind: i.ask_kind ?? "answer_and_confirm", due: i.due });
      if (!sent.ok) return { ok: false, message: sent.message };
      const r = sent.result;
      const first = r.person.name.split(" ")[0];
      const left = r.left.length ? ` ${plural(r.left.length, "row")} stayed with their owners.` : "";
      if (!r.path) {
        // D-470: the sender gets that link here to send again, when Signet kept it.
        const kept = linkAgain(db, { person_id: r.person.person_id, actor_id: principal.actor_id, sees: seesLink({ principal, forPerson }) });
        if (kept) return { ok: true, message: `Sent. It is on the link ${first} already has. Here it is, to send to ${first}.${left}`, packets: [{ path: kept.path, expires_at: kept.expires_at, reviewer: r.person.name, gates: r.sent, emailed_to: null, again: true as const }] };
      }
      if (!r.path) return { ok: true, message: `Sent. It is on the expert link ${first} already has, which works until ${monthDay(r.expires_at)}. Tell ${first} it is there.${left}` };
      const mailed = await emailLink(db, {
        kind: "expert_question",
        person_id: r.person.person_id,
        path: r.path,
        requested_by: principal.actor_id,
        review_ids: r.review_ids,
        rfp_id: i.rfp_id,
        due_at: r.due_at,
        expires_at: r.expires_at,
        topic: `${r.document.title}: please review`,
        body: `${r.document.title} is on your link, in the document's order. Answer each item there; your answers save as you go.`,
      });
      const packets = [{ path: r.path, expires_at: r.expires_at, reviewer: r.person.name, gates: r.sent, emailed_to: mailed.sent ? mailed.to : null }];
      return {
        ok: true,
        message: `Sent to ${r.person.name}.${r.replaced ? ` ${first}'s earlier link stopped working.` : ""} ${linkNote(mailed, `Send ${first} the link yourself. ${LOST_LINK}`)}${left}`.trim(),
        packets,
      };
    },
  }),

  expert_document_close: defineAction({
    name: "expert_document_close",
    title: "Close an expert's document review",
    describe: "Closes the review of a document sent to an expert: their page turns read only, and items they have not answered come off their link.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, expert_document_id: z.string().min(1).describe("The document's id, from the RFP's Requirements page (sent_to_experts[].id).") }),
    preview: (i, { db }) => {
      const doc = docOn(db, i);
      if (!doc) return refuse("invalid_input", NO_DOCUMENT);
      if (doc.closed_at) return refuse("invalid_input", "That review is already closed.");
      const open = openCount(db, doc.expert_document_id, doc.person_id);
      return {
        says: `Close the review of ${doc.title}. The expert's page turns read only${open ? `, and ${plural(open, "unanswered item")} come off their link` : ""}.`,
        shows: { document: doc.title, unanswered: open },
        versions: { [`expert_documents:${doc.expert_document_id}`]: digest(doc.closed_at, doc.finished_at) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: (i, { db, principal }) => {
      const r = closeDocument(db, { rfp_id: i.rfp_id, expert_document_id: i.expert_document_id, actor_id: principal.actor_id });
      return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message };
    },
  }),

  expert_document_new_link: defineAction({
    name: "expert_document_new_link",
    title: "Make a new expert link for a document",
    describe: "Makes a new link for the expert a document was sent to, when theirs is lost, and stops their earlier link.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, expert_document_id: z.string().min(1).describe("The document's id, from the RFP's Requirements page (sent_to_experts[].id).") }),
    person: [],
    preview: (i, { db }) => {
      const doc = docOn(db, i);
      if (!doc) return refuse("invalid_input", NO_DOCUMENT);
      if (doc.closed_at) return refuse("invalid_input", "That review is closed, so it needs no link.");
      if (!anyOpen(db, doc.expert_document_id, doc.person_id)) return refuse("invalid_input", "Nothing on it is waiting, so it needs no link.");
      return { says: `Make a new link for ${doc.title}. Their earlier link stops working, for everything on it, on every RFP.`, shows: { document: doc.title }, versions: { [`expert_documents:${doc.expert_document_id}`]: digest(doc.closed_at) } };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`],
    run: async (i, { db, principal }) => {
      const doc = docOn(db, i);
      if (!doc) return { ok: false, message: NO_DOCUMENT };
      const q = anyOpen(db, doc.expert_document_id, doc.person_id);
      if (!q) return { ok: false, message: "Nothing on it is waiting, so it needs no link." };
      // Routing an item already out to them again replaces their link (D-212).
      const link = makeExpertRequest(db, { target_type: "sme_question", target_id: q.sme_question_id, reviewer_person_id: doc.person_id, requested_by: principal.actor_id, due_at: q.due_at });
      if (!link.ok || !link.path) return { ok: false, message: link.ok ? "No new link was made." : link.message };
      const mailed = await emailLink(db, { kind: "expert_question", person_id: doc.person_id, path: link.path, requested_by: principal.actor_id, review_ids: [link.request.review_id], rfp_id: i.rfp_id, due_at: q.due_at, expires_at: link.expires_at, topic: `${doc.title}: your new link`, body: `Your earlier link stopped working. ${doc.title} is on this one.` });
      return {
        ok: true,
        message: `New link made; the earlier one stopped working. ${linkNote(mailed, `Send it yourself. ${LOST_LINK}`)}`,
        packets: [{ path: link.path, expires_at: link.expires_at, reviewer: personName(db, doc.person_id), gates: 0, emailed_to: mailed.sent ? mailed.to : null }],
      };
    },
  }),
};

const NO_DOCUMENT = "That document is not on this RFP. Reload and try again.";

function docOn(db: Db, i: { rfp_id: string; expert_document_id: string }) {
  const d = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, i.expert_document_id)).get();
  return d && d.rfp_id === i.rfp_id ? d : null;
}

const WAITING = new Set(["awaiting_response", "overdue", "approved_for_dispatch"]);

function anyOpen(db: Db, expert_document_id: string, person_id: string) {
  return db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, expert_document_id)).all().find((q) => q.sme_person_id === person_id && WAITING.has(q.status)) ?? null;
}

function openCount(db: Db, expert_document_id: string, person_id: string): number {
  return db.select().from(sme_questions).where(eq(sme_questions.expert_document_id, expert_document_id)).all().filter((q) => q.sme_person_id === person_id && WAITING.has(q.status)).length;
}

const personName = (db: Db, person_id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, person_id)).get()?.name ?? "the expert";
