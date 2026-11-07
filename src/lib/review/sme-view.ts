import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { statementsView } from "./statements";
import type { Db } from "@/lib/domain/db";
import { expert_file_reads, expert_pages, people, requirements, response_items, review_requests, sme_questions, workflow_events } from "@/lib/domain/schema";
import { coverFor, rfpLob, type SubjectCover } from "@/lib/people/directory";
import { routeToOwner } from "./sme";
import { smeReplyNote, type SmeReplyRead } from "./sme-check";
import type { SmeRow } from "./sme-rows";
import { expertQuestionText } from "@/lib/governance/expert-text";
import { sentWith, writerFiles } from "./writer-files";
import { lineWhere, splitFileReply } from "./file-reply";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { copyChoices, copyInBid } from "./expert-copy";

/**
 * write-sme.md (WO-UI-25). One row per expert question on the RFP with what the list
 * and the detail show: who it's routed to, the answer it hangs off, the dispatch
 * record and the answer record. Read-only.
 */

export { SME_FILTERS, inFilter, isOpen, isOverdue, type SmeFilter, type SmeRow } from "./sme-rows";

const ORDER: Record<string, number> = { pending_dispatch_approval: 0, overdue: 1, awaiting_response: 2, approved_for_dispatch: 2, draft: 3, answered: 4, withdrawn: 5 };

const OPEN_FOR_FILES = new Set(["awaiting_response", "overdue", "approved_for_dispatch"]);

