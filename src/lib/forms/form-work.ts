import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { expert_documents, expert_file_reads, people, required_artifacts, sme_questions } from "@/lib/domain/schema";
import { stepLateWords } from "@/lib/rfp/deadline-state";
import { copiesInBid } from "@/lib/review/expert-copy";
import { foundPages, pagesWords, placeSite, rankPlaces, type FormPlace, type PlaceChoice, type PlaceSite } from "./form-place";
import type { RowsRead } from "@/lib/extract/list-confirm";

/**
 * D-412. Where each form stands, read in one place and never stored: the Forms and exhibits list, the
 * RFP viewer's band and Ask all read it here. In the bid when the form is provided; else Copy back when
 * a copy came back on one of its sends and nobody used it yet; else Late or With <name> while a send is
 * open; else Not sent. Rows needing attention come first, In the bid last.
 */

import type { FormState } from "./form-states";
import { askKindsWhere } from "@/lib/review/ask-kinds";

/** The kinds of send that are a form to fill in (ask-kinds.ts). */
const FORM_KINDS = askKindsWhere((k) => k.form);
export { STATE_ORDER, type FormState } from "./form-states";

export interface FormCopyBack {
  expert_file_read_id: string;
  file_name: string;
  /** Who sent it back. */
  person: string;
  sent_at: string;
  /** The send it came back on, so Close <name>'s send can follow it. */
  expert_document_id: string;
}

export interface FormWork {
  required_artifact_id: string;
  state: FormState;
  /** "Kelsey Hart" while a send is open. */
  with: { expert_document_id: string; person_id: string; person: string; since: string; due_at: string | null; late: string | null } | null;
  /** The latest send's expert said the form is not theirs, and who should fill it in; until it is sent again. */
  declined: { person: string; words: string } | null;
  /** Copies back on its sends that are not in the bid yet, oldest first. */
  copies: FormCopyBack[];
  /** Where it is in the RFP, as a person linked it; null until they do. */
  place: (FormPlace & { title: string; pages: string; gone: boolean }) | null;
}

/** The RFP's forms: not merged into another, and not a requirement row. */
const formsOn = (db: Db, rfp_id: string) => db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all().filter((a) => !a.merged_into && a.kind !== "requirement");

export function formWork(db: Db, rfp_id: string, now: Date = new Date(), site: PlaceSite = placeSite(db, rfp_id), forms = formsOn(db, rfp_id)): Map<string, FormWork> {
  const out = new Map<string, FormWork>();
  if (!forms.length) return out;
  const sends = db
    .select()
    .from(expert_documents)
    .where(and(eq(expert_documents.rfp_id, rfp_id), inArray(expert_documents.ask_kind, FORM_KINDS)))
    .all()
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const qs = sends.length ? db.select().from(sme_questions).where(inArray(sme_questions.expert_document_id, sends.map((d) => d.expert_document_id))).all() : [];
  const qDoc = new Map(qs.map((q) => [q.sme_question_id, q.expert_document_id!] as const));
  const files = qs.length
    ? db
        .select()
        .from(expert_file_reads)
        .where(and(eq(expert_file_reads.rfp_id, rfp_id), eq(expert_file_reads.status, "kept")))
        .all()
        .filter((f) => f.sent_at && (f.results ?? []).some((r) => qDoc.has(r.sme_question_id)))
        .sort((a, b) => a.uploaded_at.localeCompare(b.uploaded_at))
    : [];
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  const inBid = files.length ? copiesInBid(db, rfp_id) : new Set<string>();
  for (const a of forms) {
    const mine = sends.filter((d) => d.required_artifact_id === a.required_artifact_id);
    const said = (d: (typeof mine)[number]) => qs.find((x) => x.expert_document_id === d.expert_document_id);
    const open = mine.find((d) => !d.closed_at && said(d)?.verdict !== "not_ours") ?? null;
    const latest = mine[0];
    const no = !open && latest && said(latest)?.verdict === "not_ours" ? said(latest) : undefined;
    const docs = new Set(mine.map((d) => d.expert_document_id));
    const copies: FormCopyBack[] = files
      .map((f) => ({ f, doc: (f.results ?? []).map((r) => qDoc.get(r.sme_question_id)).find((d) => d && docs.has(d)) }))
      .filter((x): x is { f: (typeof files)[number]; doc: string } => !!x.doc && !inBid.has(x.f.expert_file_read_id))
      .map(({ f, doc }) => ({ expert_file_read_id: f.expert_file_read_id, file_name: f.file_name, person: names.get(f.sme_person_id ?? "") ?? "An expert", sent_at: f.sent_at!, expert_document_id: doc }));
    const q = open ? qs.find((x) => x.expert_document_id === open.expert_document_id) : undefined;
    const late = open && q && q.status !== "answered" ? stepLateWords(q.due_at, now) : null;
    const state: FormState = a.provided ? "in_bid" : copies.length ? "copy_back" : late ? "late" : open ? "with" : "not_sent";
    let place: FormWork["place"] = null;
    if (a.form_place) {
      const p = a.form_place;
      const title = site.base().find((c) => c.package_item_id === p.package_item_id && c.requirement_id === p.requirement_id)?.title;
      place = { ...p, title: title ?? "its place in the RFP", pages: pagesWords(p), gone: !title || site.gone(p) };
    }
    out.set(a.required_artifact_id, {
      required_artifact_id: a.required_artifact_id,
      state,
      with: open ? { expert_document_id: open.expert_document_id, person_id: open.person_id, person: names.get(open.person_id) ?? "An expert", since: open.created_at, due_at: q?.due_at ?? null, late } : null,
      copies,
      place,
      declined: no ? { person: names.get(latest!.person_id) ?? "The expert", words: no.answer_text ?? "" } : null,
    });
  }
  return out;
}

