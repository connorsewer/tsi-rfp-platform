import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { sme_questions } from "@/lib/domain/schema";
import { deskEntries, type DeskEntry, type DeskScope, type Preview } from "./expert-desk";
import type { ExpertDocumentRow } from "./expert-document";
import { deskDocuments } from "./expert-document-view";
import { DONE_SHOWN_DAYS, pageRfps, type PageRow } from "./expert-page";
import { DAY_MS } from "@/lib/time/day";

/**
 * What an expert's link lists for one RFP (D-212) or for every RFP (D-273): the documents sent whole,
 * the items waiting, and the ones done. A document's items show on its own page, so the list shows
 * the document once and leaves its items out.
 */

export interface DocRow {
  doc: ExpertDocumentRow;
  answered: number;
  total: number;
  /** Still waiting for the person: not closed, and not every item answered. */
  open: boolean;
}

export interface RfpSection {
  rfp_id: string;
  name: string;
  due: string | null;
  zone: string | null;
  docs: DocRow[];
  /** Every item on the link for this RFP, open first by due date, for the way from one to the next. */
  entries: DeskEntry[];
  todo: DeskEntry[];
  done: DeskEntry[];
  /** Documents and items still waiting. */
  things: number;
  /** The soonest date anything waiting is due, or the RFP's own due date; null when nothing waits. */
  soonest: string | null;
}

export const waiting = (e: DeskEntry) => e.link.state === "open" && !e.link.superseded;

/** One RFP's part of a person's link. `since` drops what was done before it (the link across RFPs keeps 30 days). */
export function rfpSection(db: Db, scope: DeskScope, token: string, rfp: { name: string; due: string | null; zone: string | null }, opts: { now?: Date; since?: Date; preview?: Preview } = {}): RfpSection {
  const docs = deskDocuments(db, scope);
  const inDocs = docs.length
    ? db
        .select({ id: sme_questions.sme_question_id, doc: sme_questions.expert_document_id, answer: sme_questions.answer_text, status: sme_questions.status })
        .from(sme_questions)
        .where(inArray(sme_questions.expert_document_id, docs.map((d) => d.expert_document_id)))
        .all()
        .filter((q) => q.status !== "withdrawn")
    : [];
  const docOf = new Set(inDocs.map((q) => q.id));
  const since = opts.since?.toISOString();
  const recent = (at: string | null) => !since || !at || at >= since;
  const entries = deskEntries(db, scope, token, opts.now, opts.preview)
    .filter((e) => !(e.link.state !== "unknown" && e.link.request.target_type === "sme_question" && docOf.has(e.link.request.target_id)) && (waiting(e) || (e.link.state !== "unknown" && recent(e.link.request.completed_at))))
    .map((e, i) => ({ ...e, index: i + 1 }));
  const docRows = docs
    .map((d) => {
      const mine = inDocs.filter((q) => q.doc === d.expert_document_id);
      const answered = mine.filter((q) => q.answer?.trim()).length;
      return { doc: d, answered, total: mine.length, open: !d.closed_at && answered < mine.length };
    })
    .filter((d) => d.open || recent(d.doc.closed_at ?? d.doc.finished_at ?? d.doc.created_at));
  const todo = entries.filter(waiting);
  const open = docRows.filter((d) => d.open);
  const dates = [...todo.map((e) => e.due_at), ...(open.length ? [rfp.due] : [])].filter((d): d is string => !!d).sort();
  const things = todo.length + open.length;
  return { rfp_id: scope.rfp_id, ...rfp, docs: docRows, entries, todo, done: entries.filter((e) => !waiting(e)), things, soonest: things ? (dates[0] ?? rfp.due) : null };
}

/** Every RFP on a person's link across RFPs: the ones with something waiting first, soonest due first, then the rest. */
export function pageSections(db: Db, page: Pick<PageRow, "person_id">, token: string, now: Date = new Date(), preview?: Preview): RfpSection[] {
  const since = new Date(now.getTime() - DONE_SHOWN_DAYS * DAY_MS);
  return pageRfps(db, page.person_id)
    .map((r) => rfpSection(db, { rfp_id: r.rfp_id, person_id: page.person_id }, token, r, { now, since, preview }))
    .filter((s) => s.things || s.done.length || s.docs.length)
    .sort((a, b) => (b.things ? 1 : 0) - (a.things ? 1 : 0) || (a.soonest ?? "9").localeCompare(b.soonest ?? "9") || a.name.localeCompare(b.name));
}
