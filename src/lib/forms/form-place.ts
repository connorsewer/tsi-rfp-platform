import { and, eq, inArray } from "drizzle-orm";
import { onPackage } from "@/lib/domain/package-files";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { document_passages, expert_documents, package_items, people, required_artifacts, sme_questions, source_references } from "@/lib/domain/schema";
import { closedRefusal } from "@/lib/draft/draft";
import { rowsRead, type RowsRead } from "@/lib/extract/list-confirm";
import { headingWords, inDocumentOrder } from "@/lib/extract/outline";
import { labelFixer } from "@/lib/rfp/source-label";
import { normWords } from "@/lib/review/expert-files";
import { askKindsWhere } from "@/lib/review/ask-kinds";

/** The kinds of send that are a form to fill in (ask-kinds.ts). */
const FORM_KINDS = askKindsWhere((k) => k.form);

/**
 * D-412. Where a form is in the RFP, as a person said: the heading it sits under, or a file of its own,
 * and its pages. Signet lists the places it could be, the closest first: the pages where the form was
 * first found, then by name ("Attachment C" finds "ATTACHMENT C: Cost Proposal Form"). It never links
 * one on its own. The pages are stored when the person presses Link, so Read again never moves them.
 */

export type FormPlace = NonNullable<(typeof required_artifacts.$inferSelect)["form_place"]>;
type Form = typeof required_artifacts.$inferSelect;

export interface PlaceChoice {
  /** The heading the form sits under; null for a form that is a file of its own. */
  requirement_id: string | null;
  package_item_id: string;
  /** "ATTACHMENT C: Cost Proposal Form", or the file's name. */
  title: string;
  /** The file's name, said beside a heading so two files' headings tell apart. */
  file: string;
  from_page: number;
  to_page: number;
  /** The file's last page, when known: the pages a person types are checked against it. */
  page_count: number | null;
  /** The one Signet puts first because it shares the form's words or holds the page the form was found on. */
  best: boolean;
}

type Refused = { ok: false; message: string; next?: "take_back" | "link" };

const isPdf = (mime: string | null, name: string | null) => mime === "application/pdf" || !!name?.toLowerCase().endsWith(".pdf");

