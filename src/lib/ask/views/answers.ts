import { MARK_WORDS } from "@/lib/export/sheet-mark-words";
import { threadsByQuestion, type ThreadView } from "@/lib/comments/comments";
import type { Db } from "@/lib/domain/db";
import { clipAtWord } from "@/lib/text/clip";
import { encodeFlag } from "@/lib/tsi/governance-map";
import { ANSWER_FILTERS, filterOf, matchesFilter, type AnswerFilter, type AnswerRow } from "@/lib/write/answers";
import { answersPage } from "@/lib/write/answers-page";
import { stripMarkers, stripMarkersKeepLines } from "@/lib/write/citations";
import { declineWords } from "@/lib/write/starts";
import { actorName } from "@/lib/shell/people";
import { outside, typed } from "../untrusted";
import { defineView, type ViewContext } from "../view";
import { entryWords } from "./library";
import { exhibitsFor, figureNamer } from "@/lib/exhibits/read";
import { guessesWaiting } from "@/lib/draft/guess-hold";
import { figuresAsWords, withoutFigures } from "@/lib/exhibits/figures";
import { exhibitsForAsk } from "./exhibits";
import { rfpLines } from "./lines";

/**
 * Draft › Answers, opened on `?filter=` and `?requirement=` as the page is: the list in its
 * sections, the run's state, and the open question with its answer and everything said about it.
 * The questions are the buyer's, and so is anything that quotes them: an addendum's mention, the
 * buyer's answer, a send-back's reason (which can carry either). An expert's reply and a review
 * link's verdict are the expert's, and an unreviewed import's title among the answer's sources is
 * its document's. All of it comes back marked, except the question lines and section titles a
 * person has reviewed with nothing planted in them (`./lines`).
 */
