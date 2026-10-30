import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { passReasonLabel } from "@/lib/crm/pass-reasons";
import { count } from "@/lib/format/count";
import { rfpShortName } from "@/lib/rfp/short-name";
import { filterWords, isFiltered, type InsightsFilter } from "./filter";
import { leadershipInsights, STAGE_GROUPS, type Funnel } from "./leadership";
import type { Member, Members } from "./members";
import { teamInsights } from "./team";

/**
 * Insights › the panel a pressed bar opens (D-327 part c). `?open=` names the bar ("quarter:2026-Q3",
 * "stage:draft", "work:Legal"); the panel lists what that bar counts, read from the same rollup and the
 * same filter as the page, so its count is always the bar's number. A key the page does not know opens
 * nothing; a known kind with nothing under it (a stale link, or a filter that leaves nothing) says so.
 */

/** Past this many rows the panel stops and says how many it shows. */
export const PANEL_ROWS = 50;

/** Past this many reasons the rest fold into "Other reasons (N)" (Why bids were passed). */
export const REASONS_SHOWN = 6;
export const NO_REASON = "No reason recorded";

/** The pass reasons as the card draws them: the top ones, one "Other reasons" row, then the unexplained. */
export function foldPassReasons(f: Pick<Funnel, "pass_reasons">) {
  const unexplained = f.pass_reasons.filter((r) => r.reason === NO_REASON);
  const given = f.pass_reasons.filter((r) => r.reason !== NO_REASON);
  return { shown: given.slice(0, REASONS_SHOWN), rest: given.slice(REASONS_SHOWN), unexplained };
}

const KINDS = { leadership: ["stage", "quarter", "funnel", "pass"], team: ["bids", "work", "reply"] } as const;

export interface PanelRow {
  rfp_id: string | null;
  /** The RFP's short name, or "Not tied to an RFP". */
  rfp: string;
  note: string;
}

export interface InsightsPanel {
  /** The `open` value, as the URL has it. */
  key: string;
  /** The card the bar sits in, above the title (Design MUST 3). */
  card: string;
  title: string;
  /** What the count is counted by, as the card says it (MUST 4). */
  counted: string;
  /** "3 won · 7 lost", then the filter words when one is set (MUST 5). Empty when nothing is listed. */
  count_line: string;
  total: number;
  rows: PanelRow[];
  /** Open work: the rows sit under their RFP's name (MUST 7). */
  grouped: boolean;
  /** The full list elsewhere, when one matches and no filter narrows it. */
  see_all: { href: string; words: string } | null;
}

const SENT_SPAN = { all: "in the last 12 months", "12m": "in the last 12 months", quarter: "this quarter" } as const;

/** The panel for `open` on `view`, or null when the key is not one the view has. */
export function insightsPanel(db: Db, now: Date, view: string, f: InsightsFilter, open: string | null): InsightsPanel | null {
  if (!open || (view !== "leadership" && view !== "team")) return null;
  const at = open.indexOf(":");
  const kind = open.slice(0, at);
  const what = open.slice(at + 1);
  if (at < 1 || !what || !(KINDS[view] as readonly string[]).includes(kind)) return null;

  const m: Members = new Map();
  const narrowed = f.company !== null || f.writer !== null;
  const words = isFiltered(f) ? ` · ${filterWords(db, f)}` : "";
  const build = (card: string, title: string, counted: string, members: Member[], line: string, see_all: InsightsPanel["see_all"] = null, grouped = false): InsightsPanel => {
    const sorted = [...members].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
    const names = rfpNames(db, sorted.map((r) => r.rfp_id));
    let rows = sorted.map((r) => ({ rfp_id: r.rfp_id, rfp: r.rfp_id ? (names.get(r.rfp_id) ?? "An RFP not in Signet") : "Not tied to an RFP", note: r.note }));
    if (grouped) {
      // Each RFP's items together, the RFP with the longest wait first.
      const order = [...new Set(rows.map((r) => r.rfp_id))];
      rows = order.flatMap((id) => rows.filter((r) => r.rfp_id === id));
    }
    return {
      key: open,
      card,
      title,
      counted,
      count_line: members.length ? `${line}${words}` : "",
      total: members.length,
      rows: rows.slice(0, PANEL_ROWS),
      grouped,
      see_all: members.length && !narrowed ? see_all : null,
    };
  };

  if (view === "leadership") {
    const d = leadershipInsights(db, now, f, m);
    if (kind === "stage") {
      const g = STAGE_GROUPS.find((s) => s.key === what);
      if (!g) return null;
      const list = m.get(open) ?? [];
      return build("Where the open RFPs are", g.label, "As of today", list, count(list.length, "RFP"), { href: g.key === "awaiting" ? "/rfps?view=awaiting-outcome" : `/rfps?stage=${g.key}`, words: `See all ${list.length} in RFPs` });
    }
    if (kind === "quarter") {
      const q = d.quarters.find((x) => x.label === what.replace(/^(\d{4})-Q(\d)$/, "Q$2 $1"));
      if (!q) return null;
      return build("Wins and losses by quarter", q.label, "Counted by the date confirmed", m.get(open) ?? [], `${q.won} won · ${q.lost} lost`, { href: "/rfps?view=closed", words: "See every closed RFP in RFPs" });
    }
    if (kind === "funnel") {
      const s = d.funnel.steps.find((x) => x.key === what);
      if (!s) return null;
      return build("From received to won", s.label, "Counted by the date each RFP was received", m.get(open) ?? [], count(s.count, "RFP"));
    }
    // Why bids were passed: one reason, or every reason folded into "Other reasons".
    const { rest } = foldPassReasons(d.funnel);
    const list = what === "other" ? rest.flatMap((r) => m.get(`pass:${r.reason}`) ?? []) : (m.get(open) ?? []);
    return build("Why bids were passed", what === "other" ? "Other reasons" : passReasonLabel(what), "Counted by the date each RFP was received", list, count(list.length, "RFP passed", "RFPs passed"), { href: "/rfps?view=closed", words: "See every closed RFP in RFPs" });
  }

  const d = teamInsights(db, now, f, m);
  if (kind === "bids") {
    const b = d.bids.find((x) => x.name === what);
    return build("Bids by analyst", what, `Live bids as of today. Submitted bids ${SENT_SPAN[f.period]}, counted by the deadline`, m.get(open) ?? [], b ? `${b.live} live · ${b.submitted_12m} submitted` : "");
  }
  if (kind === "work") {
    const w = d.work.find((x) => x.fn === what);
    return build("Open work by function", what, "As of today", m.get(open) ?? [], w ? count(w.total, "item waiting", "items waiting") : "", null, true);
  }
  const r = d.replies.find((x) => x.fn === what);
  return build("Expert reply time by function", what, "Counted by the date answered", m.get(open) ?? [], r ? `${count(r.answered, "answer")} · median ${count(r.median_days, "day")}` : "");
}

function rfpNames(db: Db, ids: Array<string | null>): Map<string, string> {
  const want = [...new Set(ids.filter((id): id is string => !!id))];
  if (!want.length) return new Map();
  return new Map(
    db
      .select({ id: rfp_opportunities.rfp_id, rfp_name: rfp_opportunities.rfp_name, issuer_name: rfp_opportunities.issuer_name, solicitation_number: rfp_opportunities.solicitation_number })
      .from(rfp_opportunities)
      .where(inArray(rfp_opportunities.rfp_id, want))
      .all()
      .map((r) => [r.id, rfpShortName(r)] as const),
  );
}
