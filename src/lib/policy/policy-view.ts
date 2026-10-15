import { usdGrouped } from "@/lib/format/money";
import type { PolicyStatus, PolicyValue } from "@/config/policy";

/**
 * policy.md (WO-UI-29). Rows for the Policy page: the path in words, the value with its unit,
 * and where the app reads it. Client-safe: no db, no fs.
 */
export interface PolicyViewRow {
  path: string;
  group: string;
  setting: string;
  /** One line. A list or map reads as a count; `items` carries the members. */
  value: string;
  items: string[] | null;
  status: PolicyStatus;
  approver: string;
  approvers: string[];
  note: string;
  used_on: string[];
  /** D-090. The value itself, for the editor. */
  raw: unknown;
  /** "Approved by Nikki Parker, Sep 25" when a super admin approved or changed it. */
  approved: { by: string; at: string; note: string | null } | null;
  /** The code's proposal, formatted, when the approved value differs from it. */
  proposed: string | null;
}

export const GROUP_LABEL: Record<string, string> = {
  intake: "Intake",
  decision: "Decision",
  tiers: "Tiers",
  drafting: "Drafting",
  governance: "Governance",
  sme: "Experts",
  library: "Library",
  spend: "Spend",
  retention: "Retention",
  ask: "Ask",
  export: "Export",
};

const SETTING: Record<string, string> = {
  "decision.loss_theme_accept": "Loss theme line",
  "decision.gate_judge_accept": "Gate second opinion line",
  "intake.triage_accept": "Intake read accept line",
  "decision.decision_sla_hours": "Decision SLA",
  "decision.pre_decision_effort_cap_hours": "Pre-decision effort cap",
  "decision.pre_decision_permitted_task_types": "Permitted before a decision",
  "decision.pre_decision_prohibited_task_types": "Never before a decision",
  "decision.dimension_weights": "Dimension weights",
  "tiers.white_glove_min_annual_value_usd": "White glove minimum value",
  "tiers.automated_max_annual_value_usd": "Automated maximum value",
  "tiers.white_glove_complexity": "White glove complexity",
  "drafting.source_support_min": "Source support minimum",
  "drafting.freshness_min": "Freshness minimum",
  "drafting.promise_risk_min": "Promise risk minimum",
  "drafting.requirement_coverage_min": "Requirement coverage minimum",
  "drafting.citation_check_accept": "Citation check accept line",
  "drafting.stale_read_accept": "Out-of-date source line",
  "drafting.binding_accept": "Commits TSI line",
  "governance.number_check_mode": "Number check mode",
  "governance.number_pick_confidence_min": "Number pick confidence line",
  "governance.blocked_certification_claims": "Blocked certification claims",
  "sme.subject_judge_accept": "Expert routing accept line",
  "sme.review_subject_accept": "Answer review area accept line",
  "sme.default_question_due_days": "Expert question due",
  "sme.reply_answers_min": "Expert reply completeness line",
  "sme.reply_contradicts_accept": "Expert reply contradiction line",
  "sme.review_link_expiry_days": "Review link expiry",
  "library.review_cadence_months": "Recheck interval",
  "library.review_due_window_days": "Recheck notice",
  "spend.ceilings_usd": "Spend ceilings",
  "spend.jev_daily_calls": "Jev calls a day",
  "library.bulk_approve_max": "Bulk approval limit",
  "drafting.autopilot_cap_usd": "First-draft spend per RFP",
  "decision.field_copy_accept": "RFP field copy line",
  "decision.reference_file_accept": "Reference file line",
  "decision.contract_position_accept": "Contract position line",
  "drafting.placement_accept": "Compliance placement line",
  "decision.outcome_read_accept": "Outcome notes line",
  "drafting.addendum_answer_accept": "Addendum answer match line",
  "drafting.rerank_floor": "Weak source cut-off",
  "drafting.reworded_accept": "Same-question link line",
  "drafting.addendum_change_accept": "Addendum change line",
  "drafting.promise_red_below": "Unsupported promise line",
  "library.carry_rfp_approvals": "RFP approvals reach the library",
  "library.fold_accept": "Duplicate fold line",
  "library.conflict_accept": "Conflict line",
  "library.family_accept": "Answer family line",
  "library.topic_accept": "Subject tag line",
  "library.client_specific_accept": "One-client answer line",
  "library.subject_accept": "Owner suggestion line",
  "library.facts_red_min": "Wrong figure line",
  "spend.jev_live_reserve": "Jev reads kept for live RFPs",
  "spend.jev_model": "Jev version",
  "spend.per_user_usd": "AI allowance a writer a week",
  "spend.super_admin_usd": "AI allowance a super admin a day",
  "spend.viewer_ask_usd": "Viewer Ask allowance a week",
  "spend.system_reserve_share": "Pool kept for system work",
  "ask.turn_pause_usd": "Ask turn pause",
  "export.ai_unedited_line": "Unchanged AI answer line",
  "retention.sessions_days": "Keep ended sessions",
  "retention.review_links_days": "Keep unanswered review links",
  "retention.jobs_days": "Keep finished background runs",
  "retention.ai_output_days": "Keep AI output text",
  "retention.export_files_days": "Keep export files",
  "retention.closed_rfp_text_days": "Keep a closed RFP's file text",
  "retention.intake_files_days": "Keep closed Intake notices' files",
};

