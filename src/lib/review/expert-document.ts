import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { expert_documents, package_items, people, requirement_gates, requirements, review_requests, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { addRequirement } from "@/lib/extract/edit";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { headingPaths, headingWords, inDocumentOrder } from "@/lib/extract/outline";
import { closedRefusal } from "@/lib/draft/draft";
import { labelFixer } from "@/lib/rfp/source-label";
import { assignQuestionOwners } from "@/lib/write/owners";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { makeExpertRequest, openDeskFor, type DeskRow } from "./expert-desk";
import { gateQuestion } from "./gate-ask";
import { approveDispatch, QUESTION_BODY_MAX, QUESTION_SUBJECT_MAX } from "./sme";

/**
 * D-270. A file, or one heading's section of it, sent whole to one expert (Nikki, 21 Oct: IT should
 * see the UCLA data security appendix in one pass, not a batch of gates then a batch of questions).
 *
 * Nothing new is routed: the rows take the person as owner (D-205), so an instruction becomes their
 * gate (D-209), and each open gate and each question goes out as its own expert question on the
 * person's one link for the RFP (D-212), in the app's words, never a model's. The `expert_documents`
 * row only groups them, so the link can show them together in the document's order. A file not read
 * for requirements has no rows: it goes as one gate row the sender adds ("Accept <file> as written"),
 * which the compliance matrix holds open until someone decides it, with the file to open beside it.
 */

export type DocumentTarget = { package_item_id: string; heading_requirement_id?: undefined } | { heading_requirement_id: string; package_item_id?: undefined };

type Row = typeof requirements.$inferSelect;
type Person = typeof people.$inferSelect;
export type ExpertDocumentRow = typeof expert_documents.$inferSelect;

export interface DocumentItem {
  requirement: Row;
  label: string;
  /** A gate asks "can TSI meet this?"; a question asks for the words the response needs. */
  kind: "gate" | "question";
}

export interface DocumentPlan {
  title: string;
  mode: "items" | "whole_file";
  package_item_id: string | null;
  heading_requirement_id: string | null;
  person: Person;
  /** Every row of the range, in the document's order: what the link shows around the items. */
  rows: Row[];
  items: DocumentItem[];
  /** Rows someone else owns: left with them unless the sender moves them. */
  owned_elsewhere: Array<{ requirement: Row; label: string; owner_id: string; owner: string }>;
  /** Rows already out to this person and still open: they join the document as they are. */
  already: DocumentItem[];
  /** Gates someone already decided: shown as read-only. */
  decided: string[];
}

const OPEN = ["pending_dispatch_approval", "approved_for_dispatch", "awaiting_response", "overdue"] as const;

/** The words an expert reads for a question row: the RFP's question, and what their answer is for. */
export function documentQuestion(label: string, text: string): { subject: string; body: string } {
  const words = expertQuestionText(text);
  const head = words.replace(/\s+/g, " ");
  return {
    subject: `${label}: ${head}`.slice(0, QUESTION_SUBJECT_MAX),
    body: `The RFP asks:\n\n${words}\n\nAnswer in your own words. The writer uses your answer for TSI's response.`.slice(0, QUESTION_BODY_MAX),
  };
}

/** What the expert reads for a whole file: the file itself is beside it on the link. */
export function wholeFileQuestion(title: string): { subject: string; body: string } {
  return {
    subject: `${title}: can TSI accept it as written?`.slice(0, QUESTION_SUBJECT_MAX),
    body: `Open the document and read it through. Can TSI meet everything it asks, as written? If not, say which parts and what it would take.`,
  };
}

/** The row a whole file goes as, when it wasn't read for requirements. */
export const wholeFileText = (title: string) => `Accept "${title}" as written.`;

function fileName(db: Db, package_item_id: string): string | null {
  const f = db.select({ name: package_items.normalized_display_name, original: package_items.original_filename, rfp: package_items.rfp_id }).from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  return f ? (f.name || f.original || "the file").replace(/\.(pdf|docx?|xlsx?)$/i, "") : null;
}

/** The rows a target covers, in document order, and what to call it. */
function rangeOf(db: Db, rfp_id: string, target: DocumentTarget): { ok: true; rows: Row[]; title: string; package_item_id: string | null; heading: Row | null } | { ok: false; message: string } {
  const all = inDocumentOrder(db, rfp_id);
  const files = fileOfRows(db, rfp_id, all);
  const fix = labelFixer(db, rfp_id);
  if (target.package_item_id) {
    const name = fileName(db, target.package_item_id);
    const own = db.select({ rfp: package_items.rfp_id }).from(package_items).where(eq(package_items.package_item_id, target.package_item_id)).get();
    if (!name || own?.rfp !== rfp_id) return { ok: false, message: "That file isn't on this RFP. Reload and try again." };
    return { ok: true, rows: all.filter((r) => files.get(r.requirement_id) === target.package_item_id), title: name, package_item_id: target.package_item_id, heading: null };
  }
  const heading = all.find((r) => r.requirement_id === target.heading_requirement_id);
  if (!heading || heading.kind !== "heading") return { ok: false, message: "Pick a heading on this RFP's requirements." };
  const paths = headingPaths(all);
  const rows = all.filter((r) => r.requirement_id === heading.requirement_id || (paths.get(r.requirement_id) ?? []).some((h) => h.requirement_id === heading.requirement_id));
  const file = files.get(heading.requirement_id) ?? null;
  const words = headingWords(heading, fix);
  const name = file ? fileName(db, file) : null;
  return { ok: true, rows, title: name ? `${name}, ${words}` : words, package_item_id: file, heading };
}

/** What a send would do, read without writing: the card and the dialog say it before anything goes. */
export function planDocumentSend(db: Db, input: { rfp_id: string; target: DocumentTarget; person_id: string }): { ok: true; plan: DocumentPlan } | { ok: false; message: string } {
  const person = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!person) return { ok: false, message: "That person isn't on People." };
  const range = rangeOf(db, input.rfp_id, input.target);
  if (!range.ok) return range;
  const base = { title: range.title, package_item_id: range.package_item_id, heading_requirement_id: range.heading?.requirement_id ?? null, person, rows: range.rows };
  const ownable = range.rows.filter((r) => OWNABLE_KINDS.includes(r.kind));
  if (!ownable.length) {
    if (range.heading) return { ok: false, message: "Nothing under that heading takes an answer or a decision." };
    return { ok: true, plan: { ...base, mode: "whole_file", items: [], owned_elsewhere: [], already: [], decided: [] } };
  }
  const fix = labelFixer(db, input.rfp_id);
  const ids = ownable.map((r) => r.requirement_id);
  const gates = new Map(db.select().from(requirement_gates).where(inArray(requirement_gates.requirement_id, ids)).all().map((g) => [g.requirement_id, g] as const));
  const out = new Set(
    db
      .select({ id: sme_questions.requirement_id })
      .from(sme_questions)
      .where(and(eq(sme_questions.rfp_id, input.rfp_id), eq(sme_questions.sme_person_id, person.person_id), inArray(sme_questions.status, [...OPEN])))
      .all()
      .map((q) => q.id),
  );
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const plan: DocumentPlan = { ...base, mode: "items", items: [], owned_elsewhere: [], already: [], decided: [] };
  for (const r of ownable) {
    const label = fix(r.source_label) ?? `#${r.ordinal + 1}`;
    const g = gates.get(r.requirement_id);
    // An instruction becomes a gate when it takes the owner (D-209); one recorded Not a gate stays settled.
    const kind: DocumentItem["kind"] | null = g ? (g.final_disposition === "not_a_gate" ? null : "gate") : r.kind === "instruction" ? "gate" : "question";
    if (!kind) continue;
    if (g && kind === "gate" && (g.final_disposition !== "unresolved" || g.decided_by)) {
      plan.decided.push(label);
      continue;
    }
    if (r.proposed_domain_owner_id && r.proposed_domain_owner_id !== person.person_id) {
      plan.owned_elsewhere.push({ requirement: r, label, owner_id: r.proposed_domain_owner_id, owner: names.get(r.proposed_domain_owner_id) ?? "someone else" });
      continue;
    }
    (out.has(r.requirement_id) ? plan.already : plan.items).push({ requirement: r, label, kind });
  }
  return { ok: true, plan };
}

