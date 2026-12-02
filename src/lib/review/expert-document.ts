import { and, eq, inArray } from "drizzle-orm";
import { settleRfp } from "./gate-verdicts";
import type { Db } from "@/lib/domain/db";
import { expert_documents, package_items, people, requirement_gates, requirements, sme_questions } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { addRequirement } from "@/lib/extract/edit";
import { fileOfRows } from "@/lib/extract/list-confirm";
import { headingPathLine, headingPaths, headingWords, inDocumentOrder } from "@/lib/extract/outline";
import { closedRefusal } from "@/lib/draft/draft";
import { labelFixer } from "@/lib/rfp/source-label";
import { expertState, writeExpertFor } from "@/lib/write/expert-undo";
import { GATEABLE_KINDS, listedGate } from "@/lib/extract/gateable";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { makeExpertRequest, openDeskFor } from "./expert-desk";
import { openPageFor, pageLapsed } from "./expert-page";
import { gateQuestion } from "./gate-ask";
import { approveDispatch, QUESTION_BODY_MAX, QUESTION_SUBJECT_MAX } from "./sme";
import { dueRefusal } from "./due-choice";
import { sectionGates, wholeFileText } from "./section-gate";
import { rowsAsWords } from "@/lib/text/rich";
import { askKind } from "./ask-kinds";
import { rowNamer } from "@/lib/extract/row-name";

export { sectionGates, wholeFileText };

/**
 * D-270. A file, or one heading's section of it, sent whole to one expert (Nikki, 21 Oct: IT should
 * see the UCLA data security appendix in one pass, not a batch of gates then a batch of questions).
 *
 * Nothing new is routed: the rows take the person as owner (D-205), so an instruction becomes their
 * gate (D-209), and each open gate and each question goes out as its own expert question on the
 * person's one link (D-212, D-273), in the app's words, never a model's. The `expert_documents`
 * row only groups them, so the link can show them together in the document's order. A file not read
 * for requirements has no rows: it goes as one gate row the sender adds ("Accept <file> as written"),
 * which the compliance matrix holds open until someone decides it, with the file to open beside it.
 * D-312: a heading's section with nothing to answer or decide (Nikki, UCLA 7.3: Boilerplate (a) to (c))
 * goes the same way: one gate row is added under its heading, and the section's rows show beside it.
 *
 * Several people can hold the same file or section, one `expert_documents` row each (Nikki: UCLA's
 * Article 8 goes to IT and to Compliance). A gate someone else confirms stays theirs unless the sender
 * moves it; `others: "add"` puts it on this person's link too, without taking it from its owner.
 * D-302: a question is only asked. Sending it never touches its Writer, whoever that is.
 * A person asked only to confirm (`confirm_only`) gets one item for the whole range, and owns nothing.
 */

export type DocumentTarget = { package_item_id: string; heading_requirement_id?: undefined } | { heading_requirement_id: string; package_item_id?: undefined };

type Row = typeof requirements.$inferSelect;
type Person = typeof people.$inferSelect;
export type ExpertDocumentRow = typeof expert_documents.$inferSelect;
export type AskKind = ExpertDocumentRow["ask_kind"];
/** What happens to rows someone else owns: they stay with them, this person gets them too, or they move. */
export type OthersRows = "leave" | "add" | "move";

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
  /** Gates someone else confirms: left with them unless the sender moves them. Questions are never here (D-302). */
  owned_elsewhere: Array<{ requirement: Row; label: string; owner_id: string; owner: string }>;
  /** Rows already out to this person and still open: they join the document as they are. */
  already: DocumentItem[];
  /** Gates someone already decided: shown as read-only. */
  decided: string[];
  /** D-312: a section with nothing to answer or decide: the one gate row the send adds under its heading. */
  adds_gate: { text: string; title: string } | null;
  /** D-312: rows an earlier send added for a section, by id, with their heading's words: asked in the section's words. */
  section_gates: Record<string, string>;
  /** D-312: the send asks one thing about a section of boilerplate, so "only confirm" asks it the same way. */
  one_ask: boolean;
  /** D-353: "only confirm" on a section with no gate: the added gate row stands for the section's mandatory rows. */
  covers_section: boolean;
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