/** Which stages read the value, so an approver can see the effect. From the code's readers. */
const USED_ON: Record<string, string[]> = {
  "decision.loss_theme_accept": ["Triage"],
  "decision.gate_judge_accept": ["Triage", "Today"],
  "intake.triage_accept": ["Intake"],
  "decision.decision_sla_hours": ["Triage", "Today"],
  "decision.pre_decision_effort_cap_hours": ["Triage"],
  "decision.pre_decision_permitted_task_types": ["Triage"],
  "decision.pre_decision_prohibited_task_types": ["Triage"],
  "decision.dimension_weights": ["Triage"],
  "tiers.white_glove_min_annual_value_usd": ["Triage"],
  "tiers.automated_max_annual_value_usd": ["Triage"],
  "tiers.white_glove_complexity": ["Triage"],
  "drafting.source_support_min": ["Answers"],
  "drafting.freshness_min": ["Answers"],
  "drafting.promise_risk_min": ["Answers"],
  "drafting.requirement_coverage_min": ["Answers"],
  "drafting.citation_check_accept": ["Answers"],
  "drafting.stale_read_accept": ["Answers"],
  "drafting.binding_accept": ["Answers", "Today"],
  "governance.number_check_mode": ["Answers", "Facts registry"],
  "governance.number_pick_confidence_min": ["Answers"],
  "governance.blocked_certification_claims": ["Answers"],
  "sme.subject_judge_accept": ["Answers"],
  "sme.review_subject_accept": ["Answers"],
  "sme.default_question_due_days": ["Expert questions"],
  "sme.reply_answers_min": ["Expert questions"],
  "sme.reply_contradicts_accept": ["Expert questions"],
  "sme.review_link_expiry_days": ["Library used"],
  "library.review_cadence_months": ["Library", "Today"],
  "library.review_due_window_days": ["Today"],
  "spend.ceilings_usd": ["Settings"],
  "decision.field_copy_accept": ["Triage"],
  "decision.reference_file_accept": ["Triage"],
  "decision.contract_position_accept": ["Triage", "Answers"],
  "drafting.placement_accept": ["Submit"],
  "decision.outcome_read_accept": ["Debrief"],
  "drafting.addendum_answer_accept": ["The RFP"],
  "drafting.rerank_floor": ["Answers", "Library search"],
  "drafting.reworded_accept": ["Answers"],
  "drafting.addendum_change_accept": ["Answers"],
  "drafting.promise_red_below": ["Answers"],
  "library.carry_rfp_approvals": ["Library", "Answers"],
  "library.fold_accept": ["Library", "Inbox"],
  "library.conflict_accept": ["Library"],
  "library.family_accept": ["Library"],
  "library.topic_accept": ["Library"],
  "library.client_specific_accept": ["Library", "Answers"],
  "library.subject_accept": ["Library"],
  "library.facts_red_min": ["Library"],
  "spend.jev_live_reserve": ["Settings"],
  "spend.jev_model": ["Settings"],
  "spend.per_user_usd": ["Settings"],
  "spend.super_admin_usd": ["Settings"],
  "spend.viewer_ask_usd": ["Settings"],
  "spend.system_reserve_share": ["Settings"],
  "ask.turn_pause_usd": ["Ask"],
  "export.ai_unedited_line": ["Submit"],
  "retention.sessions_days": ["Nightly purge"],
  "retention.review_links_days": ["Nightly purge"],
  "retention.jobs_days": ["Nightly purge"],
  "retention.ai_output_days": ["Nightly purge"],
  "retention.export_files_days": ["Nightly purge"],
  "retention.closed_rfp_text_days": ["Nightly purge"],
  "retention.intake_files_days": ["Nightly purge"],
};