async function readAnswers({ db, principal, params, search }: ViewContext, defaultFilter: AnswerFilter) {
  const query = { filter: search.get("filter") ?? undefined, requirement: search.get("requirement") ?? undefined, q: search.get("q") ?? undefined, version: search.get("version") ?? undefined };
  const p = await answersPage(db, params.rfp_id, { personId: principal.person_id, actorId: principal.actor_id }, query, defaultFilter);
  if (!p) return null;
  // The questions come from Requirements once the package's files are read.
  if (p.empty) return { questions: 0, files_read: p.hasReadFiles };
  const roster = new Map(p.roster.map((x) => [x.id, x.name] as const));
  const name = (id: string | null | undefined) => (id ? actorName(id, roster) : null);
  const { detail, filter } = p;
  const r = detail.requirement;
  const lines = rfpLines(db, params.rfp_id);
  const item = detail.item;
  const graphic = figureNamer(db, params.rfp_id);

  const sections = new Map<string, AnswerRow[]>();
  for (const row of p.rows.filter((x) => matchesFilter(x, filter, query.q))) sections.set(row.section, [...(sections.get(row.section) ?? []), row]);

  return {
    filter,
    search: query.q ?? null,
    counts: Object.fromEntries(ANSWER_FILTERS.map((f) => [f, p.rows.filter((x) => matchesFilter(x, f)).length])),
    run: {
      drafting: p.drafting && p.job ? { autopilot: !!(p.job.payload as { autopilot?: boolean }).autopilot, progress: p.job.progress, message: p.job.progress_message } : null,
      without_a_draft: p.remaining,
      draft_cost_each_usd: p.perDraft || null,
      library_could_not_answer: p.declines.size,
      expert_questions_first_drafts_wrote: p.waiting,
      // D-506: best guesses wait as proposed changes until a person keeps or removes them.
      best_guesses_waiting: guessesWaiting(db, params.rfp_id),
      clean_to_approve: p.clean,
      without_an_owner: p.unassigned,
      last_submission: p.last && p.last.ready > 0 ? { year: p.last.bid.year, ready: p.last.ready, ...(p.last.bid.went_out ? {} : { cancelled_before_submission: true }) } : null,
      // D-515: how fully new drafts answer, and whether the deal owner's setting chose it.
      drafting_speed: { speed: p.draftingNotes.speed.speed, ...(p.draftingNotes.speed.from === "owner" ? { from_deal_owner: p.draftingNotes.speed.owner } : {}) },
      drafting_notes: { notes: p.draftingNotes.notes || null, answers_to_apply_to: p.draftingNotes.targets.length, approved: p.draftingNotes.approved, applying: p.draftingNotes.running, changes_waiting: p.pendingChanges },
      consistency: p.consistency,
    },
    sections: [...sections].map(([section, rows]) => ({
      section: lines.title(section),
      questions: rows.map((x) => ({
        requirement_id: x.requirement_id,
        label: x.label,
        question: lines.line(x.requirement_id, clipAtWord(x.text, 160)),
        state: filterOf(x),
        status: x.status,
        version: x.version,
        owner: x.owner_name,
        flagged: x.flagged,
        review_order: x.risk_rank,
        // D-222: a File upload row takes a file, not words; a tied exhibit fills it.
        ...(x.slot ? { file_slot: x.slot } : {}),
      })),
    })),
    // A filter with nothing in it opens no answer.
    open: p.emptyFilter
      ? null
      : {
          question: {
            requirement_id: r.requirement_id,
            label: r.label,
            text: lines.line(r.requirement_id, r.text),
            response_type: r.response_type,
            // D-333: a Checkbox question's boxes, and which TSI marks; only a person marks one (answer_choose_option).
            ...(r.boxes ? { boxes: { options: r.boxes.options, marked: r.boxes.marked, ...(r.boxes.gone.length ? { marked_but_no_longer_in_words: r.boxes.gone } : {}) } } : {}),
            category: r.category,
            mandatory: r.mandatory_level,
            fills: r.answer_slot ? { sheet: r.answer_slot.sheet, cell: r.answer_slot.cell } : null,
            // D-451: the X in the buyer's spreadsheet; only a person chooses one (sheet_mark, on its card). Additional cost is the person's alone.
            // D-562: a two-mark sheet (Meets / Does Not Meet) lists its marks under the buyer's headers, and has no partial.
            // D-593 PR C: Signet's suggestion, labelled as Signet's, with whether it was read from the answer as it is now. Never the mark.
            ...(r.sheet_marks ? { spreadsheet_mark: { mark: r.sheet_marks.mark, ...(r.sheet_marks.choices.every((c) => c.label === MARK_WORDS[c.value]) ? {} : { choices: r.sheet_marks.choices.map((c) => ({ mark: c.value, column: outside("buyer_file", c.label) })) }), ...(r.sheet_marks.cost_label ? { additional_cost: { column: outside("buyer_file", r.sheet_marks.cost_label), answer: r.sheet_marks.cost } } : {}), ...(r.sheet_marks.suggested?.mark ? { signets_suggestion: { mark: r.sheet_marks.suggested.mark, why: r.sheet_marks.suggested.reason, for_the_answer_now: r.sheet_marks.suggested.current } } : {}) } } : {}),
            // D-563: the row's other cells to fill, under the buyer's headers, with this version's values. A person sets one with
            // answer_field_set on its card, or takes one off the row with answer_field_off.
            ...(r.fields.length
              ? {
                  spreadsheet_fields: {
                    answer_column: r.answer_label ? outside("buyer_file", r.answer_label) : null,
                    fields: r.fields.map((f) => ({ cell: f.cell, header: outside("buyer_file", f.label), value: f.value, by: name(f.by) })),
                  },
                }
              : {}),
            character_limit: r.character_limit,
            owner: name(r.owner_id),
            expert: p.cover ? { domain: p.cover.domain, subject: p.cover.subject, asks: p.cover.ask?.name ?? null, why: p.cover.why } : null,
            can_ask_buyer: p.canAskBuyer,
            buyer_questions_due: p.questionsDue,
            summary_of: p.summary,
            contract_term: p.term ? { clause: p.term.clause.label, last: p.term.last ? { rfp: p.term.last.rfp_label, position: p.term.last.position, excerpt: p.term.last.excerpt, outcome: p.term.last.outcome } : null, earlier: p.term.earlier, exceptions: p.term.exceptions } : null,
          },
          declined: p.decline ? declineWords(p.decline) : null,
          // D-222: the exhibits tied to it. On a File upload row they are the answer, and no draft is written.
          exhibits: exhibitsForAsk(db, params.rfp_id, exhibitsFor(db, params.rfp_id, r.requirement_id)),
          answer: item
            ? {
                // The version's own id, which a review link to it takes (`review_link_create`).
                response_item_id: item.response_item_id,
                version: item.version,
                latest_version: detail.latestVersion,
                versions: detail.versions,
                status: item.status,
                // D-233: a graphic reads as "[Graphic: name]"; the count is the words'.
                text: stripMarkersKeepLines(figuresAsWords(item.response_text, graphic)),
                characters: withoutFigures(item.response_text).length,
                by: item.edited_by ? name(item.edited_by) : item.ai_run_id ? "first draft" : null,
                restored_from: item.restored_from,
                reused_from: p.reused,
                revised_from: p.revision,
                risk_score: item.risk_score,
                checked: p.checked,
                checking_now: p.checkingNow,
                flags: item.flags.map((f) => ({ flag: encodeFlag(f).label, verdict: f.verdict, claim: stripMarkers(f.claim_text) })),
                claims: item.claims.map((c) => ({ claim: c.claim_text, support: c.support_class, sources: c.source_ids.length })),
                unsupported_inferences: item.unsupported_inferences,
                open_questions: detail.openQuestions,
                sources: detail.sourceSet?.map((s) => ({ id: s.content_item_id, title: entryWords(s.trust_status, s.title), trust: s.trust_status })) ?? null,
                restricted_sources: item.restricted.map((s) => ({ id: s.id, title: entryWords(s.trust_status, s.title), words: s.words })),
                approval: detail.approval ? { by: name(detail.approval.actor_id), at: detail.approval.at, override_reason: detail.approval.override_reason, overridden_flags: detail.approval.overridden_flags } : null,
              }
            : null,
          // A send-back's reason can quote the buyer: an answer recorded, an addendum read.
          sent_back: p.sentBack ? { by: name(p.sentBack.actor_id), at: p.sentBack.at, reason: outside("buyer_file", p.sentBack.reason) } : null,
          asks_for_change: p.revisionAsks.map((n) => ({
            kind: n.kind,
            by: name(n.by),
            says: n.kind === "over_limit" ? n.quote : outside(n.kind === "expert_reply" ? "expert_reply" : "buyer_file", n.quote),
          })),
          expert_questions: p.asks.map((q) => ({
            id: q.id,
            // Drafted from the buyer's question, so it can quote it, as the Expert questions view reads it.
            subject: outside("buyer_file", q.subject),
            to: q.person?.name ?? null,
            status: q.status,
            overdue: q.overdue,
            due: q.due_at,
            answer: q.answer ? { text: outside("expert_reply", q.answer.text), at: q.answer.at, by: name(q.answer.by), jev: q.answer.note?.text ?? null } : null,
          })),
          review_links: p.reviews.map(({ request: q, reviewer }) => ({
            reviewer,
            status: q.status,
            verdict: q.action,
            reason: outside("expert_reply", q.reason),
            conditions: outside("expert_reply", q.conditions),
            version: q.version,
            completed_at: q.completed_at,
            open_until: q.status === "completed" ? null : q.expires_at,
          })),
          notes: p.notes.map(aboutNote),
          comments: commentThreads(db, params.rfp_id, r.requirement_id, [principal.person_id, principal.actor_id]),
          next_to_read: p.next ? { requirement_id: p.next.requirement_id, label: p.next.label } : null,
        },
  };
}

