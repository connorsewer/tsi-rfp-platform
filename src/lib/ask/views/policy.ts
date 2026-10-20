import { policyPage } from "@/lib/policy/policy-page";
import { GROUP_LABEL } from "@/lib/policy/policy-view";
import { defineView } from "../view";

/**
 * Policy, filtered by `?group=`, `?approver=` and `?q=` as the page is: each value the app runs
 * on, who must approve it, whether a super admin has, and where the app reads it (D-090). It is
 * all TSI's and the code's words, so nothing comes back marked.
 */
export const policyPageView = defineView({
  route: "/policy",
  title: "Policy",
  read: ({ db, search }) => {
    const rows = policyPage(db);
    const group = search.get("group");
    const approver = search.get("approver");
    const q = (search.get("q") ?? "").toLowerCase().trim();
    const shown = rows.filter(
      (r) => (!group || r.group === group) && (!approver || r.approvers.includes(approver)) && (!q || [r.setting, r.effect, r.path, r.value].some((t) => t.toLowerCase().includes(q))),
    );
    return {
      waiting_approval: rows.filter((r) => r.status === "pending_approval").length,
      of: rows.length,
      filter: group || approver || q ? { group, approver, q: q || null } : null,
      values: shown.map((r) => ({
        path: r.path,
        group: GROUP_LABEL[r.group] ?? r.group,
        setting: r.setting,
        // D-255: what moves when the value moves.
        effect: r.effect,
        value: r.value,
        // A threshold's number, when `value` reads as a band ("Standard (80%)").
        number: r.raw_line,
        items: r.items,
        status: r.status,
        approvers: r.approvers,
        note: r.note,
        used_on: r.used_on,
        approved: r.approved,
        // The code's proposal, when the approved value differs from it.
        code_proposed: r.proposed,
      })),
    };
  },
});
