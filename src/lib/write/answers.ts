import { questionStates } from "@/lib/review/question-done";
import { fieldsOf, fieldViews, sameFields } from "./field-values";
import { addedWordsShown } from "./added-words";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { restrictedIds, restrictedWords } from "@/lib/library/restricted";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, response_items, workflow_events, type GovernanceFlag } from "@/lib/domain/schema";
import { citedPassages } from "@/lib/draft/sentences";
import { plainText, rowsAsWords } from "@/lib/text/rich";
import { draftVersions, openQuestionsFor } from "@/lib/draft/draft";
import { frozenSourcesFor } from "@/lib/draft/sources";
import { routingFor } from "@/lib/draft/confidence";
import { policy } from "@/config/policy";
import { actorName } from "@/lib/shell/people";
import { encodeFlag } from "@/lib/tsi/governance-map";
import { withCurrentProof } from "@/lib/governance/registry";
import { isHeading } from "@/lib/extract/outline";
import { liveRows, outlinePaths, outlineRows } from "@/lib/extract/rfp-outline";
import { keptAtOutline, keptAtRevision } from "@/lib/domain/revisions";
import { filterOf, matchesFilter, type AnswerFilter, type AnswerRow } from "./answer-filters";
import { boxesOf } from "./checkbox-options";
import { costLabel, markChoices } from "@/lib/export/sheet-mark-words";
import { suggestionView } from "./suggested-mark";
import { currentResponse } from "@/lib/domain/latest-version";
import { peopleNames } from "@/lib/people/roster";
import { rowNamer } from "@/lib/extract/row-name";

/**
 * WO-UI-07. One read for Write › Answers: the list rows with their latest state,
 * and the selected answer with everything the column and the acts need.
 */

export { ANSWER_FILTERS, filterOf, matchesFilter, type AnswerFilter, type AnswerRow } from "./answer-filters";

/** The answers waiting on review, riskiest first; unranked ones keep list order. */
function reviewQueue(rows: AnswerRow[]): AnswerRow[] {
  return rows
    .filter((r) => filterOf(r) === "review")
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (a.row.risk_rank ?? Infinity) - (b.row.risk_rank ?? Infinity) || a.i - b.i)
    .map((x) => x.row);
}

/**
 * Where Write opens: the riskiest answer waiting for a read, then the
 * first question with no draft, then the first question, inside the filter when one is set.
 */
export function landingRow(rows: AnswerRow[], filter: AnswerFilter, q = ""): AnswerRow | undefined {
  const pool = rows.filter((r) => matchesFilter(r, filter, q));
  const from = pool.length ? pool : rows;
  return reviewQueue(from)[0] ?? from.find((r) => filterOf(r) === "todraft") ?? from[0];
}

/** The next answer after `id` in the filter's review queue, wrapping once; null when none. */
export function nextOpenRow(rows: AnswerRow[], id: string, filter: AnswerFilter, q = ""): AnswerRow | null {
  const queue = reviewQueue(rows.filter((r) => matchesFilter(r, filter, q)));
  const at = queue.findIndex((r) => r.requirement_id === id);
  const ordered = [...queue.slice(at + 1), ...queue.slice(0, Math.max(at, 0))];
  return ordered.find((r) => r.requirement_id !== id) ?? null;
}

/** "4.01" → "Section 4". A label with no dot, or none, groups under "Other". */
export function sectionOf(label: string | null): string {
  const m = label ? /^\s*([A-Za-z]?\d+)[.\-]/.exec(label) : null;
  return m ? `Section ${m[1]}` : "Other";
}

export function labelSections<T extends { requirement_id: string; source_label: string | null }>(rows: readonly T[], label: (r: T) => string | null = (r) => r.source_label): Map<string, string> {
  const out = new Map<string, string>();
  let last = "Other";
  for (const r of rows) {
    const l = label(r);
    if (l) last = sectionOf(l);
    out.set(r.requirement_id, last);
  }
  return out;
}

