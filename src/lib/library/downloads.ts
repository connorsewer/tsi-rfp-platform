import type { Db } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { content_items, fact_values } from "@/lib/domain/schema";
import type { ExportTable, TableColumn, TableValue } from "@/lib/export/table";
import { filterFacts, isFactSort, sortFacts } from "@/lib/facts/registry-list";
import { libraryFactRows } from "@/lib/facts/registry-rows";
import { everyWords } from "@/lib/facts/terms";
import { factEdits } from "@/lib/facts/edits";
import { companyName, FACT_COMPANIES } from "@/lib/facts/resolve";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { plainText } from "@/lib/text/rich";
import { teamDay, tsiDayOf } from "@/lib/time/days";
import { editProposals } from "./edit-proposals";
import { filterRows, parseLibraryParams, sortRows, type LibraryRow } from "./facets";
import { libraryInbox, type CandidateSource } from "./inbox";
import { sentBidsToAdd } from "./sent-bids";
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

/** What a tab's builder may read from the address: the Entries list's search and filters, To review's view and owner, Facts' filters and sort. */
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
  { key: "owner", label: "Expert" },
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
  const scope = `To review, ${REVIEW_VIEW_LABELS[view].toLowerCase()}${owner ? `, expert ${actorName(owner, roster)}` : ""}.`;
  return table("to-review", "Library to review", scope, columns, rows, now);
}

const SOURCE_WORDS: Record<CandidateSource, string> = { approved_answer: "Approved on an RFP", sme_answer: "Expert's answer", shipped_answer: "Sent proposal" };

/** From RFPs: everything waiting for a person there, one row each: answers to add, figures to update, repeated edits, sent bids to add. */
function inbox(db: Db, _query: DownloadQuery, now: Date): ExportTable {
  const rows: Row[] = [];
  for (const g of factEdits(db))
    for (const e of g.edits) rows.push({ question: e.title, kind: `Figure to update (${g.label})`, text: e.to, entry_text: e.from, from: "Facts list", by: "", at: "", entry: e.title, id: e.id });
  for (const p of editProposals(db, now).proposals)
    rows.push({ question: p.title, kind: "Repeated edit", text: p.to, entry_text: p.from, from: p.examples.map((x) => x.rfp_name).join("; "), by: p.by.join("; "), at: dayOf(p.last_edit_at), entry: p.title, id: p.id });
  for (const c of libraryInbox(db).open)
    rows.push({ question: c.question, kind: c.kind === "revise" ? "Update to an entry" : "New answer", text: c.text, entry_text: c.match?.body ?? "", from: `${c.changed_in_word ? "Changed in Word" : SOURCE_WORDS[c.source]}: ${c.rfp_name}`, by: c.by ?? "", at: dayOf(c.at), entry: c.match?.title ?? "", id: c.id });
  // D-566: a sent bid the Library does not have yet waits for its proposal to be added.
  for (const b of sentBidsToAdd(db))
    rows.push({ question: b.rfp_name, kind: b.maybe ? "Sent bid, maybe added" : b.signet ? "Sent bid, final to add" : "Sent bid to add", text: "", entry_text: "", from: b.maybe ? `${b.buyer}. Maybe the proposal added for ${b.maybe.buyer} on ${b.maybe.sent_on}` : b.buyer, by: b.lead ?? "", at: b.sent_on, entry: "", id: b.rfp_id });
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

const PROOF_WORDS: Record<string, string> = { verified: "Verified", external_safe: "External-safe", needs_verification: "Needs verification", pending: "Pending sign-off", other: "Other" };
const CHECK_WORDS: Record<string, string> = { current: "Checked", due: "Due for a check", unowned: "No expert" };

/**
 * Facts (D-534's CSV, now under More): the rows the page shows for the same address (proof, check, owner, cycle,
 * find, sort), with each company's own value (D-547) and who keeps each fact and when it is checked, so a fact's owner
 * can work from Excel.
 */
function facts(db: Db, query: DownloadQuery, now: Date): ExportTable {
  const sort = query.get("sort");
  const list = filterFacts(libraryFactRows(db), { proof: query.get("proof"), check: query.get("check"), owner: query.get("owner"), cycle: query.get("cycle"), q: query.get("q") });
  const roster = peopleNames(db);
  const day = (iso: string | null) => (iso ? tsiDayOf(iso) : "");
  // D-547: each company's own value beside TSI's; empty where the company reads TSI's.
  const own = new Map(db.select().from(fact_values).where(eq(fact_values.scope, "entity")).all().map((v) => [`${v.fact_id}:${v.scope_id}`, v.value_text] as const));
  const rows = sortFacts(list, isFactSort(sort) ? sort : null).map((r) => {
    // A replaced registry row is kept by the row that replaced it, so its keeping cells stay empty.
    const s = r.superseded_by ? null : r.steward;
    return {
      label: r.label,
      value: r.value_text,
      unit: r.unit ?? "",
      ...Object.fromEntries(FACT_COMPANIES.map((c) => [`company_${c}`, own.get(`${r.fact_id}:${c}`) ?? ""])),
      source: r.source,
      note: r.note ?? "",
      proof: PROOF_WORDS[r.proof.kind] ?? r.proof.label,
      owner: s?.owner?.name ?? "",
      backup: s?.backup?.name ?? "",
      checked_at: s ? day(s.checked_at) : "",
      checked_by: s?.checked_by ? actorName(s.checked_by, roster) : "",
      cycle: s ? everyWords(s.review_every_days) : "",
      due_at: s ? day(s.due_at) : "",
      state: s ? CHECK_WORDS[s.state] : "Replaced",
      id: r.fact_id,
    };
  });
  const columns: TableColumn[] = [
    { key: "label", label: "Fact" },
    { key: "value", label: "Value" },
    { key: "unit", label: "Unit" },
    ...FACT_COMPANIES.map((c) => ({ key: `company_${c}`, label: companyName(c) })),
    { key: "source", label: "Source" },
    { key: "note", label: "Note" },
    { key: "proof", label: "Proof" },
    { key: "owner", label: "Expert" },
    { key: "backup", label: "Backup" },
    { key: "checked_at", label: "Last checked" },
    { key: "checked_by", label: "Checked by" },
    { key: "cycle", label: "Cycle" },
    { key: "due_at", label: "Next check" },
    { key: "state", label: "State" },
    { key: "id", label: "Id" },
  ];
  return table("facts", "Library facts", "The facts Library › Facts shows.", columns, rows, now);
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
    { key: "expert", label: "Suggested expert" },
    { key: "department", label: "Department" },
    { key: "subject", label: "Subject" },
    { key: "how", label: "Matched by" },
    { key: "entries", label: "Entries" },
    { key: "id", label: "Id" },
  ];
  return table("owners", "Library suggested experts", "Entries with no expert, with the expert the map suggests.", columns, rows, now);
}

const BUILDERS: Record<LibraryTab, (db: Db, query: DownloadQuery, now: Date) => ExportTable> = { entries, review, inbox, facts, owners };

/** One Library tab's rows as a table, for the same address the tab was read at. */
export function libraryTable(db: Db, tab: LibraryTab, query: DownloadQuery = new URLSearchParams(), now = new Date()): ExportTable {
  return BUILDERS[tab](db, query, now);
}
