import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { departments, rfp_opportunities } from "@/lib/domain/schema";
import { gateGroupWords } from "@/lib/extract/expert-groups";
import { departmentWords } from "@/lib/people/departments";
import { listedGate } from "@/lib/extract/gateable";
import { requirementsView, type ArtifactView, type CitationRef, type RequirementView } from "@/lib/extract/requirements-view";
import { COVERAGE_LEVELS } from "@/lib/library/coverage-words";
import { clipAtWord } from "@/lib/text/clip";
import { outside, typed } from "../untrusted";
import { rowScanMark } from "../scan-mark";
import { defineView } from "../view";
import { entryWords } from "./library";
import { rfpLines, type Lines } from "./lines";
import { DESTINATION_WORDS, type Destination } from "@/lib/extract/destinations";
import { PRINT_WORDS, type HeadingPrintView } from "@/lib/extract/heading-print-words";
import { documentStatuses } from "@/lib/review/expert-document-view";
import { expertWords as expertLabel } from "@/lib/write/experts";
import { VERDICT_LABEL } from "@/lib/review/verdict-words";
import { label } from "@/lib/rfp/labels";
import { askKind } from "@/lib/review/ask-kinds";

/**
 * D-261: how a heading prints in the Word response, said only when it isn't the table of contents or a person
 * set it. The value is what heading_print_set takes.
 */
const prints = (p: HeadingPrintView | null) =>
  p && (p.value !== "contents" || p.from !== "suggested")
    ? { prints: { as: p.value, words: PRINT_WORDS[p.value], set: p.from === "own" ? "by a person on this heading" : p.from === "carried" ? `carried from ${p.rfp_name ?? "another RFP"}` : `not yet: suggested because ${p.reason.replace(/^./, (c) => c.toLowerCase())}` } }
    : {};

/**
 * D-243: where the answer goes, in the app's words, and who placed it: a person on the row or its
 * heading, or nobody yet, in which case it is the app's suggestion and why (destinations_confirm,
 * destination_set). The value is what destination_set takes. A suggestion is confirmed only when the
 * person's message says to confirm it, never as a side step of answering about places. D-248: a
 * suggestion can be what the RFP's instructions say, and then its reason quotes the buyer's words, so it
 * comes back marked as theirs. destinations_read reads them again.
 */
const goes = (d: Destination | null) =>
  d
    ? {
        to: d.value,
        words: DESTINATION_WORDS[d.value],
        placed: d.from === "own" ? "by a person on this row" : d.from === "section" ? "by a person on its heading" : d.from === "file" ? "a file, by its answer type" : "not yet: suggested, and confirmed only when the person says to confirm",
        ...(d.from === "suggested" && { why: d.said ? outside("buyer_file", d.reason) : d.reason }),
        ...(d.by && { by: d.by }),
      }
    : null;

const FILTERS = ["all", "gates", "twice", "artifacts", "removed", "left_off"] as const;
/** What the other views say of the passages left off the list, per file, before "more". */
const NOT_LISTED_SHOWN = 20;
/** D-376: the Left off the list view's passages per file, before "more" (the page lists up to 200; q narrows both). */
const LEFT_OFF_SHOWN = 50;

/** Where the package says it: the file's name and place, and the words quoted. Both are the buyer's. */
const cite = (c: CitationRef) => ({ where: outside("buyer_file", c.label), excerpt: outside("buyer_file", c.excerpt) });

/**
 * D-584: a gate's group as the Gate column says it: the one a person chose (with who and when), or Signet's suggestion,
 * marked suggested. `gate_set_group` changes it.
 */
type GroupOf = (r: RequirementView) => { name: string; state: "chosen" | "archived" | "suggested"; by?: string; at?: string } | null;
function groupReader(db: Db): GroupOf {
  const words = departmentWords(db);
  const keys = new Map(db.select({ id: departments.department_id, key: departments.key }).from(departments).all().map((d) => [d.id, d.key] as const));
  return (r) => {
    if (!r.gate || r.gate.disposition === "not_a_gate") return null;
    const g = gateGroupWords(r, words, (id) => keys.get(id));
    return { ...g, ...(r.gate.group?.by && { by: r.gate.group.by }), ...(r.gate.group?.at && { at: r.gate.group.at }) };
  };
}

