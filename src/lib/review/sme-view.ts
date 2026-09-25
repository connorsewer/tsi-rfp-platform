import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { people, requirements, response_items, sme_questions, workflow_events } from "@/lib/domain/schema";
import { coverFor, rfpLob, type SubjectCover } from "@/lib/people/directory";
import { routeToOwner } from "./sme";
import { smeReplyNote, type SmeReplyNote, type SmeReplyRead } from "./sme-check";

/**
 * write-sme.md (WO-UI-25). One row per expert question on the RFP with what the list
 * and the detail show: who it's routed to, the answer it hangs off, the dispatch
 * record and the answer record. Read-only.
 */

export const SME_FILTERS = [
  { key: "all", label: "All", empty: "No expert questions on this RFP." },
  { key: "approval", label: "Needs approval", empty: "Nothing is waiting for dispatch approval." },
  { key: "waiting", label: "Waiting", empty: "Nothing is waiting on an expert." },
  { key: "overdue", label: "Overdue", empty: "Nothing is overdue." },
  { key: "answered", label: "Answered", empty: "No answers recorded yet." },
] as const;
export type SmeFilter = (typeof SME_FILTERS)[number]["key"];

export interface SmeRow {
  id: string;
  subject: string;
  body: string;
  status: string;
  domain: string;
  due_at: string | null;
  created_at: string;
  requirement_id: string | null;
  requirement_label: string | null;
  response_item_id: string | null;
  response_version: number | null;
  person: { id: string; name: string; department: string | null; title: string | null; away_until: string | null } | null;
  /** Audit E-06. Only when nobody is on file: the people Nikki can pick from, directory-listed first. */
  candidates: Array<{ id: string; name: string; department: string | null }> | null;
  /** D-022. Who else covers the subject area (the backup, or the owner when a backup was asked), for an overdue or away answer. */
  alternate: { name: string; role: "backup" | "owner"; phone: string | null; email: string | null } | null;
  /** The domain's routing today: primary owner, their backup, another owner, or nobody on file. */
  routing: "primary" | "backup" | "fallback" | "unassigned";
  dispatch: { by: string; at: string } | null;
  answer: { text: string; at: string | null; by: string | null; note: SmeReplyNote | null } | null;
}

/** Overdue is a state the sweep sets, or an open question past its due time. */
export function isOverdue(r: Pick<SmeRow, "status" | "due_at" | "answer">, now: Date): boolean {
  if (r.answer || r.status === "answered" || r.status === "withdrawn") return false;
  return r.status === "overdue" || (r.status === "awaiting_response" && !!r.due_at && Date.parse(r.due_at) < now.getTime());
}

export function inFilter(r: SmeRow, f: SmeFilter, now: Date): boolean {
  switch (f) {
    case "approval":
      return r.status === "pending_dispatch_approval";
    case "waiting":
      return (r.status === "approved_for_dispatch" || r.status === "awaiting_response") && !isOverdue(r, now);
    case "overdue":
      return isOverdue(r, now);
    case "answered":
      return r.status === "answered";
    default:
      return r.status !== "withdrawn";
  }
}

/** Open questions: the sub-nav count. */
export const isOpen = (r: Pick<SmeRow, "status">) => !["answered", "withdrawn", "draft"].includes(r.status);

const ORDER: Record<string, number> = { pending_dispatch_approval: 0, overdue: 1, awaiting_response: 2, approved_for_dispatch: 2, draft: 3, answered: 4, withdrawn: 5 };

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
    .all();
  const answeredBy = new Map(answeredEvents.map((e) => [e.id, e.actor] as const));
  // D-037: Jev's read of the reply rides on the same event.
  const replyNotes = new Map(answeredEvents.map((e) => [e.id, smeReplyNote(((e.metadata ?? {}) as { reply_read?: SmeReplyRead }).reply_read ?? null)] as const));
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
    const today = new Date().toISOString().slice(0, 10);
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
        subject: q.subject,
        body: q.body,
        status: q.status,
        domain: q.domain,
        due_at: q.due_at,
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
        answer: q.answer_text ? { text: q.answer_text, at: q.answered_at, by: answeredBy.get(q.sme_question_id) ?? null, note: replyNotes.get(q.sme_question_id) ?? null } : null,
      };
    })
    .sort((a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || (a.due_at ?? "9").localeCompare(b.due_at ?? "9"));
}