/**
 * D-174. Each question's section and place, one read per RFP. Once the RFP has headings, a
 * question's section is the top heading it sits under, in the RFP's own words. Until then, sections
 * come from labels (`labelSections`). D-429: questions read in the RFP's stored order either way.
 */
export function outlineFor(db: Db, rfpId: string): {
  headed: boolean;
  section: (q: { requirement_id: string; source_label: string | null }) => string;
  subsection: (q: { requirement_id: string }) => string | null;
  place: ReadonlyMap<string, number>;
} {
  const o = keptAtOutline(db, "sections", rfpId, () => sectionsOf(db, rfpId));
  return {
    headed: o.headed,
    section: (q) => o.section.get(q.requirement_id) ?? (o.headed ? "Before the first heading" : sectionOf(q.source_label)),
    subsection: (q) => o.subsection.get(q.requirement_id) ?? null,
    place: o.place,
  };
}

function sectionsOf(db: Db, rfpId: string) {
  const all = outlineRows(db, rfpId);
  const rows = liveRows(all);
  const headed = rows.some(isHeading);
  const place = new Map(rows.map((r, i) => [r.requirement_id, i] as const));
  const subsection = new Map<string, string>();
  if (!headed) return { headed, section: labelSections(rows), subsection, place };
  const section = new Map<string, string>();
  for (const [id, path] of outlinePaths(db, rfpId, all)) {
    if (!path.length) continue;
    section.set(id, rows[place.get(path[0])!].requirement_text);
    if (path.length < 2) continue;
    const h = rows[place.get(path.at(-1)!)!];
    const label = h.source_label?.trim();
    subsection.set(id, label && !h.requirement_text.startsWith(label) ? `${label} ${h.requirement_text}` : h.requirement_text);
  }
  return { headed, section, subsection, place };
}

/**
 * `ids`: the person's People row and sign-in id, the way Today's viewer carries them, so Needs me
 * and Today's "mine" agree. `ranks`: each answer waiting on review's place in the risk order
 * (`reviewRanks` in review/triage.ts), passed in so this file stays safe for the list to import.
 */
export function answerRows(db: Db, rfpId: string, ids: readonly string[], ranks: ReadonlyMap<string, number> = new Map()): AnswerRow[] {
  const isMe = (id: string | null) => !!id && ids.includes(id);
  return keptAtRevision(db, "answer_rows", rfpId, "", () => readRows(db, rfpId)).map(({ row, people, response_item_id }) => ({
    ...row,
    mine: people.some(isMe),
    risk_rank: response_item_id ? (ranks.get(response_item_id) ?? null) : null,
  }));
}

/** The list for no one yet: `answerRows` fills in `mine` and `risk_rank`, from the ids beside each row. */
function readRows(db: Db, rfpId: string): Array<{ row: AnswerRow; people: Array<string | null>; response_item_id: string | null }> {
  const questions = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfpId), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
  const latest = new Map<string, typeof response_items.$inferSelect>();
  for (const d of db.select().from(response_items).where(eq(response_items.rfp_id, rfpId)).all()) {
    if ((latest.get(d.requirement_id)?.version ?? 0) < d.version) latest.set(d.requirement_id, d);
  }
  const roster = peopleNames(db);
  const named = rowNamer(db, rfpId);
  const outline = outlineFor(db, rfpId);
  // D-480: a slot is filled by the same rule every count reads (a File upload, or a buyer form sent there, with its exhibit tied).
  const filled = new Set(questionStates(db, rfpId).filter((s) => s.slotFilled).map((s) => s.requirement_id));
  const ordered = [...questions].sort((a, b) => (outline.place.get(a.requirement_id) ?? Infinity) - (outline.place.get(b.requirement_id) ?? Infinity));
  return ordered.map((q) => {
    const d = latest.get(q.requirement_id);
    const row: AnswerRow = {
      requirement_id: q.requirement_id,
      label: named(q),
      text: rowsAsWords(q.requirement_text),
      section: outline.section(q),
      subsection: outline.subsection(q),
      status: d?.status ?? null,
      version: d?.version ?? null,
      flags: (d?.governance_flags ?? []).map((f) => ({ kind: f.kind, verdict: f.verdict })),
      owner_id: q.proposed_domain_owner_id ?? null,
      owner_name: q.proposed_domain_owner_id ? actorName(q.proposed_domain_owner_id, roster) : null,
      mine: false,
      flagged: (d?.governance_flags ?? []).some((f) => {
        const family = encodeFlag(f).family;
        return family === "blocked" || family === "contradicts";
      }),
      risk_rank: null,
      slot: filled.has(q.requirement_id) ? "filled" : q.response_type === "file_upload" ? "empty" : null,
    };
    return { row, people: [q.proposed_domain_owner_id, d?.edited_by ?? null, d?.owner_approved_by ?? null], response_item_id: d?.response_item_id ?? null };
  });
}