/** A row as the table lists it, its words clipped as a row shows them. */
function row(r: RequirementView, lines: Lines, groupOf: GroupOf) {
  if (r.kind === "heading") return { id: r.id, heading: lines.line(r.id, r.text), level: r.heading_level, goes: goes(r.goes), ...prints(r.prints) };
  return {
    id: r.id,
    label: r.label,
    text: lines.line(r.id, clipAtWord(r.text, 160)),
    kind: r.kind,
    mandatory: r.mandatory,
    response: r.response,
    category: r.category,
    // The gate's id, which recording its disposition takes (gate_record), as the opened row's gate carries it.
    gate: r.gate
      ? r.gate.made_by
        ? // D-209: a gate a person made carries no suggestion.
          { id: r.gate.gate_id, department: groupOf(r), made_by: r.gate.made_by.name, decided: r.gate.disposition, by: r.gate.decided_by }
        : { id: r.gate.gate_id, department: groupOf(r), signet_reason: r.gate.signet_reason && outside("buyer_file", r.gate.signet_reason), suggested: r.gate.classification, decided: r.gate.disposition, by: r.gate.decided_by }
      : null,
    library: r.library?.level ?? null,
    // D-205: who writes a question (owner_assign_rows).
    owner: r.owner?.name ?? null,
    // D-509: who the row goes to (requirement_expert_set), and whether Signet only suggested them.
    ...(r.expert && { expert: expertLabel(r.expert), ...(r.expert.suggested && { expert_suggested: true }) }),
    ...(r.goes && { goes: goes(r.goes) }),
    ...(r.scan && { scan: rowScanMark(r.scan) }),
    // D-393: a person changed the row's words (the page's "Words changed"); the opened row says who, when and the words before.
    ...(r.words && { words_changed: true }),
    // A question a read listed twice for one answer cell: the row it repeats, by label. requirement_remove takes the copy off the list.
    ...(r.twin_of && { listed_twice_as: r.twin_of.label ?? r.twin_of.requirement_id }),
    // D-523: a person ticked the row as worked through (requirement_check).
    ...(r.checked && { ticked: true }),
  };
}

/** D-393: the Words filter's values, as the page's: the rows whose words a person changed, and the rest. */
const WORDS_FILTER = ["changed", "not_changed"] as const;

