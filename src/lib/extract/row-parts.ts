import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { departments, expert_documents, package_items, requirement_gates, requirements, sme_questions, source_references } from "@/lib/domain/schema";
import { readableLocator } from "@/lib/decide/decision-view";
import { openProposalsByGate } from "@/lib/facts/propose";
import { splits } from "@/lib/log/timed";
import { askedByGate } from "@/lib/review/gate-verdicts";
import { actorName } from "@/lib/shell/people";
import { questionExperts } from "@/lib/write/experts";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { checkedRows } from "./checked";
import { madeByPerson } from "./gate-mark";
import { passedByExperts } from "./gates";
import type { ListFrame, ListRow, Splits } from "./list-frame";
import { REMOVED_STATUS } from "./outline";
import { questionPrintSetters } from "./question-print";
import type { CitationRef, GateExpert } from "./requirements-view";
import { textOpenRows } from "./text-check";
import { wordsChanged } from "./words-changed";

/** What `rowView` needs beyond the frame, read fresh for `rows`, so building a row reads nothing. */
export function rowParts(db: Db, f: ListFrame, rows: readonly ListRow[], s: Splits = splits()) {
  const { rfp_id, roster } = f;
  const whole = rows.length === f.ids.length;
  const ids = rows.map((r) => r.requirement_id);
  const gates = s.part("gates", () => db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().filter((g) => f.listed.has(g.requirement_id)));
  const gateByReq = new Map(gates.map((g) => [g.requirement_id, g] as const));
  const own = rows.flatMap((r) => (gateByReq.has(r.requirement_id) ? [gateByReq.get(r.requirement_id)!] : []));
  const keptOf = new Map(gates.flatMap((g) => (g.choice_requirement_ids ?? []).filter((id) => id !== g.requirement_id).map((id) => [id, g.requirement_id] as const)));
  // D-271: on a gate, everyone asked about it, sections they confirm whole included, with what each said.
  const asked = s.part("asked", () => askedByGate(db, rfp_id));
  const choiceIds = [...new Set(own.flatMap((g) => [...(g.choice_requirement_ids ?? []), ...(asked.get(g.gate_id) ?? []).flatMap((a) => (a.choice ? [a.choice] : []))]))];
  const choiceRows = choiceIds.length ? db.select({ id: requirements.requirement_id, text: requirements.requirement_text, status: requirements.status }).from(requirements).where(inArray(requirements.requirement_id, choiceIds)).all() : [];
  const textById = new Map(choiceRows.filter((c) => f.listed.has(c.id)).map((c) => [c.id, c.text] as const));
  const liveRow = new Set(choiceRows.filter((c) => c.status !== REMOVED_STATUS && f.listed.has(c.id)).map((c) => c.id));

  const cite = s.part("citations", () => citer(db, [...rows, ...own].flatMap((r) => r.source_reference_ids)));
  const expertOf = s.part("experts", () => {
    const of = questionExperts(db, rfp_id);
    return new Map(rows.filter((r) => OWNABLE_KINDS.includes(r.kind)).map((r) => [r.requirement_id, of(r)] as const));
  });
  const sentSections = new Set(
    db.select({ id: expert_documents.heading_requirement_id }).from(expert_documents).where(eq(expert_documents.rfp_id, rfp_id)).all().flatMap((d) => (d.id ? [d.id] : [])),
  );
  // D-584: every department a gate's group names, archived ones too, so an archived group keeps its name.
  const groupDepts = s.part("gate_groups", () => {
    const deptIds = [...new Set(own.map((g) => g.department_id).filter((id): id is string => !!id))];
    return new Map((deptIds.length ? db.select().from(departments).where(inArray(departments.department_id, deptIds)).all() : []).map((d) => [d.department_id, d] as const));
  });
  const proposals = s.part("proposals", () => openProposalsByGate(db, rfp_id));
  const made = s.part("made_by", () => madeByPerson(db, rfp_id));
  const experts = s.part("row_experts", () => expertsByRow(db, rfp_id, roster));
  const passed = new Set(own.filter((g) => g.decided_by && g.final_disposition === "pass" && (asked.get(g.gate_id) ?? []).some((a) => a.verdict === "meets") && passedByExperts(db, g)).map((g) => g.gate_id));
  // D-393: a row typed by hand has no file words, so a change to it is not marked.
  const changedWords = s.part("words_changed", () =>
    wordsChanged(db, rfp_id, new Map(rows.filter((r) => f.fileOf.get(r.requirement_id)).map((r) => [r.requirement_id, r.requirement_text] as const)), roster, whole ? undefined : ids),
  );
  const ticked = s.part("checked", () => checkedRows(db, rfp_id));
  const wordsSetBy = s.part("question_words", () => (rows.some((r) => r.question_print === false) ? questionPrintSetters(db, rfp_id, roster) : new Map<string, { by: string; at: string }>()));
  const scanOpen = s.part("scans_open", () => textOpenRows(db, rfp_id, { rows: [...rows], fileOf: f.fileOf }, (id) => f.scanOf.has(id)));
  return { gateByReq, keptOf, textById, liveRow, cite, expertOf, sentSections, groupDepts, proposals, made, experts, asked, passed, changedWords, ticked, wordsSetBy, scanOpen };
}
export type RowParts = ReturnType<typeof rowParts>;

/**
 * Loads the source references behind `ids` (and their files) once, and returns a lookup that
 * turns a row's reference ids into citations: "Solicitation.pdf · page 7" with the excerpt.
 */
export function citer(db: Db, ids: string[]): (ids: string[]) => CitationRef[] {
  const refIds = [...new Set(ids)];
  const refs = refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const itemIds = [...new Set(refs.filter((r) => r.source_object_type === "package_item").map((r) => r.source_object_id))];
  const files = new Map(
    itemIds.length
      ? db.select({ id: package_items.package_item_id, name: package_items.original_filename }).from(package_items).where(inArray(package_items.package_item_id, itemIds)).all().map((f) => [f.id, f.name] as const)
      : [],
  );
  const refById = new Map(refs.map((r) => [r.source_reference_id, r] as const));
  return (ids) =>
    ids
      .map((id) => refById.get(id))
      .filter((r) => r !== undefined)
      .map((r) => ({
        id: r.source_reference_id,
        package_item_id: r.source_object_id,
        locator: r.locator_value,
        label: [files.get(r.source_object_id), r.locator_value ? readableLocator(r.locator_value) : null].filter(Boolean).join(" · "),
        excerpt: r.evidence_text,
      }));
}

/** D-235: the expert questions on each row that went out, oldest first. A draft, one waiting to be approved and a withdrawn one aren't the expert's yet. */
function expertsByRow(db: Db, rfp_id: string, roster: Parameters<typeof actorName>[1]): Map<string, GateExpert[]> {
  const out = new Map<string, GateExpert[]>();
  const rows = db
    .select()
    .from(sme_questions)
    .where(and(eq(sme_questions.rfp_id, rfp_id), inArray(sme_questions.status, ["approved_for_dispatch", "awaiting_response", "answered"])))
    .all()
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const q of rows) {
    if (!q.requirement_id || !q.sme_person_id) continue;
    const list = out.get(q.requirement_id) ?? [];
    list.push({ person_id: q.sme_person_id, name: actorName(q.sme_person_id, roster), status: q.status === "answered" ? "answered" : "out", due_at: q.due_at, answered_at: q.answered_at, answer: q.status === "answered" ? q.answer_text : null, verdict: q.verdict ?? null, via: "row" });
    out.set(q.requirement_id, list);
  }
  return out;
}
