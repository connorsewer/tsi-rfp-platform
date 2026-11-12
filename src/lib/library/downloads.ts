import type { Db } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import type { ExportTable, TableColumn, TableValue } from "@/lib/export/table";
import { factStewardship } from "@/lib/facts/stewardship";
import { factEdits } from "@/lib/facts/edits";
import { registryOverlayView } from "@/lib/governance/registry";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { plainText } from "@/lib/text/rich";
import { teamDay } from "@/lib/time/days";
import { editProposals } from "./edit-proposals";
import { filterRows, parseLibraryParams, sortRows, type LibraryRow } from "./facets";
import { factLinkCounts } from "./fact-links";
import { libraryInbox, type CandidateSource } from "./inbox";
import { lobText, originLabel, topicLabel, trustLabel, typeLabel } from "./labels";
import { loadLibraryRows } from "./load";
import { suggestedOwnerRows } from "./owner-suggest";
import { REVIEW_VIEW_LABELS, reviewQueue, reviewScope } from "./review-queue";
import { librarySnippets, searchLibrary } from "./search";

/**
 * D-510. Each Library tab's rows as one table, for its Download CSV and Download Markdown. Each builder
 * reads the same functions its page reads, so a file holds what the tab shows for the same address.
 * The file shapes are lib/export/table.ts's; nothing here writes CSV or Markdown.
 */

export const LIBRARY_TABS = ["entries", "review", "inbox", "facts", "owners"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];
export const isLibraryTab = (v: unknown): v is LibraryTab => typeof v === "string" && (LIBRARY_TABS as readonly string[]).includes(v);

/** What a tab's builder may read from the address: the Entries list's search and filters, To review's view and owner. */
export type DownloadQuery = URLSearchParams;

type Row = Record<string, TableValue>;
const table = (tab: string, title: string, note: string, columns: TableColumn[], rows: Row[], now: Date, heading?: string): ExportTable => ({
  file: `tsi-library-${tab}-${teamDay(now)}`,
  title,
  note: `${note} ${rows.length.toLocaleString("en-US")} ${rows.length === 1 ? "row" : "rows"}, downloaded ${teamDay(now)}.`,
  columns,
  rows,
  heading,
});

/** The day a stored date or instant falls on for the team, as the pages show it. */
const dayOf = (stored: string | null | undefined): string => (!stored ? "" : /^\d{4}-\d{2}-\d{2}$/.test(stored) ? stored : teamDay(new Date(stored)));

/** The answer text and origin reference of every entry, which the list rows leave out. */
function fullText(db: Db): Map<string, { title: string; body: string; ref: string | null }> {
  return new Map(
    db
      .select({ id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, ref: content_items.origin_ref })
      .from(content_items)
      .all()
      .map((r) => [r.id, { title: r.title, body: plainText(r.body ?? ""), ref: r.ref }] as const),
  );
}

const ENTRY_COLUMNS: TableColumn[] = [
  { key: "title", label: "Title" },
  { key: "answer", label: "Answer", long: true },
  { key: "trust", label: "Trust" },
  { key: "topic", label: "Topic" },
  { key: "lob", label: "Line of business" },
  { key: "used", label: "Used" },
  { key: "last_used", label: "Last used" },
  { key: "last_reviewed", label: "Last reviewed" },
  { key: "owner", label: "Owner" },
  { key: "origin", label: "Origin" },
  { key: "ref", label: "Origin reference" },
  { key: "type", label: "Type" },
  { key: "length", label: "Length" },
  { key: "id", label: "Id" },
];

function entryRow(r: LibraryRow, full: ReturnType<typeof fullText>, roster: Map<string, string>): Row {
  const f = full.get(r.id);
  return {
    title: f?.title ?? r.title,
    answer: f?.body ?? "",
    trust: trustLabel(r.trust),
    topic: r.topic.map(topicLabel).join("; ") || "No topic",
    lob: lobText(r.lob),
    used: r.used,
    last_used: r.lastUsed,
    last_reviewed: r.lastReviewed,
    owner: r.owner ? actorName(r.owner, roster) : "",
    origin: originLabel(r.origin),
    ref: f?.ref ?? "",
    type: typeLabel(r.type),
    length: r.length,
    id: r.id,
  };
}