/** A row opened: its words in full, where the package says it, the library's best answer, and its gate. */
function opened(r: RequirementView, lines: Lines, groupOf: GroupOf) {
  const g = r.gate;
  return {
    id: r.id,
    label: r.label,
    text: lines.line(r.id, r.text),
    kind: r.kind,
    heading_level: r.heading_level,
    mandatory: r.mandatory,
    response: r.response,
    category: r.category,
    character_limit: r.character_limit,
    ...(r.page_limit !== null && { page_limit: r.page_limit }),
    ...(r.evaluation_weight !== null && { evaluation_weight: r.evaluation_weight }),
    answer_slot: r.slot,
    goes: goes(r.goes),
    ...prints(r.prints),
    // D-342: said only when a writer left the question's words out; requirement_question_print_set takes print true to put them back.
    ...(r.question_words && !r.question_words.print && { question_words: { in_response: false, words: "Answer only: only the answer is included in the Word response, under its heading", ...(r.question_words.by && { set_by: r.question_words.by }) } }),
    part_of: r.parent_label,
    owner: r.owner ? { id: r.owner.id, name: r.owner.name } : null,
    // D-509: the expert as a value requirement_expert_set takes: person_id, department_id or none.
    expert: !r.expert ? null : r.expert.kind === "none" ? { none: true } : { [`${r.expert.kind}_id`]: r.expert.id, name: expertLabel(r.expert), ...(r.expert.suggested && { suggested: true }) },
    // What people settled for the same words on other RFPs, as the row says it.
    ...(r.taught.length > 0 && { carried_from_other_rfps: r.taught }),
    // The words the engine doubted, as it read them: the page has the buyer's.
    ...(r.scan && { scan: rowScanMark(r.scan), ...(r.scan.doubtful.length > 0 && { doubted: r.scan.doubtful.map((d) => outside("buyer_file", d.word)) }) }),
    sources: r.citations.map(cite),
    // D-393: who changed the words last and when; the words before are the file's own, so the buyer's.
    ...(r.words && { words_changed: { by: r.words.by, at: r.words.at, ...(r.words.with_ask && { with_ask: true }), times: r.words.times, ...(r.words.before !== null && { before: outside("buyer_file", r.words.before) }) } }),
    ...(r.checked && { ticked: { by: r.checked.by, at: r.checked.at } }),
    library: r.library ? { level: r.library.level, best: r.library.best } : null,
    gate: g
      ? {
          id: g.gate_id,
          // D-584: the department that answers the gate; Signet's own words for it are a reason, never a category.
          department: groupOf(r),
          ...(g.signet_reason && { signet_reason: outside("buyer_file", g.signet_reason) }),
          // D-209: a gate a person made carries who made it, and no suggestion; one nobody has decided can come off (gate_remove).
          ...(g.made_by
            ? { made_by: g.made_by.name, made_at: g.made_by.at, made_by_routing: g.made_by.via === "owner", can_be_taken_off: g.removable }
            : {
                suggested: g.classification,
                confidence: g.confidence,
                // The reader's reasons are made of the RFP's words, and quote them.
                why: outside("buyer_file", g.rationale),
              }),
          sources: g.citations.map(cite),
          decided: g.disposition,
          by: g.decided_by,
          at: g.decided_at,
          notes: typed(g.notes),
          // D-194 3e: a gate TSI's evidence can't meet yet takes a proposed fact (fact_propose), one at a time.
          fact_can_be_proposed: g.proposable && !g.proposed,
          fact_proposed: g.proposed ? { fact: typed(g.proposed.statement), by: g.proposed.by, at: g.proposed.at, waiting_on: "a super admin on Facts" } : null,
          // D-271: each expert asked, and their own verdict. It passes on its own only when every one says meets; Ask never records one.
          experts_asked: g.experts.map((e) => ({
            name: e.name,
            asked_on: e.via === "section" ? "the whole section" : "this row",
            verdict: e.verdict ? VERDICT_LABEL[e.verdict] : e.status === "answered" ? "answered, no verdict" : "not yet",
            words: e.answer ? outside("expert_reply", e.answer) : null,
          })),
          // D-455: an expert said it is not theirs and nobody said meets since. It waits for a person; it never passes.
          not_ours: g.redirected
            ? g.experts.filter((e) => e.verdict === "not_ours").map((e) => ({ name: e.name, named: e.answer ? outside("expert_reply", e.answer) : null }))
            : null,
          // D-402: a "Select one" group a person made one gate (gate_make_one_choice); its choices are the buyer's words.
          ...(g.choices ? { one_of_choices: g.choices.map((c) => ({ row: c.name, words: outside("buyer_file", c.text) })), experts_named: g.chosen ? outside("buyer_file", g.chosen) : null, experts_differ: g.split.length > 1 } : {}),
          ...(g.choice_of ? { a_choice_in_the_gate_on: g.choice_of.name } : {}),
        }
      : null,
  };
}

/**
 * A form or exhibit the RFP asks for. Its name and condition are the buyer's. A library file's
 * title, and the person a resume's name says it is about, are its document's until someone reviews it.
 */
