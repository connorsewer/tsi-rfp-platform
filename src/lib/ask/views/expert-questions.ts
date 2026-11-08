import { reviewPage } from "@/lib/review/review-page";
import { evidenceWords } from "@/lib/review/packets";
import { SME_FILTERS, inFilter, isOverdue, type SmeFilter, type SmeRow } from "@/lib/review/sme-rows";
import { actorName } from "@/lib/shell/people";
import { rfpAsksLive } from "@/lib/rfp/asks-live";
import { dayInZone, teamZone } from "@/lib/time/zone";
import { figureNamer } from "@/lib/exhibits/read";
import { figuresAsWords } from "@/lib/exhibits/figures";
import { stripMarkers } from "@/lib/write/citations";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { linesOf } from "./lines";
import { rowsAsWords } from "@/lib/text/rich";
import { namer } from "@/lib/extract/row-name-db";

const FILTERS: readonly string[] = SME_FILTERS.map((f) => f.key);

/** The open question as the detail shows it: who it goes to, the body, the dispatch and the answer. */
function openQuestion(r: SmeRow, now: Date, live: boolean, name: (id: string | null) => string | null) {
  const overdue = isOverdue(r, now, live);
  const away = !!r.person?.away_until && r.person.away_until >= dayInZone(now, teamZone());
  return {
    id: r.id,
    subject: outside("buyer_file", r.subject),
    status: r.status,
    overdue,
    due: r.due_at,
    to: r.person ? { name: r.person.name, role: r.person.title ?? r.person.department } : null,
    subject_area: r.domain,
    routing: r.routing,
    // D-022: who else covers the area, with the phone and email the page shows, only while an unanswered question is overdue or its expert away.
    cover:
      r.alternate && !r.answer && (overdue || away)
        ? { away_until: away ? r.person!.away_until : null, ask_instead: { name: r.alternate.name, role: r.alternate.role, phone: r.alternate.phone, email: r.alternate.email } }
        : null,
    on: r.requirement_id ? { requirement_id: r.requirement_id, label: r.requirement_label, version: r.response_version } : null,
    body: outside("buyer_file", r.body),
    dispatch: r.dispatch ? { by: name(r.dispatch.by), at: r.dispatch.at } : null,
    answer:
      r.answer && r.status !== "pending_dispatch_approval" && r.status !== "withdrawn"
        ? { text: outside("expert_reply", r.answer.text), at: r.answer.at, by: name(r.answer.by), jev: r.answer.note?.text ?? null }
        : null,
    // D-337b2: files the expert emailed that a writer added, not yet recorded with this question. Their lines are
    // Signet's reading, never the expert's words; sme_answer_record takes the ids, on a card a person presses.
    files: r.writerFiles?.files.length ? expertFiles(r.writerFiles, name) : null,
    // D-399: the files that went with the recorded answer, by name (the sender's words), and whether Signet read them.
    // D-401: in_bid_as, the form its copy is in the bid for, or null while it is in for none (use_expert_copy puts it in).
    ...(r.fromFile ? { sent_files: r.fromFile.files.map((f) => ({ expert_file_read_id: f.id, name: outside("ask_file", f.name), read_by_signet: !f.kept, ...(f.copy ? { in_bid_as: f.copy.in_bid?.name ?? null } : {}) })) } : {}),
    // D-338: the short statements the expert checks, with the draft words each came from; a correction is the expert's words.
    statements: r.statements
      ? {
          signet_can_make: r.statements.can_make && r.statements.draft,
          can_change: r.statements.changeable,
          items: r.statements.items.map((s) => ({
            id: s.id,
            text: s.text,
            from_draft: s.source,
            checked: s.answer ? { answer: s.answer.answer, correction: s.answer.correction ? outside("expert_reply", s.answer.correction) : null } : null,
          })),
        }
      : null,
  };
}

function expertFiles(w: NonNullable<SmeRow["writerFiles"]>, name: (id: string | null) => string | null) {
  return {
    kept_not_read: w.gate,
    reading: w.status === "reading",
    files: w.files.map((f) => ({ expert_file_read_id: f.id, name: outside("ask_file", f.name), state: f.status, added_by: name(f.added_by), why_not_read: f.failure })),
    signets_reading: w.gate
      ? null
      : {
          note: `Signet's reading of the files. These lines are not ${w.expert.name}'s words, and nothing is recorded until a person records an answer.`,
          found: w.lines.length > 0,
          lines: w.lines.map((l) => ({ text: outside("expert_reply", l.text), page: l.page, file: outside("ask_file", l.file_name) })),
        },
  };
}