export interface Approval {
  actor_id: string;
  at: string;
  override_reason: string | null;
  overridden_flags: string[];
}

/** The approval as recorded: the event carries the reason and what it overrode. */
function approvalFor(db: Db, item: typeof response_items.$inferSelect): Approval | null {
  if (!item.owner_approved_by || !item.owner_approved_at) return null;
  const event = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.approved"), eq(workflow_events.related_object_id, item.response_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const meta = (event?.metadata ?? {}) as { override_reason?: string | null; overridden_flags?: string[] };
  return {
    actor_id: event?.actor_id ?? item.owner_approved_by,
    at: event?.event_at ?? item.owner_approved_at,
    override_reason: meta.override_reason ?? null,
    overridden_flags: meta.overridden_flags ?? [],
  };
}

export function answerDetail(db: Db, rfpId: string, requirementId: string, version?: string) {
  const q = db.select().from(requirements).where(eq(requirements.requirement_id, requirementId)).get();
  if (!q || q.rfp_id !== rfpId) return null;
  const versions = draftVersions(db, rfpId, requirementId);
  const item = versions.find((v) => String(v.version) === version) ?? versions[0] ?? null;
  const frozen = item?.retrieval_snapshot_id ? frozenSourcesFor(db, item.retrieval_snapshot_id) : null;
  // How this version's words came to be: the last edit or restore in its history.
  const made = item?.change_history.findLast((h) => h.action === "edited" || h.action === "restored");
  return {
    requirement: {
      requirement_id: q.requirement_id,
      label: rowNamer(db, rfpId)(q),
      text: rowsAsWords(q.requirement_text),
      response_type: q.response_type,
      // D-333: on a Checkbox question, its boxes and which TSI marks.
      boxes: boxesOf(q),
      category: q.category,
      mandatory_level: q.mandatory_level,
      answer_slot: q.answer_slot ? { sheet: q.answer_slot.sheet, cell: q.answer_slot.cell } : null,
      // D-451: the row's X marks in the buyer's spreadsheet, when the reader found the buyer's mark columns.
      sheet_marks: q.answer_slot?.marks
        ? {
            mark: q.sheet_mark,
            mark_by: q.sheet_mark_by,
            mark_at: q.sheet_mark_at,
            cost: q.sheet_cost,
            cost_by: q.sheet_cost_by,
            cost_at: q.sheet_cost_at,
            cost_label: q.answer_slot.marks.cost ? costLabel(q.answer_slot.marks) : null,
            choices: markChoices(q.answer_slot.marks),
            // D-593 PR C: Signet's suggested mark, read against the newest answer.
            suggested: suggestionView(q, currentResponse(db, q.requirement_id)?.response_text ?? null),
          }
        : null,
      // D-563: the row's other cells in the buyer's spreadsheet, each under the buyer's header, with this version's values.
      fields: fieldViews(q, item),
      // The answer cell's header in the buyer's words, named only beside other cells to fill.
      answer_label: fieldsOf(q).length ? (q.answer_slot?.label ?? null) : null,
      character_limit: q.character_limit,
      owner_id: q.proposed_domain_owner_id ?? null,
      // D-342: false when a writer left the question's words out of the response.
      question_print: q.question_print !== false,
    },
    versions: versions.map((v) => ({ version: v.version, created_at: v.created_at, status: v.status })),
    latestVersion: versions[0]?.version ?? null,
    item: item && {
      response_item_id: item.response_item_id,
      version: item.version,
      status: item.status,
      response_text: item.response_text,
      claims: item.claims,
      // The registry's proof word now, not the one stored when the answer was checked, so Checks and Facts agree.
      flags: withCurrentProof(db)(item.governance_flags as GovernanceFlag[]),
      confidence: item.confidence_profile ?? null,
      unsupported_inferences: item.unsupported_inferences,
      edited_by: item.edited_by,
      created_at: item.created_at,
      ai_run_id: item.ai_run_id,
      risk_score: item.risk_score,
      // The version whose words a restore brought back, for the answer's header.
      restored_from: made?.action === "restored" ? (made.from_version ?? null) : null,
      source_content_item_ids: item.source_content_item_ids,
      // D-141: the restricted library entries this version cites, read live so a later mark shows too.
      restricted: [...restrictedIds(db, item.source_content_item_ids)].map(([id, r]) => ({ id, title: r.title, trust_status: r.trust_status, words: restrictedWords(r) })),
      // D-540: words a person added through Ask that no source holds, while the answer still holds them.
      added_words: addedWordsShown(db, item),
    },
    /** An older version whose words differ from the latest's, so restoring it writes something new. */
    restorable: !!item && item !== versions[0] && (item.response_text !== versions[0].response_text || !sameFields(item.fields, versions[0].fields)),
    approval: item ? approvalFor(db, item) : null,
    /** Null when the version has no recorded snapshot (old drafts). */
    sourceSet: frozen ? frozen.used.map((s) => ({ content_item_id: s.content_item_id, rank: s.rank, title: s.title, trust_status: s.trust_status })) : null,
    /** Per cited source, the passage backing the sentences that cite it: the pill's hover and the panel's highlight. */
    passages: item ? passagesFor(db, item.response_text) : {},
    routing: item?.confidence_profile ? routingFor(item.confidence_profile, policy, { claims: item.claims.length }) : null,
    openQuestions: item ? openQuestionsFor(db, item.ai_run_id) : [],
  };
}

export type AnswerDetail = NonNullable<ReturnType<typeof answerDetail>>;

const CITED = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** The plain words of every entry these texts cite, one read: `passagesFor` on each text reads from it. */
export function citedBodies(db: Db, texts: readonly string[]): Map<string, string> {
  const ids = [...new Set(texts.flatMap((t) => t.match(CITED) ?? []))];
  if (!ids.length) return new Map();
  const rows = db.select({ id: content_items.content_item_id, text: content_items.content_text_or_reference }).from(content_items).where(inArray(content_items.content_item_id, ids)).all();
  return new Map(rows.map((r) => [r.id, plainText(r.text)] as const));
}

export function passagesFor(db: Db, text: string, bodies: ReadonlyMap<string, string> = citedBodies(db, [text])): Record<string, string> {
  return Object.fromEntries(citedPassages(text, bodies));
}

/** Why an answer is back with the writer: the latest send-back, as recorded. */
export function sentBackNote(db: Db, response_item_id: string): { actor_id: string; at: string; reason: string | null } | null {
  const e = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "response_item.sent_back"), eq(workflow_events.related_object_id, response_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return e ? { actor_id: e.actor_id, at: e.event_at, reason: e.reason } : null;
}
