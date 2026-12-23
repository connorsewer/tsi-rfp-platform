import { verdictState, choiceSplit } from "@/lib/review/gate-verdicts";
import { joinNames } from "@/lib/review/verdict-words";
import { proposable } from "@/lib/facts/propose";
import { actorName } from "@/lib/shell/people";
import { OWNABLE_KINDS } from "@/lib/write/ownable";
import { carriedKind, taughtLines } from "./learned";
import { leavesWord } from "./destinations";
import type { ListFrame, ListRow } from "./list-frame";
import { headingPathLine, isHeading, levelOf } from "./outline";
import { printsQuestion } from "./question-print";
import type { RowParts } from "./row-parts";
import type { GateExpert, GateView, QuestionWordsView, RequirementView } from "./requirements-view";
import type { requirement_gates } from "@/lib/domain/schema";

type Gate = typeof requirement_gates.$inferSelect;
const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function rowView(f: ListFrame, p: RowParts, r: ListRow): RequirementView {
  const { roster, names } = f;
  const { textById } = p;
  // D-271, D-448: a pass every expert asked cleared is stored under the last of them, but reads as theirs together,
  // by name. Only those who said "meets" are named (D-447: a name only with proof), even when someone asked since
  // has not said yet and the gate is not settled again.
  const decidedBy = (g: Gate): Pick<GateView, "decided_by" | "deciders" | "by_experts"> => {
    if (!g.decided_by) return { decided_by: null, deciders: [], by_experts: false };
    const meets = (p.asked.get(g.gate_id) ?? []).filter((a) => a.verdict === "meets");
    const said = meets.length && p.passed.has(g.gate_id) ? meets : [];
    // Named as the Asked list under the gate names them, one entry per person or department.
    const byExperts = [...new Map(said.map((a) => [a.department_id ?? a.person_id, { name: a.department_id ? a.name : actorName(a.person_id, roster), department: !!a.department_id }])).values()];
    const deciders = byExperts.length ? byExperts : [{ name: actorName(g.decided_by, roster), department: false }];
    return { decided_by: joinNames(deciders.map((d) => d.name)), deciders, by_experts: byExperts.length > 0 };
  };
  const gateExperts = (g: Gate) =>
    p.asked.get(g.gate_id)?.map((a): GateExpert => ({ person_id: a.person_id, name: a.department_id ? a.name : actorName(a.person_id, roster), department_id: a.department_id, status: a.answered_at || a.verdict ? "answered" : "out", due_at: a.due_at, answered_at: a.answered_at, answer: a.answered_at ? a.note : null, verdict: a.verdict, via: a.via })) ?? p.experts.get(g.requirement_id) ?? [];
  // D-402: a one-choice gate's choices, who named which, and the gate each choice row belongs to.
  const choicesView = (g: Gate) => {
    const list = p.asked.get(g.gate_id);
    const ids = (g.choice_requirement_ids ?? []).filter((id) => p.liveRow.has(id));
    const live = ids.length >= 2 ? ids : [];
    const named = live.length && verdictState(list, live) === "meets" ? (list!.find((a) => a.verdict === "meets")?.choice ?? null) : null;
    const kept = p.keptOf.get(g.requirement_id);
    return {
      // D-455: read with the gate's choices, as the settle reads it.
      redirected: verdictState(list, live) === "redirected",
      choices: live.length ? live.map((id) => ({ name: names.get(id) ?? "", text: textById.get(id) ?? "" })) : null,
      split: live.length ? choiceSplit(list).map((c) => ({ choice: textById.get(c.choice) ?? "", names: c.names })) : [],
      choice_of: g.final_disposition === "not_a_gate" && kept && g.decision_notes?.startsWith("A choice in the gate on") ? { id: kept, name: names.get(kept) ?? "" } : null,
      chosen: named ? (textById.get(named) ?? null) : null,
    };
  };
  const questionWordsOf = (): QuestionWordsView | null => {
    if (r.kind !== "question") return null;
    // A person sent the answer outside the Word response, so the setting has nothing to change there.
    if (printsQuestion(r)) return leavesWord(f.goes.get(r.requirement_id) ?? undefined) ? null : { print: true, by: null, at: null, heading: null };
    const w = p.wordsSetBy.get(r.requirement_id);
    return { print: false, by: w?.by ?? null, at: w?.at ?? null, heading: f.pathOf(r.requirement_id).at(-1)?.requirement_text ?? null };
  };
  const g = p.gateByReq.get(r.requirement_id);
  return {
      id: r.requirement_id,
      label: f.labelOf(r),
      source_label: r.source_label,
      text: r.requirement_text,
      kind: r.kind,
      heading_level: isHeading(r) ? levelOf(r) : null,
      mandatory: r.mandatory_level,
      response: r.response_type,
      category: r.category,
      character_limit: r.character_limit,
      page_limit: r.page_limit,
      evaluation_weight: r.evaluation_weight,
      answer_slot: r.answer_slot ? { sheet: r.answer_slot.sheet, cell: r.answer_slot.cell } : null,
      slot: r.answer_slot ? `${r.answer_slot.sheet} ${r.answer_slot.cell}` : null,
      goes: f.goes.get(r.requirement_id) ?? null,
      prints: f.prints.get(r.requirement_id) ?? null,
      question_words: questionWordsOf(),
      parent_label: r.parent_requirement_id ? (f.labelById.get(r.parent_requirement_id) ?? null) : null,
      citations: p.cite(r.source_reference_ids),
      reads_differ: r.second_read_kind ?? null,
      kind_from: carriedKind(f.lessons, { text: r.requirement_text, kind: r.kind }, (id) => actorName(id, roster), shortDay),
      taught: taughtLines(f.lessons, { text: r.requirement_text, kind: r.kind, reads_differ: r.second_read_kind ?? null, gate: g ? { system: !!g.ai_run_id } : null }, (id) => actorName(id, roster), shortDay),
      // D-509: a question's own writer; an instruction's person is its expert.
      owner: r.proposed_domain_owner_id && r.kind === "question" ? { id: r.proposed_domain_owner_id, name: actorName(r.proposed_domain_owner_id, roster) } : null,
      expert: OWNABLE_KINDS.includes(r.kind) ? (p.expertOf.get(r.requirement_id) ?? null) : null,
      file: f.fileOf.get(r.requirement_id) ?? null,
      passages: r.passage_ids ?? [],
      sent_section: p.sentSections.has(r.requirement_id),
      passage_gone: f.gone.has(r.requirement_id),
      scan: (() => {
        const sc = f.scanOf.get(r.requirement_id);
        return sc ? { ...sc, open: p.scanOpen.has(r.requirement_id) } : null;
      })(),
      words: p.changedWords.get(r.requirement_id) ?? null,
      twin_of: f.twinOf.get(r.requirement_id) ?? null,
      checked: (() => {
        const t = p.ticked.get(r.requirement_id);
        return t ? { by: actorName(t.by, roster), at: t.at } : null;
      })(),
      library: (() => {
        const c = f.libraryByReq.get(r.requirement_id);
        return c ? { level: c.level, best: c.best ? { id: c.best.content_item_id, title: c.best.title, trust_status: c.best.trust_status, score: c.best.score } : null } : null;
      })(),
      gate: g
        ? {
            gate_id: g.gate_id,
            category: g.gate_category,
            classification: g.system_classification,
            rationale: g.system_rationale,
            confidence: g.confidence,
            disposition: g.final_disposition,
            ...decidedBy(g),
            decided_at: g.decided_at,
            notes: g.decision_notes,
            citations: p.cite(g.source_reference_ids),
            proposable: proposable(g, r.category),
            proposed: (() => {
              const o = p.proposals.get(g.gate_id);
              return o ? { statement: o.statement, by: actorName(o.by, roster), at: o.at } : null;
            })(),
            made_by: (() => {
              const m = p.made.get(g.gate_id);
              return m ? { name: actorName(m.by, roster), at: m.at, via: m.via } : null;
            })(),
            removable: p.made.has(g.gate_id) && !g.ai_run_id && g.final_disposition === "unresolved" && !g.decided_by && !p.proposals.has(g.gate_id),
            experts: gateExperts(g),
            ...choicesView(g),
            under: headingPathLine(f.pathOf(r.requirement_id), r.requirement_id),
            signet_reason: g.ai_run_id || !p.made.has(g.gate_id) ? g.gate_category.replace(/[_/]+/g, " ").replace(/\s+/g, " ").trim() || null : null,
            group: (() => {
              const d = g.department_id ? p.groupDepts.get(g.department_id) : undefined;
              return d ? { department_id: d.department_id, key: d.key, name: d.name, archived: !!d.archived_at, by: g.department_set_by ? actorName(g.department_set_by, roster) : null, at: g.department_set_at } : null;
            })(),
          }
        : null,
  };
}