/** What a person asked only to confirm reads: one item for the whole range, the rows beside it. */
export function confirmOnlyQuestion(title: string): { subject: string; body: string } {
  return {
    subject: `${title}: can TSI meet everything in this section?`.slice(0, QUESTION_SUBJECT_MAX),
    body: `Read the section through; the RFP's words are below the question. Can TSI meet everything it asks, as written? If not, say which part and what it would take.`,
  };
}

/** What the expert reads for a section that goes as one gate row (D-312): its rows are beside it. */
export function sectionQuestion(title: string): { subject: string; body: string } {
  return {
    subject: `${title}: can TSI accept it as written?`.slice(0, QUESTION_SUBJECT_MAX),
    body: `Read the section through; the RFP's words are below the question. Can TSI meet everything it asks, as written? If not, say which parts and what it would take.`,
  };
}

/**
 * D-353: whether "only confirm" on a heading's section adds one gate row for it: the section holds a mandatory
 * instruction, none of its rows is a gate (or each was recorded Not a gate), and no gate row was added for this heading before.
 */
export function confirmAddsGate<T extends Row>(rows: T[], heading: T, gates: Map<string, { final_disposition: string }>, label: (h: T) => string | null): boolean {
  // Only a mandatory instruction is something the row can stand for; questions still need their answers.
  if (!rows.some((r) => r.kind === "instruction" && r.mandatory_level === "mandatory")) return false;
  // A gate in the section, open or decided, is asked about as it is (D-271): a new expert reopens a pass.
  if (rows.some((r) => GATEABLE_KINDS.includes(r.kind) && listedGate(gates.get(r.requirement_id)?.final_disposition))) return false;
  const paths = headingPaths(rows);
  if ([...sectionGates(rows, label).keys()].some((id) => paths.get(id)?.at(-1)?.requirement_id === heading.requirement_id)) return false;
  // The row goes straight under the heading. A heading that holds the next one only because it sits right
  // before it (outline.ts `holds`, "beside") would lose it, and its rows with it: no row then.
  const [first, ...rest] = rows;
  const placed = headingPaths([first, { ...first, requirement_id: `${first.requirement_id}:gate`, kind: "instruction" as const, source_label: null, heading_level: null }, ...rest]);
  return rest.every((r) => placed.get(r.requirement_id)?.some((h) => h.requirement_id === heading.requirement_id));
}


function fileName(db: Db, package_item_id: string): string | null {
  const f = db.select({ name: package_items.normalized_display_name, original: package_items.original_filename, rfp: package_items.rfp_id }).from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  return f ? (f.name || f.original || "the file").replace(/\.(pdf|docx?|xlsx?)$/i, "") : null;
}

/** The rows a target covers, in document order, and what to call it. */
export function rangeOf(db: Db, rfp_id: string, target: DocumentTarget): { ok: true; rows: Row[]; title: string; package_item_id: string | null; heading: Row | null } | { ok: false; message: string } {
  const all = inDocumentOrder(db, rfp_id);
  const files = fileOfRows(db, rfp_id, all);
  const fix = labelFixer(db, rfp_id);
  if (target.package_item_id) {
    const name = fileName(db, target.package_item_id);
    const own = db.select({ rfp: package_items.rfp_id }).from(package_items).where(eq(package_items.package_item_id, target.package_item_id)).get();
    if (!name || own?.rfp !== rfp_id) return { ok: false, message: "That file is not on this RFP. Reload and try again." };
    return { ok: true, rows: all.filter((r) => files.get(r.requirement_id) === target.package_item_id), title: name, package_item_id: target.package_item_id, heading: null };
  }
  const heading = all.find((r) => r.requirement_id === target.heading_requirement_id);
  if (!heading || heading.kind !== "heading") return { ok: false, message: "Choose a heading on this RFP's requirements." };
  const paths = headingPaths(all);
  const rows = all.filter((r) => r.requirement_id === heading.requirement_id || (paths.get(r.requirement_id) ?? []).some((h) => h.requirement_id === heading.requirement_id));
  const file = files.get(heading.requirement_id) ?? null;
  const words = headingWords(heading, (x) => fix(x.source_label));
  const name = file ? fileName(db, file) : null;
  return { ok: true, rows, title: name ? `${name}, ${words}` : words, package_item_id: file, heading };
}