/**
 * D-211: the comment threads on a question's answer, open first, as its margin draws them, with the
 * ids the comment acts take. Every comment's words come back marked: a Word file's and a review
 * link's are from outside TSI, and the team's own are typed onto the record as a team note is, so
 * they can quote a buyer's file (D-194). The quoted words are the answer's own.
 */
export function commentThreads(db: Db, rfp_id: string, requirement_id: string, viewer: readonly string[]) {
  const threads = threadsByQuestion(db, rfp_id, viewer, { requirement_ids: [requirement_id] }).get(requirement_id) ?? [];
  const says = (c: ThreadView["comments"][number]) => (c.via === "word" ? outside("word_upload", c.body) : c.via === "review_link" ? outside("expert_reply", c.body) : typed(c.body));
  return [...threads]
    .sort((a, b) => Number(!!a.resolved) - Number(!!b.resolved))
    .map((t) => ({
      thread_id: t.thread_id,
      on: t.was ? null : t.quote || "the whole answer",
      was_on: t.was,
      for: t.for_name,
      for_you: t.for_me,
      resolved: t.resolved ? { by: t.resolved.by, when: t.resolved.when, note: t.resolved.note } : null,
      comments: t.comments.map((c) => ({ comment_id: c.comment_id, by: c.author, when: c.when, from: c.via, yours: c.mine, may_withdraw: c.withdrawable, says: says(c) })),
    }));
}

/**
 * A note about a question (lib/write/answer-notes.ts), as Answers and the Document show it. An
 * addendum's mention and the buyer's answer quote the buyer, the addendum's name included; their
 * keys start `addendum-` and `buyer-`.
 */
export function aboutNote(n: { key: string; kind: string; urgent: boolean; text: string }) {
  return /^(addendum|buyer)-/.test(n.key) ? { urgent: n.urgent, says: outside("buyer_file", `${n.kind}: ${n.text}`) } : { kind: n.kind, urgent: n.urgent, says: n.text };
}

export const answersView = defineView({ route: "/rfps/[rfp_id]/drafting", title: "Answers", read: (ctx) => readAnswers(ctx, "all") });

/** Review › To approve: Answers, opened on the answers waiting for approval. */
export const toApproveView = defineView({ route: "/rfps/[rfp_id]/review/approve", title: "To approve", read: (ctx) => readAnswers(ctx, "review") });