/** "Attachment C" keeps its letter: the word before a short mark is how RFPs name their forms. */
const MARKS = new Set(["attachment", "exhibit", "appendix", "schedule", "form", "section", "addendum", "part"]);
function terms(s: string): Map<string, number> {
  const words = normWords(s)
    .replace(/\.[a-z0-9]{1,5}$/, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const out = new Map<string, number>();
  words.forEach((w, i) => {
    if (w.length > 2 && !MARKS.has(w)) out.set(w, 1);
    // "attachment c": worth more than any one word, since it is the form's own name in the RFP.
    if (MARKS.has(w) && words[i + 1]) out.set(`${w} ${words[i + 1]}`, 3);
  });
  return out;
}
/** The places whose title has each word, worked out once for a base that ranks many forms. */
const titlesHeld = new WeakMap<PlaceBase, Map<string, number[]>>();
function placesByTerm(base: PlaceBase): Map<string, number[]> {
  let out = titlesHeld.get(base);
  if (!out) {
    titlesHeld.set(base, (out = new Map()));
    base.forEach((c, i) => {
      for (const t of terms(c.title).keys()) (out!.get(t) ?? out!.set(t, []).get(t)!).push(i);
    });
  }
  return out;
}

/** The PDFs on the RFP, by id, with their names and page counts: only a PDF has pages to cut. */
function pdfFiles(db: Db, rfp_id: string) {
  return new Map(
    db
      .select()
      .from(package_items)
      .where(onPackage(rfp_id))
      .all()
      .filter((f) => isPdf(f.mime_type, f.original_filename) && f.version_status !== "superseded")
      .map((f) => [f.package_item_id, { name: (f.normalized_display_name || f.original_filename || "the file").replace(/\.pdf$/i, ""), page_count: f.page_count ?? null }] as const),
  );
}

export type PlaceBase = Array<PlaceChoice & { order: number }>;

/** What form work reads of the RFP, each part at most once however many forms ask for it. */
export function placeSite(db: Db, rfp_id: string, read?: RowsRead) {
  let held = read;
  let base: PlaceBase | undefined;
  let files: ReturnType<typeof pdfFiles> | undefined;
  let ids: Set<string> | undefined;
  const rows = () => (held ??= rowsRead(db, rfp_id));
  return {
    rows: () => rows().rows,
    base: () => (base ??= placeBase(db, rfp_id, rows())),
    gone: (place: FormPlace) => goneFrom(place, (files ??= pdfFiles(db, rfp_id)), (ids ??= new Set(rows().rows.map((r) => r.requirement_id)))),
  };
}
export type PlaceSite = ReturnType<typeof placeSite>;

/** Every place on the RFP a form could be, in the RFP's order: read once, then ranked for each form. */
export function placeBase(db: Db, rfp_id: string, { rows, fileOf, labels }: RowsRead = rowsRead(db, rfp_id)): PlaceBase {
  const files = pdfFiles(db, rfp_id);
  const headings = rows.filter((r) => r.kind === "heading" && files.has(fileOf.get(r.requirement_id) ?? ""));
  const firstPassage = headings.map((h) => h.passage_ids?.[0]).filter((x): x is string => !!x);
  const pageOf = new Map(firstPassage.length ? db.select({ id: document_passages.passage_id, page: document_passages.page }).from(document_passages).where(inArray(document_passages.passage_id, firstPassage)).all().map((p) => [p.id, p.page] as const) : []);
  const fix = labels ? (l: string | null) => (l ? (labels.get(l) ?? l) : l) : labelFixer(db, rfp_id);
  const choices: PlaceBase = [];
  const placed = headings
    .map((h) => ({ h, file: fileOf.get(h.requirement_id)!, page: pageOf.get(h.passage_ids?.[0] ?? ""), level: h.heading_level ?? 1 }))
    .filter((x): x is { h: (typeof headings)[number]; file: string; page: number; level: number } => x.page != null);
  // A place runs to the page before the next heading at its level or above in the same file, or the file's end.
  const next: Array<(typeof placed)[number] | undefined> = [];
  const open = new Map<string, typeof placed>();
  for (let i = placed.length - 1; i >= 0; i--) {
    const x = placed[i];
    const after = open.get(x.file) ?? open.set(x.file, []).get(x.file)!;
    while (after.length && after[after.length - 1].level > x.level) after.pop();
    next[i] = after[after.length - 1];
    after.push(x);
  }
  placed.forEach((x, i) => {
    const n = next[i];
    const count = files.get(x.file)!.page_count;
    const to = n ? Math.max(x.page, n.page > x.page ? n.page - 1 : x.page) : (count ?? x.page);
    choices.push({ requirement_id: x.h.requirement_id, package_item_id: x.file, title: headingWords(x.h, (r) => fix(r.source_label)), file: files.get(x.file)!.name, from_page: x.page, to_page: to, page_count: count, best: false, order: i });
  });
  // A form that is its own file, such as "Attachment D.pdf" in the package.
  [...files].forEach(([id, f], i) => {
    if (f.page_count) choices.push({ requirement_id: null, package_item_id: id, title: f.name, file: f.name, from_page: 1, to_page: f.page_count, page_count: f.page_count, best: false, order: placed.length + i });
  });
  return choices;
}

/** Every place on the RFP a form could be, the closest to this form first. */
export function placeChoices(db: Db, rfp_id: string, required_artifact_id: string, base: PlaceBase = placeBase(db, rfp_id), limit = Infinity): PlaceChoice[] {
  const form = db.select().from(required_artifacts).where(and(eq(required_artifacts.required_artifact_id, required_artifact_id), eq(required_artifacts.rfp_id, rfp_id))).get();
  if (!form) return [];
  return rankPlaces(form, foundPages(db, [form]).get(form.required_artifact_id) ?? [], base, limit);
}

type FoundPage = { file: string; page: number };
/** Where each form was first found: a page in a file, from its citations, read once for all the forms. */
export function foundPages(db: Db, forms: ReadonlyArray<{ required_artifact_id: string; source_reference_ids: string[] }>): Map<string, FoundPage[]> {
  const ids = [...new Set(forms.flatMap((f) => f.source_reference_ids))];
  const page = new Map<string, FoundPage>();
  for (let k = 0; k < ids.length; k += 500)
    for (const r of db.select().from(source_references).where(inArray(source_references.source_reference_id, ids.slice(k, k + 500))).all()) {
      const n = Number.parseInt(r.locator_value, 10);
      if (r.source_object_type === "package_item" && r.locator_type === "page" && Number.isFinite(n)) page.set(r.source_reference_id, { file: r.source_object_id, page: n });
    }
  return new Map(forms.map((f) => [f.required_artifact_id, f.source_reference_ids.flatMap((id) => (page.has(id) ? [page.get(id)!] : []))] as const));
}

/** The places for one form, the closest first. */
export function rankPlaces(form: { name: string }, found: readonly FoundPage[], base: PlaceBase, limit = Infinity): PlaceChoice[] {
  // Twice the weight of the title words the form's name shares with a place, plus one for a heading where it was found.
  const score = new Map<number, number>();
  const byTerm = placesByTerm(base);
  for (const [t, w] of terms(form.name)) for (const i of byTerm.get(t) ?? []) score.set(i, (score.get(i) ?? 0) + w * 2);
  if (found.length)
    base.forEach((c, i) => {
      if (c.requirement_id && found.some((f) => f.file === c.package_item_id && f.page >= c.from_page && f.page <= c.to_page)) score.set(i, (score.get(i) ?? 0) + 1);
    });
  // The rest score nothing and keep the RFP's order, which is the base's order.
  const ranked = [...score].sort(([a, x], [b, y]) => y - x || base[a].order - base[b].order).map(([i]) => i);
  for (let i = 0; i < base.length && ranked.length < limit; i++) if (!score.has(i)) ranked.push(i);
  return ranked.slice(0, limit).map((i, k) => {
    const { order: _order, ...c } = base[i];
    return { ...c, best: k === 0 && (score.get(i) ?? 0) > 0 };
  });
}

/**
 * The send of this form still out with an expert, if any: open until it is taken back, or the expert
 * says the form is not theirs to fill in (D-455's reply), which hands it back to be sent to someone else.
 */
export function openFormSend(db: Db, rfp_id: string, required_artifact_id: string) {
  const sends = db
    .select()
    .from(expert_documents)
    .where(and(eq(expert_documents.rfp_id, rfp_id), eq(expert_documents.required_artifact_id, required_artifact_id), inArray(expert_documents.ask_kind, FORM_KINDS)))
    .all()
    .filter((d) => !d.closed_at);
  if (!sends.length) return undefined;
  const declined = new Set(
    db
      .select({ doc: sme_questions.expert_document_id, verdict: sme_questions.verdict })
      .from(sme_questions)
      .where(inArray(sme_questions.expert_document_id, sends.map((d) => d.expert_document_id)))
      .all()
      .filter((q) => q.verdict === "not_ours")
      .map((q) => q.doc),
  );
  return sends.find((d) => !declined.has(d.expert_document_id));
}

/** Whether a form is out with an expert now. */
export const formIsOut = (db: Db, required_artifact_id: string): boolean => {
  const a = db.select({ rfp: required_artifacts.rfp_id }).from(required_artifacts).where(eq(required_artifacts.required_artifact_id, required_artifact_id)).get();
  return !!a && !!openFormSend(db, a.rfp, required_artifact_id);
};

/** A person's name from People, for a refusal that names who has the form. */
export const personName = (db: Db) => (id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? "An expert";

/** Refuses an act on a form an expert has, with the act that comes first: Take back. */
export function outRefusal(db: Db, rfp_id: string, required_artifact_id: string, person: (id: string) => string): Refused | null {
  const out = openFormSend(db, rfp_id, required_artifact_id);
  return out ? { ok: false, message: `${person(out.person_id)} has this form. Take it back first.`, next: "take_back" } : null;
}

export type PlaceResult = { ok: true; message: string; place: FormPlace } | Refused;

/**
 * Links the form to the place the person chose, with the pages they set. A form out with an expert
 * keeps its place: the expert's pages must not change under them.
 */
export function placeForm(
  db: Db,
  input: { rfp_id: string; required_artifact_id: string; requirement_id: string | null; package_item_id: string; from_page: number; to_page: number; actor_id: string; via?: "ask" },
  person: (id: string) => string,
  now: Date = new Date(),
): PlaceResult {
  if (!input.actor_id) return { ok: false, message: "Linking a form needs a named person." };
  const closed = closedRefusal(db, input.rfp_id, "changed");
  if (closed) return { ok: false, message: closed };
  const form = formOn(db, input.rfp_id, input.required_artifact_id);
  if (!form) return { ok: false, message: "That form is not on the list any more. Reload and try again." };
  const out = outRefusal(db, input.rfp_id, form.required_artifact_id, person);
  if (out) return out;
  const choice = placeChoices(db, input.rfp_id, form.required_artifact_id).find((c) => c.package_item_id === input.package_item_id && c.requirement_id === input.requirement_id);
  if (!choice) return { ok: false, message: "That place is not in this RFP's PDFs. Choose one from the list." };
  const from = Math.trunc(input.from_page);
  const to = Math.trunc(input.to_page);
  if (!(from >= 1) || !(to >= from)) return { ok: false, message: "The last page comes on or after the first page." };
  if (choice.page_count && to > choice.page_count) return { ok: false, message: `${choice.file} has ${choice.page_count} pages. Choose pages up to ${choice.page_count}.` };
  const place: FormPlace = { requirement_id: choice.requirement_id, package_item_id: choice.package_item_id, from_page: from, to_page: to, by: input.actor_id, at: now.toISOString() };
  const before = form.form_place ?? null;
  if (before && before.requirement_id === place.requirement_id && before.package_item_id === place.package_item_id && before.from_page === from && before.to_page === to) {
    return { ok: true, message: "Nothing changed: it is linked there already.", place: before };
  }
  db.transaction((tx) => {
    tx.update(required_artifacts).set({ form_place: place }).where(eq(required_artifacts.required_artifact_id, form.required_artifact_id)).run();
    recordEvent(tx, {
      correlation_id: `form-place-${form.required_artifact_id}-${now.getTime()}`,
      rfp_id: input.rfp_id,
      event_type: "required_artifact.placed",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: before ? "linked" : "not_linked",
      new_state: "linked",
      related_object_type: "required_artifact",
      related_object_id: form.required_artifact_id,
      metadata: { artifact: form.name, title: choice.title, before, after: place, ...(input.via ? { via: input.via } : {}) },
    });
  });
  return { ok: true, message: `${form.name} is linked to ${choice.title}, ${pagesWords(place)}.`, place };
}

/** "page 4" or "pages 41-44". */
export const pagesWords = (p: Pick<FormPlace, "from_page" | "to_page">) => (p.from_page === p.to_page ? `page ${p.from_page}` : `pages ${p.from_page}-${p.to_page}`);

/** A form on the list a place or a send can be for: not merged into another, and not a plain requirement. */
export function formOn(db: Db, rfp_id: string, required_artifact_id: string): Form | undefined {
  const a = db.select().from(required_artifacts).where(and(eq(required_artifacts.required_artifact_id, required_artifact_id), eq(required_artifacts.rfp_id, rfp_id))).get();
  return a && !a.merged_into && a.kind !== "requirement" ? a : undefined;
}

/**
 * Whether the place a form was linked to is still in the RFP: its heading not removed, its file not
 * replaced. A place gone says so on the row, with Link to choose again.
 */
export function placeGone(db: Db, rfp_id: string, place: FormPlace, rows: ReadonlyArray<{ requirement_id: string }> = inDocumentOrder(db, rfp_id)): boolean {
  return goneFrom(place, pdfFiles(db, rfp_id), new Set(rows.map((r) => r.requirement_id)));
}
function goneFrom(place: FormPlace, files: ReadonlyMap<string, unknown>, ids: ReadonlySet<string>): boolean {
  if (!files.has(place.package_item_id)) return true;
  return !!place.requirement_id && !ids.has(place.requirement_id);
}