/** What a send would do, read without writing: the card and the dialog say it before anything goes. */
export function planDocumentSend(db: Db, input: { rfp_id: string; target: DocumentTarget; person_id: string; ask_kind?: AskKind }): { ok: true; plan: DocumentPlan } | { ok: false; message: string } {
  const person = db.select().from(people).where(eq(people.person_id, input.person_id)).get();
  if (!person) return { ok: false, message: "That person is not on People." };
  const range = rangeOf(db, input.rfp_id, input.target);
  if (!range.ok) return range;
  const held = db
    .select()
    .from(expert_documents)
    .where(and(eq(expert_documents.rfp_id, input.rfp_id), eq(expert_documents.person_id, person.person_id)))
    .all()
    // D-412: a form sent to fill in sits on its heading too, but is not a review of the section.
    .find((d) => !d.closed_at && askKind(d.ask_kind).holdsRange && (range.heading ? d.heading_requirement_id === range.heading.requirement_id : !d.heading_requirement_id && d.package_item_id === range.package_item_id));
  if (held) return { ok: false, message: `${range.title} is already on ${person.name}'s link. Close that review first to send it again.` };
  const fix = labelFixer(db, input.rfp_id);
  const named = rowNamer(db, input.rfp_id);
  const section_gates = Object.fromEntries(sectionGates(range.rows, (x) => fix(x.source_label)));
  const base = { title: range.title, package_item_id: range.package_item_id, heading_requirement_id: range.heading?.requirement_id ?? null, person, rows: range.rows, adds_gate: null, section_gates, one_ask: false, covers_section: false };
  // D-284: boilerplate a person made a gate stays boilerplate and is asked like any gate.
  const gateable = range.rows.filter((r) => GATEABLE_KINDS.includes(r.kind));
  const gates = gateable.length ? new Map(db.select().from(requirement_gates).where(inArray(requirement_gates.requirement_id, gateable.map((r) => r.requirement_id))).all().map((g) => [g.requirement_id, g] as const)) : new Map<string, typeof requirement_gates.$inferSelect>();
  const ownable = gateable.filter((r) => OWNABLE_KINDS.includes(r.kind) || gates.has(r.requirement_id));
  if (!ownable.length) {
    if (range.heading && !range.rows.some((r) => r.kind !== "heading")) return { ok: false, message: "Nothing is under that heading to send." };
    // D-312: a section of boilerplate goes as one gate row under its heading, like a file not read.
    if (range.heading) {
      const title = headingWords(range.heading, (x) => fix(x.source_label));
      return { ok: true, plan: { ...base, mode: "items", items: [], owned_elsewhere: [], already: [], decided: [], adds_gate: { text: wholeFileText(title), title }, one_ask: true } };
    }
    return { ok: true, plan: { ...base, mode: "whole_file", items: [], owned_elsewhere: [], already: [], decided: [] } };
  }
  // D-353: "only confirm" on a section with no gate and no gate row of its own asks one thing, on one gate row
  // added under its heading, as D-312 does; the compliance matrix then counts the section's mandatory rows by it.
  if (askKind(input.ask_kind).coversGates && range.heading && confirmAddsGate(range.rows, range.heading, gates, (x) => fix(x.source_label))) {
    const title = headingWords(range.heading, (x) => fix(x.source_label));
    return { ok: true, plan: { ...base, mode: "items", items: [], owned_elsewhere: [], already: [], decided: [], adds_gate: { text: wholeFileText(title), title }, one_ask: true, covers_section: true } };
  }
  const out = new Set(
    db
      .select({ id: sme_questions.requirement_id })
      .from(sme_questions)
      .where(and(eq(sme_questions.rfp_id, input.rfp_id), eq(sme_questions.sme_person_id, person.person_id), inArray(sme_questions.status, [...OPEN])))
      .all()
      .map((q) => q.id),
  );
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const plan: DocumentPlan = { ...base, mode: "items", items: [], owned_elsewhere: [], already: [], decided: [], one_ask: ownable.every((r) => r.requirement_id in section_gates) };
  for (const r of ownable) {
    const label = named(r);
    const g = gates.get(r.requirement_id);
    // An instruction becomes a gate when it takes the owner (D-209); one recorded Not a gate stays settled.
    const kind: DocumentItem["kind"] | null = g ? (g.final_disposition === "not_a_gate" ? null : "gate") : r.kind === "instruction" ? "gate" : "question";
    if (!kind) continue;
    if (g && kind === "gate" && (g.final_disposition !== "unresolved" || g.decided_by)) {
      plan.decided.push(label);
      continue;
    }
    if (out.has(r.requirement_id)) {
      plan.already.push({ requirement: r, label, kind });
      continue;
    }
    // D-302, D-509: a question's own writer never changes by asking an expert; an instruction's expert does, only when moved.
    if (r.kind !== "question" && r.expert_person_id && r.expert_person_id !== person.person_id) {
      plan.owned_elsewhere.push({ requirement: r, label, owner_id: r.expert_person_id, owner: names.get(r.expert_person_id) ?? "someone else" });
      continue;
    }
    plan.items.push({ requirement: r, label, kind });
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
  /** When the person's link stops working, unless more is routed to them first. */
  expires_at: string;
  replaced: boolean;
  review_ids: string[];
  due_at: string | null;
}

export type DocumentSendResult = { ok: true; result: DocumentSent } | { ok: false; message: string };

/**
 * Sends the target to the person. `move` takes rows someone else owns to them too; without it those
 * stay with their owner and off the document. A target with nothing left to send refuses.
 */
export function sendDocument(
  db: Db,
  input: { rfp_id: string; target: DocumentTarget; person_id: string; actor_id: string; others?: OthersRows; ask_kind?: AskKind; due?: string | null; now?: Date },
): DocumentSendResult {
  if (!input.actor_id) return { ok: false, message: "Sending to an expert needs a named person." };
  const refused = input.due ? dueRefusal(input.due) : null;
  if (refused) return { ok: false, message: refused };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const planned = planDocumentSend(db, input);
  if (!planned.ok) return planned;
  const plan = planned.plan;
  const others = input.others ?? "add";
  // A section that goes as one gate row asks one thing whichever way it was sent (D-312).
  const ask_kind: AskKind = plan.one_ask ? "answer_and_confirm" : (input.ask_kind ?? "answer_and_confirm");
  const confirming = askKind(ask_kind).coversGates && plan.mode === "items";
  const moving = others !== "leave" ? plan.owned_elsewhere.map((o) => ({ requirement: o.requirement, label: o.label, kind: (o.requirement.kind === "question" ? "question" : "gate") as DocumentItem["kind"] })) : [];
  if (confirming && !plan.items.length && !plan.owned_elsewhere.length && !plan.already.length) return { ok: false, message: "Nothing there is open to confirm: every gate is decided." };
  if (plan.mode === "items" && !confirming && !plan.adds_gate && !plan.items.length && !moving.length && !plan.already.length) {
    return { ok: false, message: plan.owned_elsewhere.length ? "Every gate there is someone else's to confirm. Move them to send it." : "Nothing there is open to send: every gate is decided." };
  }
  const whole_row = plan.mode === "whole_file" && plan.package_item_id ? wholeFileRow(db, input.rfp_id, plan.package_item_id) : null;
  try {
    const result = db.transaction((): DocumentSent => {
      let items = [...plan.items, ...moving];
      if (whole_row) {
        // Someone else has this file already: the same row goes on this person's link too.
        items = [{ requirement: whole_row, label: "Whole document", kind: "gate" }];
      } else if (plan.mode === "whole_file") {
        const added = addRequirement(db, { rfp_id: input.rfp_id, actor_id: input.actor_id, text: wholeFileText(plan.title), label: null, mandatory_level: "mandatory", kind: "instruction" });
        if (!added.ok || !added.requirement_id) throw new Error(added.ok ? "The row was not added." : added.message);
        const row = db.select().from(requirements).where(eq(requirements.requirement_id, added.requirement_id)).get()!;
        items = [{ requirement: row, label: "Whole document", kind: "gate" }];
      } else if (plan.adds_gate && plan.heading_requirement_id) {
        // D-312: under the heading, so the section holds it and the matrix shows it there.
        const added = addRequirement(db, { rfp_id: input.rfp_id, actor_id: input.actor_id, text: plan.adds_gate.text, label: null, mandatory_level: "mandatory", kind: "instruction", after: plan.heading_requirement_id });
        if (!added.ok || !added.requirement_id) throw new Error(added.ok ? "The row was not added." : added.message);
        const row = db.select().from(requirements).where(eq(requirements.requirement_id, added.requirement_id)).get()!;
        items = [{ requirement: row, label: "Whole section", kind: "gate" }];
      }
      // The expert first: an instruction routed to someone becomes the gate they confirm (D-209), and they are its
      // expert (D-509). A row with an expert keeps them unless it moves; a person asked only to confirm becomes nobody's
      // expert. Boilerplate made a gate (D-284) takes no expert: it is asked on its gate alone. D-302: a question is only
      // asked here, never given to them.
      const owning = confirming
        ? []
        : items.filter((i) => OWNABLE_KINDS.includes(i.requirement.kind) && i.requirement.kind !== "question" && (others === "move" || !i.requirement.expert_person_id) && i.requirement.expert_person_id !== plan.person.person_id).map((i) => i.requirement);
      const to = `person:${plan.person.person_id}`;
      const correlation_id = `experts-${input.rfp_id}-${Date.now()}`;
      for (const r of owning) if (expertState(r) !== to) writeExpertFor(db, r, to, { actor_id: input.actor_id, correlation_id, reason: `Sent to ${plan.person.name} with ${plan.title}` });
      const document = db
        .insert(expert_documents)
        .values({
          rfp_id: input.rfp_id,
          person_id: plan.person.person_id,
          package_item_id: plan.package_item_id,
          heading_requirement_id: plan.heading_requirement_id,
          title: plan.title,
          mode: plan.mode,
          ask_kind,
          covered_requirement_ids: confirming ? coveredGateRows(db, plan.rows) : null,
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
      // D-578: the headings over each gate, read once and only when a gate goes on its own.
      let paths: Map<string, Row[]> | null = null;
      const pathsOf = () => (paths ??= headingPaths(inDocumentOrder(db, input.rfp_id)));
      let expires_at: string | null = null;
      let path: string | null = null;
      let replaced = false;
      let due_at: string | null = null;
      const review_ids: string[] = [];
      // A person asked only to confirm gets one item for the range, on its heading when it has one.
      const asks: Array<{ requirement: Row | null; words: { subject: string; body: string }; domain: string; gate_id: string | null }> = confirming
        ? [{ requirement: plan.heading_requirement_id ? (plan.rows.find((r) => r.requirement_id === plan.heading_requirement_id) ?? null) : null, words: confirmOnlyQuestion(plan.title), domain: items[0]?.requirement.category ?? plan.rows[0]?.category ?? "general", gate_id: null }]
        : items.map((it) => {
            const r = it.requirement;
            const gate = gates.get(r.requirement_id);
            const section = plan.adds_gate?.title ?? plan.section_gates[r.requirement_id];
            const words = plan.mode === "whole_file" ? wholeFileQuestion(plan.title) : section ? sectionQuestion(section) : it.kind === "gate" ? gateQuestion(it.label, rowsAsWords(r.requirement_text), headingPathLine(pathsOf().get(r.requirement_id) ?? [], r.requirement_id)) : documentQuestion(it.label, rowsAsWords(r.requirement_text));
            return { requirement: r, words, domain: r.category, gate_id: gate?.gate_id ?? null };
          });
      for (const a of asks) {
        const r = a.requirement;
        const words = a.words;
        const drafted = db
          .insert(sme_questions)
          .values({ rfp_id: input.rfp_id, requirement_id: r?.requirement_id ?? null, response_item_id: null, domain: a.domain, sme_person_id: plan.person.person_id, subject: words.subject, body: words.body, status: "pending_dispatch_approval", expert_document_id: document.expert_document_id })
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
          metadata: { domain: drafted.domain, routing: "picked", recipient_name: plan.person.name, requirement_id: r?.requirement_id ?? null, ...(a.gate_id ? { gate_id: a.gate_id } : {}), from: "document", expert_document_id: document.expert_document_id },
        });
        const approved = approveDispatch(db, { sme_question_id: drafted.sme_question_id, approved_by: input.actor_id, due: input.due });
        if (!approved.ok) throw new Error(approved.error);
        due_at ??= approved.question.due_at;
        const link = makeExpertRequest(db, { target_type: "sme_question", target_id: drafted.sme_question_id, reviewer_person_id: plan.person.person_id, requested_by: input.actor_id, requested_action: words.subject, due_at: approved.question.due_at, now: input.now });
        if (!link.ok) throw new Error(link.message);
        review_ids.push(link.request.review_id);
        expires_at = link.expires_at;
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
        metadata: { person_id: plan.person.person_id, recipient_name: plan.person.name, title: plan.title, mode: plan.mode, ask_kind, ...(plan.adds_gate ? { added_gate: items[0]?.requirement.requirement_id ?? null } : {}), items: asks.length, joined: confirming ? 0 : plan.already.length, others, moved: others === "move" ? moving.length : 0, added: others === "add" ? moving.length : 0, package_item_id: plan.package_item_id, heading_requirement_id: plan.heading_requirement_id },
      });
      // Questions already out to them join the document as they are: same words, same link.
      const joining = confirming ? [] : plan.already.map((a) => a.requirement.requirement_id);
      if (joining.length)
        db.update(sme_questions)
          .set({ expert_document_id: document.expert_document_id })
          .where(and(eq(sme_questions.rfp_id, input.rfp_id), eq(sme_questions.sme_person_id, plan.person.person_id), inArray(sme_questions.requirement_id, joining), inArray(sme_questions.status, [...OPEN])))
          .run();
      if (!expires_at) {
        // Only questions already out to them: their link has them, so the document goes on it as it is.
        const page = openPageFor(db, plan.person.person_id);
        const desk = openDeskFor(db, input.rfp_id, plan.person.person_id);
        expires_at = page && !pageLapsed(page, input.now) ? page.expires_at : (desk?.expires_at ?? null);
        if (!expires_at) throw new Error(`${plan.person.name} has no open expert link. Send one of the questions again to make one.`);
      }
      return { document, person: plan.person, sent: asks.length, joined: joining.length, left: others === "leave" && !confirming ? plan.owned_elsewhere.map((o) => o.label) : [], path, expires_at, replaced, review_ids, due_at };
    });
    // D-271: someone new asked about a gate the experts passed opens it again until they say.
    settleRfp(db, input.rfp_id, input.actor_id);
    return { ok: true, result };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : "It was not sent. Try again." };
  }
}