const PROVIDER: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", azure: "Azure", google: "Google" };
/** Choice values read as what they do. */
const CHOICE_WORDS: Record<string, string> = { package_out: "When the package goes out", approved: "As soon as it's approved" };

const words = (s: string) => {
  const w = s.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** "decision.decision_sla_hours" → "Decision SLA hours" when the path isn't in the map. */
export function settingName(path: string): string {
  return SETTING[path] ?? words(path.split(".").slice(1).join(" "));
}

/** The value with its unit: hours, days, USD, 0 to 1 thresholds with two decimals. */
export function formatPolicyValue(path: string, value: unknown): { value: string; items: string[] | null } {
  const key = path.split(".").pop() ?? path;
  if (Array.isArray(value)) {
    const noun = key.includes("task_types") ? "task types" : key.includes("claims") ? "claims" : key.includes("complexity") ? "levels" : "values";
    return { value: `${value.length} ${value.length === 1 ? noun.replace(/s$/, "") : noun}`, items: value.map((v) => (key.includes("claims") ? String(v) : words(String(v)))) };
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (key.endsWith("_usd")) return { value: entries.map(([k, v]) => `${PROVIDER[k] ?? words(k)} ${usdGrouped(Number(v))}`).join(" · "), items: null };
    const noun = key.includes("weights") ? "weights" : key.endsWith("_months") ? "subject areas" : "values";
    const show = (v: unknown) => (typeof v !== "number" ? String(v) : key.endsWith("_months") ? `${v} ${v === 1 ? "month" : "months"}` : v.toFixed(2));
    return { value: `${entries.length} ${noun}`, items: entries.map(([k, v]) => `${words(k)}: ${show(v)}`) };
  }
  if (typeof value === "number") {
    if (key.endsWith("_hours")) return { value: `${value} ${value === 1 ? "hour" : "hours"}`, items: null };
    if (key.endsWith("_days")) return { value: `${value} ${value === 1 ? "day" : "days"}`, items: null };
    if (key.endsWith("_usd")) return { value: usdGrouped(value), items: null };
    if (value >= 0 && value <= 1 && !Number.isInteger(value)) return { value: value.toFixed(2), items: null };
    return { value: value.toLocaleString("en-US"), items: null };
  }
  if (typeof value === "string") return { value: CHOICE_WORDS[value] ?? words(value), items: null };
  if (typeof value === "boolean") return { value: value ? "On" : "Off", items: null };
  return { value: String(value), items: null };
}

/** "Nikki Parker / CRO" names two people who must both sign. */
const approversOf = (approver: string) =>
  approver
    .split("/")
    .map((a) => a.trim())
    .filter(Boolean);

export function policyView(
  entries: ReadonlyArray<{ path: string; entry: PolicyValue<unknown> }>,
  opts: { nameOf?: (actorId: string) => string; proposedOf?: (path: string) => unknown } = {},
): PolicyViewRow[] {
  return entries.map(({ path, entry }) => {
    const { value, items } = formatPolicyValue(path, entry.value);
    const proposal = opts.proposedOf?.(path);
    const changed = proposal !== undefined && JSON.stringify(proposal) !== JSON.stringify(entry.value);
    return {
      path,
      group: path.split(".")[0],
      setting: settingName(path),
      value,
      items,
      status: entry.status,
      approver: entry.approver,
      approvers: approversOf(entry.approver),
      note: entry.note,
      used_on: USED_ON[path] ?? [],
      raw: entry.value,
      approved: entry.status === "approved" && entry.approved_by ? { by: opts.nameOf?.(entry.approved_by) ?? entry.approved_by, at: entry.approved_at ?? "", note: entry.approved_note ?? null } : null,
      proposed: changed ? formatPolicyValue(path, proposal).value : null,
    };
  });
}
