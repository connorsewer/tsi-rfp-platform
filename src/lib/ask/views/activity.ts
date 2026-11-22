import { eq } from "drizzle-orm";
import { activityView, type ActivityRow } from "@/lib/activity/activity-view";
import { CRM_SYNC_ACTOR } from "@/lib/crm/adapter";
import { rfp_opportunities } from "@/lib/domain/schema";
import { outside, type UntrustedSource } from "../untrusted";
import { defineView } from "../view";

/** The newest events that match; the filters narrow the rest. */
const SHOWN = 100;

/**
 * Activity, the RFP's append-only record, opened on `?actor_type=`, `?family=`,
 * `?correlation_id=`, `?q=`, `?order=asc` and `?ai=1` as the page is: the counts, the AI work by
 * kind, and the newest hundred events that match (oldest first on `?order=asc`), each with its run
 * under `?ai=1`. An event's reason is a person's words or the app's, and either can quote words
 * from outside TSI: an addendum's name, the buyer's answer in a send-back, an expert's reason
 * through a review link, the CRM's status. Nothing on the event says which, so every reason comes
 * back marked, by where its act came from.
 */
export const activityPageView = defineView({
  route: "/rfps/[rfp_id]/timeline",
  title: "Activity",
  read: ({ db, params, search }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    // One read of the log: each row carries how its act came in.
    const { rows, cleared, runs, spend, work } = activityView(db, rfp_id);
    const whose = (r: ActivityRow): UntrustedSource => {
      if (r.via === "review_link") return "expert_reply";
      if (r.via === "mcp") return "agent_request";
      if (r.via === "zoho_import" || r.actor_id === CRM_SYNC_ACTOR || /^(crm|zoho)\./.test(r.event_type)) return "crm_note";
      return "buyer_file";
    };
    const ai = search.get("ai") === "1";
    const asc = search.get("order") === "asc";
    const filters = { actor_type: search.get("actor_type"), family: search.get("family"), correlation_id: search.get("correlation_id") };
    const q = (search.get("q") ?? "").toLowerCase().trim();
    const shown = rows
      .filter(
        (r) =>
          (!filters.actor_type || r.actor_type === filters.actor_type) &&
          (!filters.family || r.family === filters.family) &&
          (!filters.correlation_id || r.correlation_id === filters.correlation_id) &&
          (!q || [r.label, r.event_type, r.actor_id, r.person ?? "", r.reason ?? ""].some((s) => s.toLowerCase().includes(q))),
      )
      .sort((a, b) => (asc ? a.sequence - b.sequence : b.sequence - a.sequence));
    return {
      events: rows.length,
      ai_runs: runs,
      ai_spend_usd: spend,
      ai_work: work.map((w) => ({ work: w.name, calls: w.calls, failed: w.failed, stand_in_reads: w.stand_in, avg_seconds: w.avg_seconds, cost_usd: w.cost_usd })),
      filters: { ...filters, q: q || null, order: asc ? "oldest first" : "newest first" },
      shown: shown.length,
      rows: shown.slice(0, SHOWN).map((r) => ({
        event: `event:${r.sequence}`,
        at: r.event_at,
        what: r.label,
        type: r.event_type,
        by: r.person ?? r.actor_id,
        from: r.previous_state,
        to: r.new_state,
        reason: outside(whose(r), r.reason),
        opens: r.home?.href ?? null,
        ...(ai ? { correlation_id: r.correlation_id, run: r.run && { provider: r.run.provider, model: r.run.model_id, tokens: r.run.tokens, cost_usd: r.run.cost_usd } } : {}),
      })),
      more: Math.max(0, shown.length - SHOWN),
      // D-481 step 5, as the page says it: a person's next step the RFP no longer shows; rfp_set_next_step puts it back.
      ...(cleared ? { next_step_removed: { line: cleared.text, why: "The work it was set over is done.", set_by: cleared.by, set_at: cleared.at, due: cleared.due || null } } : {}),
    };
  },
});
