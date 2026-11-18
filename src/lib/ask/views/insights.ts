import { desc, eq } from "drizzle-orm";
import { insight_tables } from "@/lib/domain/schema";
import { dataToFix } from "@/lib/insights/data-fix";
import { filterNotes, filterWords, parseFilter } from "@/lib/insights/filter";
import { whoCan } from "@/lib/shell/who-can-words";
import { leadershipInsights } from "@/lib/insights/leadership";
import { insightsPanel } from "@/lib/insights/panel";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";
import { clipAtWord } from "@/lib/text/clip";
import { askBlocksOn } from "../flag";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { entryWords } from "./library";
import { linesOf } from "./lines";
import { passReasonLabel } from "@/lib/crm/pass-reasons";

/** The page's views, in its tabs' order; the first is where it opens. */
const INSIGHTS = ["leadership", "library", "team", "fix"] as const;

const NO_REASON = "No reason recorded";

/**
 * Insights, opened on `?view=` as the page is: Leadership (the pipeline, the funnel, what is due,
 * how bids turned out), Library (trust, recheck dates, the most used answers, the questions the
 * library couldn't answer), Team (bids per analyst, open work, expert replies) or Data to fix (D-326:
 * the records that make those numbers wrong, each with the page that fixes it). The questions
 * the library couldn't answer are the buyer's, a pass reason can be the CRM's own words, and an
 * unreviewed import's title is its document's: all come back marked. While Ask's tables are on, Mine
 * lists the tables the person kept there (D-191), each by its id and the page it fills from, so Ask
 * can take one off (`insights_remove_table`, D-217); the rows are the page's, read again. Leadership and Team take the
 * filter row's `period` (12m, quarter), `company` (an entity code, or none) and, on Team, `writer` (a writer's person id,
 * or none) as the page does (D-327). With `open` (the key a pressed bar puts in the URL: `stage:draft`, `quarter:2026-Q3`,
 * `funnel:won`, `pass:<reason>`, `bids:<name>`, `work:<function>`, `reply:<function>`), `panel` lists what that bar
 * counts, as the page's panel does (D-327 part c).
 */
export const insightsView = defineView({
  route: "/insights",
  title: "Insights",
  read: ({ db, principal, search }) => {
    if (search.get("view") === "mine" && askBlocksOn()) {
      const kept = db.select().from(insight_tables).where(eq(insight_tables.actor_id, principal.actor_id)).orderBy(desc(insight_tables.created_at)).all();
      return { view: "mine", tables: kept.map((t) => ({ table_id: t.table_id, title: t.title, from: t.from_path, list: t.list, kept_at: t.created_at })) };
    }
    const view = INSIGHTS.find((v) => v === search.get("view")) ?? "leadership";
    if (view === "library") {
      const d = libraryInsights(db);
      const lines = linesOf(db, d.gaps.flatMap((g) => g.questions.map((q) => q.requirement_id)));
      return {
        view,
        health: d.health,
        overdue: d.overdue,
        topics: d.topics,
        recheck_due: d.due,
        most_used: d.most_used.map((u) => ({ id: u.content_item_id, title: entryWords(u.trust_status, u.title), topic: u.topic, trust: u.trust_status, used: u.usage_count, outcomes: u.signal })),
        gaps: d.gaps.map((g) => ({
          topic: g.domain,
          questions: g.count,
          covered_by: g.covered_by,
          examples: g.questions.map((q) => ({ rfp_id: q.rfp_id, rfp: q.rfp_name, requirement_id: q.requirement_id, label: q.label, text: lines.line(q.requirement_id, clipAtWord(q.text, 200)), why: q.why })),
        })),
      };
    }
    // D-327: the page's filter row, read from the same URL keys; `filter` says which was used ("All time · all companies").
    const filter = parseFilter(search, view);
    const used = { filter: filterWords(db, filter) };
    // Only when asked, so a plain read stays as it was.
    const p = insightsPanel(db, new Date(), view, filter, search.get("open"));
    const panel = p
      ? {
          panel: {
            card: p.card,
            // A pass reason can be the CRM's own words.
            bar: p.key.startsWith("pass:") && p.title !== NO_REASON ? outside("crm_note", p.title) : p.title,
            counted: p.counted,
            count: p.count_line,
            total: p.total,
            shown: p.rows.length,
            rows: p.rows.map((r) => ({ rfp_id: r.rfp_id, rfp: r.rfp, note: p.key.startsWith("pass:") && r.note !== NO_REASON ? outside("crm_note", r.note) : r.note })),
          },
        }
      : {};
    if (view === "team") {
      const d = teamInsights(db, new Date(), filter);
      return { view, ...used, left_out: filterNotes(filter, d), ...d, ...panel };
    }
    if (view === "fix") {
      const d = dataToFix(db);
      return {
        view,
        total: d.total,
        groups: d.groups.map((g) => ({ kind: g.key, title: g.title, why: g.why, act: g.act, who_can_fix: whoCan(g.gate), rows: g.rows.map((r) => ({ rfp_id: r.rfp_id, rfp: r.rfp, due: r.due, days_past: r.days_past, deal_owner: r.owner, fix_at: r.href })) })),
      };
    }
    const d = leadershipInsights(db, new Date(), filter);
    return {
      view,
      ...used,
      left_out: filterNotes(filter, d),
      active: d.active,
      live: d.live,
      funnel: {
        ...d.funnel,
        // The form's pick, or the CRM's Reason for Pass for a bid passed there, which can say anything.
        pass_reasons: d.funnel.pass_reasons.map((p) => ({ reason: p.reason === NO_REASON ? p.reason : outside("crm_note", passReasonLabel(p.reason)), count: p.count })),
      },
      stages: d.stages,
      due: d.due.map((r) => ({ rfp_id: r.rfp_id, rfp: r.short_name, state: r.lifecycle_state, due: r.submission_deadline, submission_time_zone: r.submission_timezone, days: r.days, schedule: r.schedule, questions: r.questions, questions_done: r.done, written_answers: r.written, written_answers_approved: r.approved })),
      due_in_30_days: d.due_30,
      late: d.late_30,
      at_risk_in_30_days: d.at_risk_30,
      outcomes: d.win,
      // D-326: bids sent long ago with no result; the win rate leaves them out. Listed on Data to fix.
      sent_with_no_result: d.no_result,
      quarters: d.quarters,
      cycle: d.cycle,
      // The period just before the chosen one, for "12 months before"; null on All time.
      before: d.before,
      ...panel,
    };
  },
});