/** The words of each state, as the row's chip says them. */
export function stateWords(w: Pick<FormWork, "state" | "with">): string {
  switch (w.state) {
    case "copy_back":
      return "Copy back";
    case "late":
      return w.with?.late ?? "Late";
    case "with":
      return `With ${w.with?.person.split(" ")[0] ?? "an expert"}`;
    case "not_sent":
      return "Not sent";
    case "in_bid":
      return "In the bid";
  }
}

/** What a form's row on Forms and exhibits shows and acts on: its state, where it is, and where it could be. */
export interface FormWorkView {
  state: FormState;
  words: string;
  with: { person_id: string; person: string; since: string; due_at: string | null; late: string | null } | null;
  copies: Array<{ id: string; file_name: string; person: string; sent_at: string }>;
  place: { title: string; pages: string; gone: boolean; package_item_id: string; requirement_id: string | null; from_page: number; to_page: number } | null;
  declined: { person: string; words: string } | null;
  /** Where Link to the RFP may put it, the closest first; empty for a form in the bid or out with an expert. */
  places: PlaceChoice[];
}

/** The work list's view of every form on the RFP, by id. `read` is the RFP's rows when the caller has read them. */
export function formWorkViews(db: Db, rfp_id: string, now: Date = new Date(), read?: RowsRead): Map<string, FormWorkView> {
  const site = placeSite(db, rfp_id, read);
  const forms = formsOn(db, rfp_id);
  const work = formWork(db, rfp_id, now, site, forms);
  const linkable = (w: FormWork) => w.state !== "in_bid" && !w.with;
  const linkables = forms.filter((f) => linkable(work.get(f.required_artifact_id)!));
  const toLink = linkables.length && site.base().length ? linkables : [];
  const found = foundPages(db, toLink);
  const places = new Map(toLink.map((f) => [f.required_artifact_id, rankPlaces(f, found.get(f.required_artifact_id)!, site.base(), 12)] as const));
  const out = new Map<string, FormWorkView>();
  for (const [id, w] of work) {
    out.set(id, {
      state: w.state,
      words: stateWords(w),
      with: w.with ? { person_id: w.with.person_id, person: w.with.person, since: w.with.since, due_at: w.with.due_at, late: w.with.late } : null,
      copies: w.copies.map((c) => ({ id: c.expert_file_read_id, file_name: c.file_name, person: c.person, sent_at: c.sent_at })),
      place: w.place ? { title: w.place.title, pages: w.place.pages, gone: w.place.gone, package_item_id: w.place.package_item_id, requirement_id: w.place.requirement_id, from_page: w.place.from_page, to_page: w.place.to_page } : null,
      declined: w.declined,
      places: places.get(id) ?? [],
    });
  }
  return out;
}