/** D-399: the range's rows that are gates as it is sent (decided ones too; not those recorded Not a gate). */
function coveredGateRows(db: Db, rows: Row[]): string[] {
  if (!rows.length) return [];
  const gated = new Set(
    db
      .select({ id: requirement_gates.requirement_id, d: requirement_gates.final_disposition })
      .from(requirement_gates)
      .where(inArray(requirement_gates.requirement_id, rows.map((r) => r.requirement_id)))
      .all()
      .filter((g) => g.d !== "not_a_gate")
      .map((g) => g.id),
  );
  return rows.filter((r) => gated.has(r.requirement_id)).map((r) => r.requirement_id);
}

/** The "Accept <file> as written" row an earlier whole-file send added for this file, if any. */
function wholeFileRow(db: Db, rfp_id: string, package_item_id: string): Row | null {
  const docs = db
    .select({ id: expert_documents.expert_document_id })
    .from(expert_documents)
    .where(and(eq(expert_documents.rfp_id, rfp_id), eq(expert_documents.package_item_id, package_item_id), eq(expert_documents.mode, "whole_file")))
    .all()
    .map((d) => d.id);
  if (!docs.length) return null;
  const q = db.select({ requirement_id: sme_questions.requirement_id }).from(sme_questions).where(inArray(sme_questions.expert_document_id, docs)).all().find((x) => x.requirement_id);
  return q?.requirement_id ? (db.select().from(requirements).where(eq(requirements.requirement_id, q.requirement_id)).get() ?? null) : null;
}
