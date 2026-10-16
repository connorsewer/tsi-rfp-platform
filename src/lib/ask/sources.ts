import { withoutFigures } from "@/lib/exhibits/figures";
import { eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, document_chunks, facts_registry, package_items, people, requirements, response_items, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { formatEvidenceRef } from "@/lib/evidence/load";
import { clipAtWord } from "@/lib/text/clip";
import { NOT_AVAILABLE } from "./markdown";
import { matchRoute } from "./view";
import { VIEWS } from "./views";

/**
 * What a citation chip shows, read from the
 * records when the panel draws them, for the person reading: never from the model's words. A
 * record that's gone shows "Not available to you". Quotes are plain text; the panel never sets
 * them as HTML.
 *
 * `row` is the key a page marks the record's row with (`data-row`), so a press lands on
 * the row itself: a question or an answer by its question's id, an entry, a fact or a file by its own.
 * `ev` opens the record's words in Evidence; a question's are the buyer's, where its file says it.
 * `on` names the page `href` opens, by its title, so a pill can say where a press goes.
 */
export type Source =
  | { kind: "page" | "rfp" | "question" | "answer" | "entry" | "fact" | "file" | "person"; label: string; detail?: string; href?: string; on?: string; ev?: string; quote?: string; row?: string }
  | { kind: "missing"; label: string };

export { NOT_AVAILABLE };
const QUOTE_CHARS = 280;

const quote = (text: string | null | undefined) => (text?.trim() ? clipAtWord(text.replace(/\s+/g, " ").trim(), QUOTE_CHARS) : undefined);

/** Every id a conversation's answers cite, from their checked `data-cite` parts, each once. */
export function citedIds(turns: ReadonlyArray<{ parts: ReadonlyArray<{ part: unknown }> }>): string[] {
  const ids = new Set<string>();
  for (const t of turns)
    for (const { part } of t.parts) {
      const p = part as { type?: string; data?: { ids?: unknown } };
      if (p.type === "data-cite" && Array.isArray(p.data?.ids)) for (const id of p.data.ids) if (typeof id === "string") ids.add(id);
    }
  return [...ids];
}

const pathnameOf = (path: string) => new URL(path, "http://app.local").pathname.replace(/(.)\/$/, "$1");
const viewAt = (pathname: string) => VIEWS.filter((v) => matchRoute(v.route, pathname)).sort((a, b) => a.route.split("[").length - b.route.split("[").length)[0];

/** A page's name, from the view that reads it: what the app calls it, never what the model wrote. */
function page(path: string, rfpName: (id: string) => string | undefined): Source {
  const pathname = pathnameOf(path);
  const view = viewAt(pathname);
  if (!view) return { kind: "missing", label: NOT_AVAILABLE };
  const rfp = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  const detail = rfp ? rfpName(rfp) : undefined;
  return detail ? { kind: "page", label: view.title, detail, href: path } : { kind: "page", label: view.title, href: path };
}

/** The source references Evidence opens (a place in one of the RFP's files), as `ref:<id>`, by id. Evidence finds the quoted words there. */
function passagesOf(db: Db, ids: readonly string[]): Map<string, string> {
  if (!ids.length) return new Map();
  return new Map(
    db
      .select({ id: source_references.source_reference_id, type: source_references.source_object_type })
      .from(source_references)
      .where(inArray(source_references.source_reference_id, [...new Set(ids)]))
      .all()
      .filter((r) => r.type === "package_item")
      .map((r) => [r.id, formatEvidenceRef({ kind: "ref", id: r.id })] as const),
  );
}

/** What each cited id stands for now. Ids are record ids (lowercase UUIDs) or app paths. */
export function sourcesFor(db: Db, ids: readonly string[]): Record<string, Source> {
  const out: Record<string, Source> = {};
  const records = [...new Set(ids.filter((id) => !id.startsWith("/")))];
  const rfps = new Map(
    db
      .select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name, issuer: rfp_opportunities.issuer_name })
      .from(rfp_opportunities)
      .all()
      .map((r) => [r.id, r] as const),
  );
  const rfpName = (id: string) => rfps.get(id)?.name ?? undefined;
  for (const id of ids) if (id.startsWith("/")) out[id] = page(id, rfpName);
  if (!records.length) return out;

  for (const id of records) {
    const rfp = rfps.get(id);
    if (rfp) out[id] = { kind: "rfp", label: rfp.name, detail: rfp.issuer ?? undefined, href: `/rfps/${id}` };
  }
  const left = () => records.filter((id) => !out[id]);

  const questions = db
    .select({ id: requirements.requirement_id, rfp_id: requirements.rfp_id, label: requirements.source_label, text: requirements.requirement_text, refs: requirements.source_reference_ids })
    .from(requirements)
    .where(inArray(requirements.requirement_id, left()))
    .all();
  const passages = passagesOf(db, questions.flatMap((q) => q.refs));
  for (const q of questions) {
    const at = q.refs.map((r) => passages.get(r)).find(Boolean);
    out[q.id] = { kind: "question", label: q.label ? `Question ${q.label}` : "A question", detail: rfpName(q.rfp_id), href: `/rfps/${q.rfp_id}/drafting?requirement=${q.id}`, quote: quote(q.text), row: q.id, ...(at ? { ev: at } : {}) };
  }

  const answers = db
    .select({ id: response_items.response_item_id, rfp_id: response_items.rfp_id, requirement_id: response_items.requirement_id, version: response_items.version, text: response_items.response_text, label: requirements.source_label })
    .from(response_items)
    .leftJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(inArray(response_items.response_item_id, left()))
    .all();
  for (const a of answers)
    out[a.id] = {
      kind: "answer",
      label: a.label ? `Answer to ${a.label}` : "An answer",
      detail: [rfpName(a.rfp_id), `version ${a.version}`].filter(Boolean).join(" · "),
      href: `/rfps/${a.rfp_id}/drafting?requirement=${a.requirement_id}`,
      quote: quote(withoutFigures(a.text)),
      row: a.requirement_id,
    };

  const entries = db
    .select({ id: content_items.content_item_id, title: content_items.title, type: content_items.content_type, body: content_items.content_text_or_reference })
    .from(content_items)
    .where(inArray(content_items.content_item_id, left()))
    .all();
  for (const e of entries)
    out[e.id] = { kind: "entry", label: e.title, detail: "Library", ev: formatEvidenceRef({ kind: "item", id: e.id }), quote: e.type === "attachment" || e.type === "source_document" ? undefined : quote(e.body), row: e.id };

  const facts = db.select().from(facts_registry).where(inArray(facts_registry.fact_id, left())).all();
  for (const f of facts) {
    const value = f.value_text ?? (f.value_number != null ? [f.value_number.toLocaleString("en-US"), f.unit].filter(Boolean).join(" ") : null);
    out[f.fact_id] = { kind: "fact", label: f.label, detail: "Facts registry", ev: formatEvidenceRef({ kind: "fact", id: f.fact_id }), quote: quote(value), row: f.fact_id };
  }

  const files = db
    .select({ id: package_items.package_item_id, rfp_id: package_items.rfp_id, name: package_items.normalized_display_name, original: package_items.original_filename })
    .from(package_items)
    .where(inArray(package_items.package_item_id, left()))
    .all();
  for (const f of files) out[f.id] = { kind: "file", label: f.name || f.original || "A file", detail: rfpName(f.rfp_id), href: `/rfps/${f.rfp_id}/package`, row: f.id };

  // A line `file_read` returned: the file's name and where in it, opening Evidence at that line.
  const lines = db
    .select({ id: document_chunks.chunk_id, file_id: document_chunks.package_item_id, rfp_id: document_chunks.rfp_id, kind: document_chunks.locator_type, at: document_chunks.locator_value, text: document_chunks.text, name: package_items.normalized_display_name })
    .from(document_chunks)
    .innerJoin(package_items, eq(package_items.package_item_id, document_chunks.package_item_id))
    .where(inArray(document_chunks.chunk_id, left()))
    .all();
  for (const l of lines)
    out[l.id] = { kind: "file", label: l.name, detail: [rfpName(l.rfp_id), `${l.kind} ${l.at}`].filter(Boolean).join(" · "), href: `/rfps/${l.rfp_id}/package`, ev: formatEvidenceRef({ kind: "chunk", id: l.file_id, context: l.at }), quote: quote(l.text), row: l.file_id };

  const persons = db.select({ id: people.person_id, name: people.name, title: people.title }).from(people).where(inArray(people.person_id, left())).all();
  for (const p of persons) out[p.id] = { kind: "person", label: p.name, detail: p.title ?? undefined };

  for (const id of left()) out[id] = { kind: "missing", label: NOT_AVAILABLE };
  for (const source of Object.values(out)) {
    const on = source.kind !== "missing" && source.kind !== "page" && source.href ? viewAt(pathnameOf(source.href))?.title : undefined;
    if (on && source.kind !== "missing") source.on = on;
  }
  return out;
}