const form = (a: ArtifactView) => ({
  id: a.id,
  name: outside("buyer_file", a.name),
  kind: a.kind,
  timing: a.timing,
  only_if: outside("buyer_file", a.condition),
  provided: a.provided,
  provided_by: a.provided_note,
  attached: a.attached ? { entry: a.attached.content_item_id, title: entryWords(a.attached.trust_status, a.attached.title), state: a.attached.state, valid_through: a.attached.valid_through } : null,
  library_has: a.suggestion ? { entry: a.suggestion.content_item_id, title: entryWords(a.suggestion.trust_status, a.suggestion.title), state: a.suggestion.state } : null,
  wanted: a.wanted,
  // D-401: the file an expert sent back, put in the bid for it as a copy on Exhibits (use_expert_copy). Its name is the sender's.
  expert_copy: a.expert_copy ? { expert: a.expert_copy.expert, file: outside("expert_reply", a.expert_copy.file_name) } : null,
  people_files: a.personnel
    ? {
        kind: a.personnel.kind,
        attached: a.personnel.attached.map((f) => ({ entry: f.content_item_id, person: entryWords(f.trust_status, f.person), title: entryWords(f.trust_status, f.title), state: f.state })),
        // Everyone with a current file of the kind, people covering this RFP first: the entries artifact_attach_people takes.
        on_file: a.personnel.proposals.map((p) => ({ entry: p.content_item_id, person: entryWords(p.trust_status, p.person), title: entryWords(p.trust_status, p.title), covers: p.covers })),
      }
    : null,
  sources: a.citations.map((c) => outside("buyer_file", c.label)),
  // D-412: where the form stands with an expert, the pages artifact_link stored, and where it could go.
  ...(a.work && {
    work: {
      state: a.work.words,
      with: a.work.with ? { expert: a.work.with.person, person_id: a.work.with.person_id, since: a.work.with.since, reply_by: a.work.with.due_at, late: a.work.with.late } : null,
      copies_back: a.work.copies.map((c) => ({ id: c.id, file: outside("expert_reply", c.file_name), from: c.person, sent_at: c.sent_at })),
      linked_to: a.work.place ? { place: outside("buyer_file", a.work.place.title), package_item_id: a.work.place.package_item_id, heading_requirement_id: a.work.place.requirement_id, from_page: a.work.place.from_page, to_page: a.work.place.to_page, removed: a.work.place.gone } : null,
      not_ours: a.work.declined ? { expert: a.work.declined.person, said: outside("expert_reply", a.work.declined.words) } : null,
      // The places artifact_link takes; the person chooses one, and "closest" is Signet's guess, never theirs.
      form_places: a.work.places.map((c) => ({ package_item_id: c.package_item_id, heading_requirement_id: c.requirement_id, place: outside("buyer_file", c.title), file: outside("buyer_file", c.file), from_page: c.from_page, to_page: c.to_page, pages_in_file: c.page_count, closest: c.best })),
    },
  }),
});

/**
 * Triage › Requirements, opened on `?filter=` (all, gates, twice, artifacts, removed, left_off), `?kind=`, `?mandatory=`,
 * `?file=` (a file's id from `files`, or "none" for rows added by hand), `?words=` (D-393: "changed" for the rows whose words a person changed, "not_changed" for the rest), `?library=`, `?q=` and `?req=` as the page is: the counts, the library read, the rows that match,
 * and the open row in full with where the package says it and its gate; on `?filter=artifacts`, the
 * forms and exhibits; on `?filter=twice`, each question a read listed twice for one answer cell and the row it repeats (`listed_twice_as`); on `?filter=removed`, the removed rows; on `?filter=left_off` (D-376), every passage left off the list. The requirements, headings, files and quotes are the buyer's, and so are the
 * reader's reasons for a gate, which are made of them: all of it comes back marked, except the
 * requirements and headings a person has reviewed with nothing planted in them (`./lines`).
 */
