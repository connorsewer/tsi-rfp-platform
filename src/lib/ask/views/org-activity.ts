import { filtersFrom, orgActivity, type OrgActivityRow } from "@/lib/activity/org-activity";
import { CRM_SYNC_ACTOR } from "@/lib/crm/adapter";
import { outside, type UntrustedSource } from "../untrusted";
import { defineView } from "../view";

/**
 * G-10b. Settings › System › Activity, opened on `?actor=`, `?family=`, `?rfp=` (an id, or
 * `none`), `?from=`, `?to=` and `?before=` as the page is: how many events match and the newest
 * two hundred, each with its RFP. A super admin's page, so anyone else reads only that. Reasons
 * are marked by where their act came from, as on each RFP's own Activity view.
 */
export const orgActivityView = defineView({
  route: "/settings/system/activity",
  title: "Activity across every RFP",
  roleShaped: true,
  read: ({ db, principal, search }) => {
    if (principal.role !== "super_admin") return { only_a_super_admin_can_see_this: true };
    const v = orgActivity(db, filtersFrom(search));
    const whose = (r: OrgActivityRow): UntrustedSource => {
      if (r.via === "review_link") return "expert_reply";
      if (r.via === "mcp") return "agent_request";
      if (r.via === "zoho_import" || r.actor_id === CRM_SYNC_ACTOR || /^(crm|zoho)\./.test(r.event_type)) return "crm_note";
      return "buyer_file";
    };
    return {
      filters: { who: v.filters.actor, event: v.filters.family, rfp: v.filters.rfp, from: v.filters.from, to: v.filters.to, older_than: v.filters.before },
      matching: v.matching,
      shown: v.rows.length,
      more: v.more,
      rows: v.rows.map((r) => ({
        event: `event:${r.sequence}`,
        at: r.event_at,
        what: r.label,
        type: r.event_type,
        by: r.who,
        rfp: r.rfp_id ? { rfp_id: r.rfp_id, name: r.rfp_name } : null,
        from: r.previous_state,
        to: r.new_state,
        reason: outside(whose(r), r.reason),
        opens: r.rfp_id ? `/rfps/${r.rfp_id}/timeline` : null,
      })),
    };
  },
});