/**
 * Review › Expert questions, opened on `?status=` and `?q=` as the page is: the questions in the
 * filter and the open one with who it goes to, its body, the dispatch and the answer. With
 * `?view=packets` (and `?person=`), Reviewer packets: who has answers waiting, one reviewer's
 * packet, and every review link on the RFP, never a link's token or address. An expert question
 * is drafted from the buyer's question and quotes it, so its subject and body come back marked as
 * the buyer's, as does a packet's question. An expert's answer and a reviewer's reason through a
 * review link are the expert's, marked too.
 */
export const expertQuestionsView = defineView({
  route: "/rfps/[rfp_id]/review",
  title: "Expert questions",
  lists: {
    questions: {
      label: "Expert questions",
      one: "expert question",
      columns: {
        subject: { label: "Question", type: "outside" },
        on: { label: "On", type: "id" },
        to: { label: "Expert", type: "text" },
        status: { label: "Status", type: "state" },
        due: { label: "Due", type: "date" },
      },
      filters: ["status"],
      href: (row, { rfp_id }) => `/rfps/${rfp_id}/review?q=${row.id}`,
    },
  },
  read: ({ db, params, search }) => {
    const p = reviewPage(db, params.rfp_id, { view: search.get("view") ?? undefined, person: search.get("person") ?? undefined });
    if (!p) return null;

    if (!p.packets) {
      const now = new Date();
      // D-332: past the RFP's deadline an open question is neither late nor waiting, as the page says.
      const live = rfpAsksLive(db, params.rfp_id, now);
      const roster = new Map(Object.entries(p.roster));
      const name = (id: string | null) => (id ? actorName(id, roster) : null);
      const status = search.get("status") ?? "";
      const filter = (FILTERS.includes(status) ? status : "all") as SmeFilter;
      const shown = p.rows.filter((r) => inFilter(r, filter, now, live));
      const open = shown.find((r) => r.id === search.get("q")) ?? shown[0] ?? null;
      return {
        showing: "expert_questions",
        filter,
        counts: Object.fromEntries(SME_FILTERS.map((f) => [f.key, p.rows.filter((r) => inFilter(r, f.key, now, live)).length])),
        questions: shown.map((r) => ({ id: r.id, subject: outside("buyer_file", r.subject), status: r.status, overdue: isOverdue(r, now, live), on: r.requirement_label, to: r.person?.name ?? null, due: r.due_at })),
        open: open ? openQuestion(open, now, live, name) : null,
      };
    }

    const { reviewers, packet, linkRows } = p;
    const lines = linesOf(db, packet?.items.map((e) => e.requirement.requirement_id) ?? []);
    // D-233: a graphic reads as "[Graphic: name]".
    const graphic = figureNamer(db, params.rfp_id);
    const named = namer(db, params.rfp_id);
    return {
      showing: "reviewer_packets",
      reviewers: reviewers.map((r) => ({ person_id: r.person_id, name: r.name, department: r.department, answers: r.item_count })),
      packet: packet
        ? {
            person_id: packet.person_id,
            name: packet.name,
            department: packet.department,
            subject_areas: [...new Set(packet.items.flatMap((e) => e.matched_domains))],
            due: packet.due_at,
            answers: packet.items.map((e) => ({
              requirement_id: e.requirement.requirement_id,
              label: named(e.requirement),
              question: lines.line(e.requirement.requirement_id, rowsAsWords(e.requirement.requirement_text)),
              asked_to_confirm: e.requested_action,
              version: e.response_item.version,
              answer: stripMarkers(figuresAsWords(e.response_item.response_text, graphic)),
              evidence: e.evidence.map(evidenceWords),
            })),
          }
        : null,
      // Never the token or the link's address: those are the reviewer's credential.
      review_links: linkRows.map((r) => ({
        id: r.review_id,
        reviewer: r.reviewer,
        department: r.department,
        on: r.answerLabel,
        version: r.version,
        status: r.shownStatus,
        verdict: r.action,
        completed_at: r.completed_at,
        open_until: r.shownStatus === "open" ? r.expires_at : null,
        reason: outside("expert_reply", r.reason),
      })),
    };
  },
});