export const requirementsPageView = defineView({
  route: "/rfps/[rfp_id]/requirements",
  title: "Requirements",
  lists: {
    rows: {
      label: "Requirements",
      one: "requirement",
      columns: {
        label: { label: "No.", type: "id" },
        text: { label: "Requirement", type: "outside" },
        kind: { label: "Type", type: "state" },
        mandatory: { label: "Requirement level", type: "state" },
        response: { label: "Answer type", type: "state" },
        gate: { label: "Gate", type: "state", at: ["gate", "decided"] },
        library: { label: "Library", type: "state" },
        owner: { label: "Owner", type: "text" },
        expert: { label: "Expert", type: "text" },
      },
      filters: ["filter", "file", "words", "kind", "mandatory", "library", "q"],
      keep: (row) => !("heading" in row),
      href: (row, { rfp_id }) => `/rfps/${rfp_id}/requirements?req=${row.id}`,
    },
  },
  read: ({ db, params, search }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const data = requirementsView(db, rfp_id);
    const groupOf = groupReader(db);
    const lines = rfpLines(db, rfp_id);
    const want = search.get("filter");
    const filter = FILTERS.find((f) => f === want) ?? "all";
    const kind = search.get("kind");
    const mandatory = search.get("mandatory");
    const library = COVERAGE_LEVELS.find((l) => l === search.get("library")) ?? null;
    const words = (search.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const file = search.get("file");
    const changed = WORDS_FILTER.find((w) => w === search.get("words")) ?? null;
    const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
    // The page's Listed twice view (said only when there is one, as the page shows it): each copy of a question a read listed twice for one answer cell, beside the row it repeats.
    const twins = data.rows.filter((r) => r.twin_of).length;
    const twice = new Set(data.rows.flatMap((r) => (r.twin_of ? [r.id, r.twin_of.requirement_id] : [])));
    const matches = data.rows.filter(
      (r) =>
        (filter !== "gates" || listedGate(r.gate?.disposition)) &&
        (filter !== "twice" || twice.has(r.id)) &&
        (!file || (file === "none" ? !r.file : r.file === file)) &&
        (!changed || (changed === "changed") === !!r.words) &&
        (!kind || r.kind === kind) &&
        (!mandatory || r.mandatory === mandatory) &&
        (!library || r.library?.level === library) &&
        words.every((w) => `${r.label} ${r.text} ${r.category} ${label(r.category)}`.toLowerCase().includes(w)),
    );
    const open = filter === "artifacts" ? undefined : data.rows.find((r) => r.id === search.get("req"));
    const f = data.facts;
    const sent = documentStatuses(db, rfp_id);
    return {
      filter,
      counts: { requirements: f.requirements, headings: f.headings, questions: f.questions, answer_slots: f.slots, gates: f.gates, gates_open: f.unresolved, places_to_confirm: f.places_to_confirm, forms_and_exhibits: data.artifacts.length, removed_rows: data.removed.length, ...(twins > 0 && { listed_twice: twins }), left_off_the_list: data.reads.reduce((n, r) => n + r.unaccounted.length + r.more_unread + r.furniture.length + r.more_furniture, 0) },
      // D-376: the files the rows come from; file=<id> lists one file's rows, as the page's File filter does.
      files: data.reads.map((r) => ({ id: r.package_item_id, name: outside("buyer_file", r.name), rows: data.rows.filter((x) => x.kind !== "heading" && x.file === r.package_item_id).length })),
      ...(data.rows.some((r) => !r.file) && { added_by_hand: data.rows.filter((r) => r.kind !== "heading" && !r.file).length }),
      library_read: data.coverage,
      // D-349: passages each file's read left off the list as page numbers or headers. requirement_add_passage puts one on the list by its id, as a boilerplate row.
      // D-376: the Left off the list view (filter=left_off) lists them all, with the passages no read gave a kind.
      ...(data.reads.some((r) => r.furniture.length > 0) && {
        not_listed: data.reads
          .filter((r) => r.furniture.length > 0)
          .map((r) => {
            const found = filter === "left_off" ? r.furniture.filter((p) => has(p.text)) : r.furniture;
            const shown = found.slice(0, filter === "left_off" ? LEFT_OFF_SHOWN : NOT_LISTED_SHOWN);
            return { file: outside("buyer_file", r.name), passages: shown.map((p) => ({ id: p.passage_id, where: p.where, words: outside("buyer_file", p.text) })), more: r.more_furniture + found.length - shown.length };
          }),
      }),
      ...(filter === "left_off" &&
        data.reads.some((r) => r.unaccounted.length > 0) && {
          not_read: data.reads
            .filter((r) => r.unaccounted.length > 0)
            .map((r) => {
              const found = r.unaccounted.filter((p) => has(p.text));
              const shown = found.slice(0, LEFT_OFF_SHOWN);
              return { file: outside("buyer_file", r.name), passages: shown.map((p) => ({ where: p.where, words: outside("buyer_file", p.text) })), more: r.more_unread + found.length - shown.length };
            }),
        }),
      // D-270: files and sections sent whole to an expert, when there are any. The title is the file's name or the buyer's heading.
      ...(sent.length > 0 && {
        sent_to_experts: sent.map((d) => ({
          id: d.document.expert_document_id,
          document: outside("buyer_file", d.document.title),
          to: d.person_name,
          asked: askKind(d.document.ask_kind).asked,
          answered: d.answered,
          items: d.total,
          state: d.document.closed_at ? "closed" : d.document.finished_at ? "finished" : "waiting",
        })),
      }),
      // D-352: rows someone removed, which requirement_restore puts back.
      ...(data.removed.length > 0 && {
        removed: data.removed.map((r) => ({ id: r.id, label: r.label, words: outside("buyer_file", r.text), was: r.was, by: r.by, at: r.at })),
      }),
      ...(filter === "artifacts"
        ? { forms_and_exhibits: data.artifacts.map(form) }
        : filter === "removed" || filter === "left_off"
          ? {}
          : { search: { kind, mandatory, library, ...(changed && { words: changed }), q: words.join(" ") || null }, shown: matches.length, rows: matches.map((r) => row(r, lines, groupOf)), open: open ? opened(open, lines, groupOf) : null }),
    };
  },
});