/** Entries: the set the list shows for the same search, filters and sort, with each answer's text. */
function entries(db: Db, query: DownloadQuery, now: Date): ExportTable {
  const { filters, sort, q } = parseLibraryParams(query);
  let rows = loadLibraryRows(db);
  if (q) {
    // Every match, not the top 200, so the file holds what the page counts.
    const rank = new Map(searchLibrary(db, q, { snippets: 0 }).map((h) => [h.id, h.rank]));
    rows = rows.filter((r) => rank.has(r.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  }
  rows = filterRows(rows, filters, now);
  if (sort || !q) rows = sortRows(rows, sort ?? "used");
  const snippets = q ? librarySnippets(db, q, rows.map((r) => r.id), { marks: false }) : {};
  const full = fullText(db);
  const roster = peopleNames(db);
  const columns = q ? [...ENTRY_COLUMNS, { key: "why", label: "Why it matched" }] : ENTRY_COLUMNS;
  return table("entries", "Library entries", q ? `Entries matching "${q}".` : "Library entries in this view.", columns, rows.map((r) => ({ ...entryRow(r, full, roster), ...(q ? { why: snippets[r.id] ?? "" } : {}) })), now);
}

/** To review: the queue for the same view and owner, in its order, with why each entry is in it. */
function review(db: Db, query: DownloadQuery, now: Date): ExportTable {
  const { view, owner } = reviewScope({ v: query.get("v"), owner: query.get("owner") });
  const queue = reviewQueue(db, view, undefined, { owner });
  const full = fullText(db);
  const roster = peopleNames(db);
  const rows = queue.rows.map((r) => {
    const sent = queue.evidence.get(r.id);
    return {
      ...entryRow(r, full, roster),
      why: r.trust === "review_needed" || r.trust === "stale" ? "Sent back or stale" : "Not reviewed yet",
      bids: sent?.bids ?? null,
    };
  });
  const columns: TableColumn[] = [ENTRY_COLUMNS[0], { key: "why", label: "In the queue because" }, ...ENTRY_COLUMNS.slice(1, 9), { key: "bids", label: "Sent in bids" }, ENTRY_COLUMNS[13]];
  const scope = `To review, ${REVIEW_VIEW_LABELS[view].toLowerCase()}${owner ? `, owner ${actorName(owner, roster)}` : ""}.`;
  return table("to-review", "Library to review", scope, columns, rows, now);
}

const SOURCE_WORDS: Record<CandidateSource, string> = { approved_answer: "Approved on an RFP", sme_answer: "Expert's answer", shipped_answer: "Sent proposal" };

/** From RFPs: everything waiting for a person there, one row each: answers to add, figures to update, repeated edits. */
function inbox(db: Db, _query: DownloadQuery, now: Date): ExportTable {
  const rows: Row[] = [];
  for (const g of factEdits(db))
    for (const e of g.edits) rows.push({ question: e.title, kind: `Figure to update (${g.label})`, text: e.to, entry_text: e.from, from: "Facts list", by: "", at: "", entry: e.title, id: e.id });
  for (const p of editProposals(db, now).proposals)
    rows.push({ question: p.title, kind: "Repeated edit", text: p.to, entry_text: p.from, from: p.examples.map((x) => x.rfp_name).join("; "), by: p.by.join("; "), at: dayOf(p.last_edit_at), entry: p.title, id: p.id });
  for (const c of libraryInbox(db).open)
    rows.push({ question: c.question, kind: c.kind === "revise" ? "Update to an entry" : "New answer", text: c.text, entry_text: c.match?.body ?? "", from: `${SOURCE_WORDS[c.source]}: ${c.rfp_name}`, by: c.by ?? "", at: dayOf(c.at), entry: c.match?.title ?? "", id: c.id });
  const columns: TableColumn[] = [
    { key: "question", label: "Question" },
    { key: "kind", label: "Kind" },
    { key: "text", label: "Words from the RFP", long: true },
    { key: "entry", label: "Library entry" },
    { key: "entry_text", label: "Library words now", long: true },
    { key: "from", label: "From" },
    { key: "by", label: "By" },
    { key: "at", label: "Date" },
    { key: "id", label: "Id" },
  ];
  return table("from-rfps", "Library from RFPs", "What waits for a person on From RFPs.", columns, rows, now);
}

/** Facts: every fact in the facts list with its keeper and when it was last confirmed. */
function facts(db: Db, _query: DownloadQuery, now: Date): ExportTable {
  const steward = factStewardship(db);
  const roster = peopleNames(db);
  const links = factLinkCounts(db);
  const rows = registryOverlayView(db).map((f) => {
    const s = steward.get(f.fact_id);
    const l = links.get(f.fact_id);
    return {
      label: f.label,
      value: f.value_text,
      unit: f.unit,
      keeper: s?.owner?.name ?? "",
      backup: s?.backup?.name ?? "",
      checked_at: dayOf(s?.checked_at),
      checked_by: s?.checked_by ? actorName(s.checked_by, roster) : "",
      due_at: dayOf(s?.due_at),
      review_every: s?.review_every_days ?? null,
      answers: l?.answers ?? 0,
      disagree: l?.disagree ?? 0,
      source: f.source,
      governance: f.governance,
      note: f.note,
      replaced_by: f.superseded_by?.value_text ?? "",
      id: f.fact_id,
    };
  });
  const columns: TableColumn[] = [
    { key: "label", label: "Fact" },
    { key: "value", label: "Value" },
    { key: "unit", label: "Unit" },
    { key: "keeper", label: "Keeper" },
    { key: "backup", label: "Backup" },
    { key: "checked_at", label: "Last confirmed" },
    { key: "checked_by", label: "Confirmed by" },
    { key: "due_at", label: "Next check" },
    { key: "review_every", label: "Check every (days)" },
    { key: "answers", label: "Answers that state it" },
    { key: "disagree", label: "Answers that disagree" },
    { key: "source", label: "Source" },
    { key: "governance", label: "Sign-off" },
    { key: "note", label: "Note" },
    { key: "replaced_by", label: "Replaced by" },
    { key: "id", label: "Id" },
  ];
  return table("facts", "Library facts", "Every fact in the facts list.", columns, rows, now);
}

/** Owners: each entry with no owner and the expert the map suggests, then the topics nobody on the map covers. */
function owners(db: Db, _query: DownloadQuery, now: Date): ExportTable {
  const s = suggestedOwnerRows(db, now);
  const rows: Row[] = [
    ...s.entries.map((e) => ({ title: e.title, expert: e.name, department: e.department ?? "", subject: e.subject, how: e.how, entries: null, id: e.id })),
    ...Object.entries(s.uncovered)
      .sort((a, b) => b[1] - a[1])
      .map(([topic, n]) => ({ title: `Topic: ${topicLabel(topic)}`, expert: "No expert on the map", department: "", subject: topicLabel(topic), how: "", entries: n, id: "" })),
  ];
  const columns: TableColumn[] = [
    { key: "title", label: "Entry" },
    { key: "expert", label: "Suggested owner" },
    { key: "department", label: "Department" },
    { key: "subject", label: "Subject" },
    { key: "how", label: "Matched by" },
    { key: "entries", label: "Entries" },
    { key: "id", label: "Id" },
  ];
  return table("owners", "Library suggested owners", "Entries with no owner, with the expert the map suggests.", columns, rows, now);
}

const BUILDERS: Record<LibraryTab, (db: Db, query: DownloadQuery, now: Date) => ExportTable> = { entries, review, inbox, facts, owners };

/** One Library tab's rows as a table, for the same address the tab was read at. */
export function libraryTable(db: Db, tab: LibraryTab, query: DownloadQuery = new URLSearchParams(), now = new Date()): ExportTable {
  return BUILDERS[tab](db, query, now);
}