export interface DocumentSent {
  document: ExpertDocumentRow;
  person: Person;
  /** Items put on the link by this send, and items already out to them that joined it. */
  sent: number;
  joined: number;
  /** Rows left with their owners. */
  left: string[];
  path: string | null;
  desk: DeskRow;
  replaced: boolean;
  review_ids: string[];
  due_at: string | null;
}

export type DocumentSendResult = { ok: true; result: DocumentSent } | { ok: false; message: string };

/**
 * Sends the target to the person. `move` takes rows someone else owns to them too; without it those
 * stay with their owner and off the document. A target with nothing left to send refuses.
 */
export function sendDocument(db: Db, input: { rfp_id: string; target: DocumentTarget; person_id: string; actor_id: string; move?: boolean; now?: Date }): DocumentSendResult {
  if (!input.actor_id) return { ok: false, message: "Sending to an expert needs a named person." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const planned = planDocumentSend(db, input);
  if (!planned.ok) return planned;
  const plan = planned.plan;
  const moving = input.move ? plan.owned_elsewhere.map((o) => ({ requirement: o.requirement, label: o.label, kind: (o.requirement.kind === "question" ? "question" : "gate") as DocumentItem["kind"] })) : [];
  if (plan.mode === "items" && !plan.items.length && !moving.length && !plan.already.length) {
    return { ok: false, message: plan.owned_elsewhere.length ? "Every row there belongs to someone else. Move them to send it." : "Nothing there is open to send: every gate is decided." };
  }
  try {
    const result = db.transaction((): DocumentSent => {
      let items = [...plan.items, ...moving];
      if (plan.mode === "whole_file") {
        const added = addRequirement(db, { rfp_id: input.rfp_id, actor_id: input.actor_id, text: wholeFileText(plan.title), label: null, mandatory_level: "mandatory", kind: "instruction" });
        if (!added.ok || !added.requirement_id) throw new Error(added.ok ? "The row wasn't added." : added.message);
        const row = db.select().from(requirements).where(eq(requirements.requirement_id, added.requirement_id)).get()!;
        items = [{ requirement: row, label: "Whole document", kind: "gate" }];
      }
      // The owner first: an instruction routed to someone becomes the gate they confirm (D-209).
      const owning = items.filter((i) => i.requirement.proposed_domain_owner_id !== plan.person.person_id).map((i) => i.requirement.requirement_id);
      if (owning.length) {
        const owned = assignQuestionOwners(db, { rfp_id: input.rfp_id, scope: { kind: "rows", requirement_ids: owning }, owner_id: plan.person.person_id, actor_id: input.actor_id, reason: `Sent to ${plan.person.name} with ${plan.title}` });
        if (!owned.ok) throw new Error(owned.error);
      }
      const document = db
        .insert(expert_documents)
        .values({
          rfp_id: input.rfp_id,
          person_id: plan.person.person_id,
          package_item_id: plan.package_item_id,
          heading_requirement_id: plan.heading_requirement_id,
          title: plan.title,
          mode: plan.mode,
          created_by: input.actor_id,
          created_at: (input.now ?? new Date()).toISOString(),
        })
        .returning()
        .get();
      const gates = new Map(
        db
          .select()
          .from(requirement_gates)
          .where(inArray(requirement_gates.requirement_id, items.map((i) => i.requirement.requirement_id)))
          .all()
          .map((g) => [g.requirement_id, g] as const),
      );
      let desk: DeskRow | null = null;
      let path: string | null = null;
      let replaced = false;
      let due_at: string | null = null;
      const review_ids: string[] = [];
      for (const it of items) {
        const r = it.requirement;
        const gate = gates.get(r.requirement_id);
        const words = plan.mode === "whole_file" ? wholeFileQuestion(plan.title) : it.kind === "gate" ? gateQuestion(it.label, r.requirement_text) : documentQuestion(it.label, r.requirement_text);
        const drafted = db
          .insert(sme_questions)
          .values({ rfp_id: input.rfp_id, requirement_id: r.requirement_id, response_item_id: null, domain: gate?.gate_category ?? r.category, sme_person_id: plan.person.person_id, subject: words.subject, body: words.body, status: "pending_dispatch_approval", expert_document_id: document.expert_document_id })
          .returning()
          .get();
        recordEvent(db, {
          correlation_id: `sme-${drafted.sme_question_id}`,
          rfp_id: input.rfp_id,
          event_type: "sme_question.drafted",
          actor_type: "user",
          actor_id: input.actor_id,
          previous_state: "draft",
          new_state: "pending_dispatch_approval",
          related_object_type: "sme_question",
          related_object_id: drafted.sme_question_id,
          metadata: { domain: drafted.domain, routing: "picked", recipient_name: plan.person.name, requirement_id: r.requirement_id, ...(gate ? { gate_id: gate.gate_id } : {}), from: "document", expert_document_id: document.expert_document_id },
        });
        const approved = approveDispatch(db, { sme_question_id: drafted.sme_question_id, approved_by: input.actor_id });
        if (!approved.ok) throw new Error(approved.error);
        due_at ??= approved.question.due_at;
        const link = makeExpertRequest(db, { target_type: "sme_question", target_id: drafted.sme_question_id, reviewer_person_id: plan.person.person_id, requested_by: input.actor_id, requested_action: words.subject, due_at: approved.question.due_at, now: input.now });
        if (!link.ok) throw new Error(link.message);
        review_ids.push(link.request.review_id);
        desk = link.desk;
        // A link made earlier in this send is the one they get.
        path ??= link.path;
        replaced ||= link.replaced;
      }
      recordEvent(db, {
        correlation_id: document.expert_document_id,
        rfp_id: input.rfp_id,
        event_type: "expert_document.sent",
        actor_type: "user",
        actor_id: input.actor_id,
        previous_state: null,
        new_state: "sent",
        reason: null,
        related_object_type: "expert_document",
        related_object_id: document.expert_document_id,
        metadata: { person_id: plan.person.person_id, recipient_name: plan.person.name, title: plan.title, mode: plan.mode, items: items.length, joined: plan.already.length, moved: moving.length, package_item_id: plan.package_item_id, heading_requirement_id: plan.heading_requirement_id },
      });
      // Questions already out to them join the document as they are: same words, same link.
      const joining = plan.already.map((a) => a.requirement.requirement_id);
      if (joining.length)
        db.update(sme_questions)
          .set({ expert_document_id: document.expert_document_id })
          .where(and(eq(sme_questions.rfp_id, input.rfp_id), eq(sme_questions.sme_person_id, plan.person.person_id), inArray(sme_questions.requirement_id, joining), inArray(sme_questions.status, [...OPEN])))
          .run();
      if (!desk) {
        // Only questions already out to them: their link has them, so the document goes on it as it is.
        desk = openDeskFor(db, input.rfp_id, plan.person.person_id);
        if (!desk) throw new Error(`${plan.person.name} has no open link for this RFP. Send one of the questions again to make one.`);
      }
      return { document, person: plan.person, sent: items.length, joined: joining.length, left: input.move ? [] : plan.owned_elsewhere.map((o) => o.label), path, desk, replaced, review_ids, due_at };
    });
    return { ok: true, result };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "It wasn't sent. Try again." };
  }
}