export function smeView(db: Db, rfp_id: string): SmeRow[] {
  const rows = db.select().from(sme_questions).where(eq(sme_questions.rfp_id, rfp_id)).all();
  if (rows.length === 0) return [];
  const reqIds = [...new Set(rows.map((r) => r.requirement_id).filter((x): x is string => !!x))];
  const respIds = [...new Set(rows.map((r) => r.response_item_id).filter((x): x is string => !!x))];
  const reqs = new Map(
    reqIds.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(inArray(requirements.requirement_id, reqIds)).all().map((r) => [r.id, r.label ?? `Requirement ${r.ordinal + 1}`] as const) : [],
  );
  const versions = new Map(
    respIds.length ? db.select({ id: response_items.response_item_id, version: response_items.version }).from(response_items).where(inArray(response_items.response_item_id, respIds)).all().map((r) => [r.id, r.version] as const) : [],
  );
  const roster = new Map(db.select().from(people).all().map((p) => [p.person_id, p] as const));
  // Who recorded each answer lives on the event, not the row.
  const answeredEvents = db
    .select({ id: workflow_events.related_object_id, actor: workflow_events.actor_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "sme_question.answered")))
    .orderBy(workflow_events.sequence)
    .all();
  const answeredBy = new Map(answeredEvents.map((e) => [e.id, e.actor] as const));
  // D-037: Jev's read of the reply rides on the same event.
  const replyNotes = new Map(answeredEvents.map((e) => [e.id, smeReplyNote(((e.metadata ?? {}) as { reply_read?: SmeReplyRead }).reply_read ?? null)] as const));
  // A question Ask drafted in a conversation that read outside text carries the mark on its drafted event.
  const marked = new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "sme_question.drafted"), sql`json_extract(${workflow_events.metadata}, '$.marked') = 1`))
      .all()
      .map((e) => e.id),
  );
  // A person who moved the due date while the question waited keeps the day they chose.
  const picked = new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "sme_question.due_changed")))
      .all()
      .map((e) => e.id),
  );
  // D-273: who has an expert link that still opens, and which questions are open on one.
  const hasLink = new Set(db.select({ id: expert_pages.person_id }).from(expert_pages).where(and(eq(expert_pages.status, "open"), gt(expert_pages.expires_at, new Date().toISOString()))).all().map((d) => d.id));
  const onLink = new Set(
    db
      .select({ q: review_requests.sme_question_id, who: review_requests.reviewer_person_id })
      .from(review_requests)
      .where(and(eq(review_requests.rfp_id, rfp_id), eq(review_requests.target_type, "sme_question"), eq(review_requests.status, "open")))
      .all()
      .map((r) => `${r.q}:${r.who}`),
  );
  // D-337: files experts sent, by the questions they went with, in the order sent, each with the
  // lines Signet found for that question; D-337b1: and what the expert typed, as they typed it.
  // D-337b2: only the questions a file was recorded with (a writer's file goes one question at a time),
  // and who put each file in: the expert on their link, or a writer with a file the expert emailed.
  // D-401: each file's copy in the bid, or the forms it could go in for.
  const copies = new Map<string, NonNullable<NonNullable<SmeRow["fromFile"]>["files"][number]["copy"]>>();
  const copyOf = (id: string) => {
    if (!copies.has(id)) {
      const inBid = copyInBid(db, rfp_id, id);
      copies.set(id, {
        in_bid: inBid ? { name: inBid.name, batch: inBid.batch, exhibit_id: inBid.exhibit_id } : null,
        choices: inBid ? [] : copyChoices(db, rfp_id, id).filter((c) => !c.provided).map((c) => ({ id: c.required_artifact_id, name: c.name, best: c.best })),
      });
    }
    return copies.get(id)!;
  };
  const sentFiles = new Map<string, { typed: string | undefined; by: "expert" | "writer"; files: NonNullable<SmeRow["fromFile"]>["files"] }>();
  for (const f of db.select().from(expert_file_reads).where(eq(expert_file_reads.rfp_id, rfp_id)).all().filter((f) => f.sent_at && !(f.status === "removed" && f.uploaded_via === "expert_link")).sort((a, b) => a.sent_at!.localeCompare(b.sent_at!) || a.uploaded_at.localeCompare(b.uploaded_at))) {
    const sent = new Set(sentWith(f));
    for (const r of (f.results ?? []).filter((x) => sent.has(x.sme_question_id))) {
      const had = sentFiles.get(r.sme_question_id) ?? { typed: undefined, by: f.uploaded_via === "writer" ? ("writer" as const) : ("expert" as const), files: [] };
      const lines = (f.status === "read" || f.status === "removed") && r.answered ? r.quotes.map((x) => ({ where: lineWhere(x.page, null), text: x.text })) : [];
      // A removed file Signet never read (kept for a gate, or removed while reading) shows as saved, not read.
      const kept = f.status === "kept" || (f.status === "removed" && !f.ai_run_id);
      sentFiles.set(r.sme_question_id, {
        ...had,
        typed: had.typed ?? r.typed,
        files: [...had.files, { id: f.expert_file_read_id, name: f.file_name, kept, lines, added_by: f.uploaded_via === "writer" ? f.uploaded_by : null, ...(f.status === "removed" ? {} : { copy: copyOf(f.expert_file_read_id) }) }],
      });
    }
  }
  const fromFile = (id: string, answer: string | null, in_document = false): SmeRow["fromFile"] | undefined => {
    const sent = sentFiles.get(id);
    if (!sent) return undefined;
    // D-399: a file kept beside a section's one answer saves on its own, so it shows before any answer does;
    // their words are the answer as it stands. Only the expert takes one off (it is then left out above).
    if (in_document) return { typed: answer ?? "", by: sent.by, files: sent.files };
    if (!answer) return undefined;
    // A reply sent before D-337b1 kept no typed words: they are read back from the recorded reply.
    return { typed: sent.typed ?? splitFileReply(answer)?.typed ?? "", by: sent.by, files: sent.files };
  };
  // D-337b2: an open question's files a writer added, and Signet's reading of them for that question.
  const withStatements = (q: (typeof rows)[number]) => {
    const v = statementsView(db, q);
    return v ? { statements: v } : {};
  };
  const withFiles = (id: string) => {
    const w = writerFiles(db, rfp_id, id);
    return w ? { writerFiles: w } : {};
  };
  const lob = rfpLob(db, rfp_id);
  const routes = new Map<string, ReturnType<typeof routeToOwner>>();
  const route = (domain: string) => {
    if (!routes.has(domain)) routes.set(domain, routeToOwner(db, domain, { lob }));
    return routes.get(domain)!;
  };
  const covers = new Map<string, SubjectCover>();
  const cover = (domain: string) => {
    if (!covers.has(domain)) covers.set(domain, coverFor(db, domain, { lob }));
    return covers.get(domain)!;
  };
  const alternateFor = (domain: string, person_id: string | null): SmeRow["alternate"] => {
    const c = cover(domain);
    const other = c.owner && c.owner.person_id !== person_id ? { p: c.owner, role: "owner" as const } : c.backup && c.backup.person_id !== person_id ? { p: c.backup, role: "backup" as const } : null;
    return other ? { name: other.p.name, role: other.role, phone: other.p.phone, email: other.p.email } : null;
  };

  let everyone: NonNullable<SmeRow["candidates"]> | null = null;
  const candidates = (): NonNullable<SmeRow["candidates"]> => {
    const today = dayInZone(new Date(), teamZone());
    everyone ??= [...roster.values()]
      .filter((x) => !x.away_until || x.away_until < today)
      .map((x) => ({ id: x.person_id, name: x.name, department: x.department }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return everyone;
  };

  return rows
    .map((q): SmeRow => {
      const p = q.sme_person_id ? roster.get(q.sme_person_id) : undefined;
      return {
        id: q.sme_question_id,
        subject: expertQuestionText(q.subject),
        body: expertQuestionText(q.body),
        status: q.status,
        domain: q.domain,
        // The clock starts at approval, so a question waiting for it has no due date unless a person picked one.
        due_at: q.status === "pending_dispatch_approval" && !picked.has(q.sme_question_id) ? null : q.due_at,
        created_at: q.created_at,
        requirement_id: q.requirement_id,
        requirement_label: q.requirement_id ? (reqs.get(q.requirement_id) ?? null) : null,
        response_item_id: q.response_item_id,
        response_version: q.response_item_id ? (versions.get(q.response_item_id) ?? null) : null,
        person: p ? { id: p.person_id, name: p.name, department: p.department, title: p.title, away_until: p.away_until } : null,
        candidates: p ? null : candidates(),
        alternate: alternateFor(q.domain, q.sme_person_id),
        routing: p ? route(q.domain).routing : "unassigned",
        dispatch: q.dispatch_approved_by && q.dispatch_approved_at ? { by: q.dispatch_approved_by, at: q.dispatch_approved_at } : null,
        link: { on: !!q.sme_person_id && onLink.has(`${q.sme_question_id}:${q.sme_person_id}`), has: !!q.sme_person_id && hasLink.has(q.sme_person_id) },
        ...(marked.has(q.sme_question_id) ? { marked: true as const } : {}),
        answer: q.answer_text ? { text: q.answer_text, at: q.answered_at, by: answeredBy.get(q.sme_question_id) ?? null, note: replyNotes.get(q.sme_question_id) ?? null } : null,
        ...(fromFile(q.sme_question_id, q.answer_text, !!q.expert_document_id) ? { fromFile: fromFile(q.sme_question_id, q.answer_text, !!q.expert_document_id) } : {}),
        ...(q.sme_person_id && !q.answer_text && OPEN_FOR_FILES.has(q.status) && !q.expert_document_id ? withFiles(q.sme_question_id) : {}),
        ...withStatements(q),
      };
    })
    .sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || (a.due_at ?? "9").localeCompare(b.due_at ?? "9"));
}
