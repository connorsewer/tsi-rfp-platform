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
  /** D-255. What moves when the value moves, in one sentence. */
  effect: string;
  /** One line. A list or map reads as a count; `items` carries the members. */
  value: string;
  items: string[] | null;
  status: PolicyStatus;
  approver: string;
  approvers: string[];
  note: string;
  used_on: string[];
  /** D-255. The pages named in `used_on` that have one to open, by name. */
  used_on_links: Record<string, string>;
  /** D-255. A 0 to 1 threshold's raw number, for Details: "0.80". Null for any other value. */
  raw_line: string | null;
  /** D-090. The value itself, for the editor. */
  raw: unknown;
  /** "Approved by Nikki Parker, Sep 25" when a super admin approved or changed it. */
  approved: { by: string; at: string; note: string | null } | null;
  /** The code's proposal, formatted, when the approved value differs from it. */
  proposed: string | null;
}

export const GROUP_LABEL: Record<string, string> = {
  reading: "Reading",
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
  final_qa: "Final QA",
  submission: "Send",
  export: "Export",
};

/**
 * D-255 step 2. Each value in people's words: its name says what it decides (never "line" or
 * "accept"), and its effect says what moves when the value moves. A 0 to 1 threshold also says
 * which way is stricter, where stricter means a person sees more and Signet acts less on its own.
 */
interface Words {
  name: string;
  effect: string;
  stricter?: "higher" | "lower";
}
const WORDS: Record<string, Words> = {
  "reading.terms_scope": { name: "A terms file keeps only what TSI must act on", effect: "On: after reading, contract text in a terms file is set aside under Left off the list, one press to put back. Off: every row of a terms file is listed." },
  "intake.triage_accept": { name: "How confident Signet must be to label an Intake notice", effect: "Below this, the notice keeps no label and a person reads it.", stricter: "higher" },
  "decision.loss_theme_accept": { name: "How confident Signet must be to file a loss under a theme", effect: "Below this, the loss is not counted under any theme on Insights.", stricter: "higher" },
  "decision.gate_judge_accept": { name: "How confident Signet must be to judge a gate", effect: "Below this, the requirement is left for the person assessing the bid.", stricter: "higher" },
  "decision.field_copy_accept": { name: "How confident Signet must be to fill an RFP field from its files", effect: "Below this, the field waits for a person to confirm it.", stricter: "higher" },
  "decision.reference_file_accept": { name: "How confident Signet must be that a file is reference only", effect: "At or above this, the file is not read for questions and requirements.", stricter: "higher" },
  "decision.contract_position_accept": { name: "How confident Signet must be to label TSI's stance on a contract term", effect: "Below this, the keyword guess stands. Legal still decides.", stricter: "higher" },
  "decision.triage_checks_block_pursue": { name: "Triage checks before a pursue decision", effect: "On: a pursue waits until the Triage checks are confirmed. Off: the checks are a question on Files and checks and Today, and nothing waits on them." },
  "decision.decision_sla_hours": { name: "Time to make a bid decision", effect: "A bid decision is due this many hours after its decision package is made." },
  "decision.pre_decision_effort_cap_hours": { name: "Hours of work allowed before a bid decision", effect: "The most time the team spends on an RFP before anyone decides to bid." },
  "decision.pre_decision_permitted_task_types": { name: "Work that may start before a bid decision", effect: "Only these kinds of work run before the decision." },
  "decision.pre_decision_prohibited_task_types": { name: "Work that waits for a bid decision", effect: "These kinds of work cannot start until someone decides to bid." },
  "decision.dimension_weights": { name: "How much each factor counts in the bid score", effect: "Changes the score Triage shows for each RFP. People still decide." },
  "decision.outcome_read_accept": { name: "How confident Signet must be to fill in a result from notes", effect: "Below this, the outcome form stays empty for a person to fill.", stricter: "higher" },
  "tiers.white_glove_min_annual_value_usd": { name: "Yearly value that makes a bid white glove", effect: "RFPs worth at least this a year are recommended for the white-glove tier." },
  "tiers.automated_max_annual_value_usd": { name: "Yearly value up to which a bid can be automated", effect: "RFPs worth at most this a year can be recommended for the automated tier." },
  "tiers.white_glove_complexity": { name: "Complexity that moves a bid up a tier", effect: "An RFP with any of these is recommended one tier higher." },
  "drafting.source_support_min": { name: "How well sources must back an answer", effect: "Below this, an expert in the subject reviews the answer.", stricter: "higher" },
  "drafting.freshness_min": { name: "How current an answer's sources must be", effect: "Below this, the content owner reviews the answer.", stricter: "higher" },
  "drafting.promise_risk_min": { name: "How safe an answer's commitments must be", effect: "Below this, operations or legal reviews the answer.", stricter: "higher" },
  "drafting.requirement_coverage_min": { name: "How fully an answer must cover the question", effect: "Below this, the draft goes back to be finished.", stricter: "higher" },
  "drafting.citation_check_accept": { name: "How confident Signet must be when it checks a sentence against its source", effect: "At or above this, a sentence shows green, or red when its source disagrees. Below it, the sentence stays unchecked.", stricter: "higher" },
  "drafting.stale_read_accept": { name: "How confident Signet must be that a source is out of date", effect: "At or above this, the source counts as out of date and its owner reviews the answer.", stricter: "lower" },
  "drafting.binding_accept": { name: "How confident Signet must be that an answer commits TSI", effect: "At or above this, the answer is reviewed before it goes out. A commitment is a price, a deadline, a service level or a legal term.", stricter: "lower" },
  "drafting.rerank_floor": { name: "Weakest source an answer may draw on", effect: "Sources Signet scores at or below this, out of 5, are left out of drafting and Library search." },
  "drafting.reworded_accept": { name: "How confident Signet must be that two questions ask the same thing", effect: "At or above this, the two questions share one answer.", stricter: "higher" },
  "drafting.addendum_change_accept": { name: "How confident Signet must be that an addendum changes an answer", effect: "At or above this, the answer is flagged for a look. Nothing is blocked.", stricter: "lower" },
  "drafting.promise_red_below": { name: "When an unsupported commitment shows red", effect: "A commitment Signet reads below this shows red instead of amber.", stricter: "higher" },
  "drafting.before_pursue": { name: "Drafting before the pursue decision", effect: "On: Signet writes first drafts when it has read the files, and anyone can draft an open RFP before the decision. Off: drafting waits for the decision." },
  "drafting.clean_strict": { name: "Clean answers leave out every unverified claim", effect: "On: Approve clean leaves out an answer with any unverified claim or low score. Off: a partly supported citation, an unreviewed or stale source, low source support or low freshness no longer keep an answer out; a figure not in the registry, an unsettled promise, a restricted source, low coverage or low promise risk still do, as do a blocked or contradicted claim, a blank, a commitment and an answer over the limit." },
  "submission.checks_at_approval": { name: "Send lists the checks made at approval", effect: "On: Send lists an answer whose checks never read it or whose library source changed after approval, Submission instructions read, an unread addendum and a missing required file. Off: Send lists every portal check and both form rows. Either way nothing on the list stops the send (D-545)." },
  "final_qa.starts_itself": { name: "Final QA starts by itself", effect: "On: the approval or tied file that makes the last question done starts final QA, and its Undo moves it back. The sign-off note is optional, and the portal checks and open mandatory rows stop the send. Off: a person presses Start, and the start and the sign-off check them." },
  "drafting.list_holds_draft": { name: "Drafting waits on a checked list", effect: "On: a question is drafted only after a person confirms its file's list and checks any scanned words. Off: Signet drafts at once, and an answer whose question changes later is marked." },
  "drafting.best_guess_experts_only": { name: "No best guess for price, legal and certification questions", effect: "On: these questions take no best guess; an expert answers them. Off: their best guess is labels and blanks for an expert, with no figure, price or certification from the Library." },
  "drafting.autopilot_cap_usd": { name: "First-draft spend per RFP", effect: "Once drafting is allowed, Signet drafts every empty question, with no work from you, and writes a best guess where the Library has nothing. Every run on the RFP counts toward this amount." },
  "drafting.placement_accept": { name: "How confident Signet must be where an instruction is met", effect: "Below this, the suggested place is dropped from the compliance list.", stricter: "higher" },
  "drafting.addendum_answer_accept": { name: "How confident Signet must be that an addendum answers TSI's question", effect: "Below this, the buyer's answer is not linked to the question TSI asked.", stricter: "higher" },
  "governance.number_pick_confidence_min": { name: "How confident Signet must be which fact a number states", effect: "Below this, a number that looks wrong shows amber, not red.", stricter: "lower" },
  "governance.number_check_mode": { name: "What happens to a number that looks wrong", effect: "Flag marks the number for a person to check." },
  "governance.blocked_certification_claims": { name: "Certifications an answer may never claim", effect: "An answer that claims one of these is flagged red for Compliance." },
  "sme.reply_answers_min": { name: "How fully an expert's reply must answer", effect: "Below this, the expert panel suggests a follow-up. Nothing is blocked.", stricter: "higher" },
  "sme.reply_contradicts_accept": { name: "How confident Signet must be that an expert's reply disagrees with the answer", effect: "At or above this, the expert panel asks for the answer to be revised. Nothing is blocked.", stricter: "lower" },
  "sme.subject_judge_accept": { name: "How confident Signet must be to send a question to an expert", effect: "Below this, the question stays unassigned for a person to route.", stricter: "higher" },
  "sme.review_subject_accept": { name: "How confident Signet must be whose subject a drafted answer is", effect: "Below this, no subject owner is named to check the answer.", stricter: "higher" },
  "sme.default_question_due_days": { name: "Working days an expert has to answer", effect: "An expert question is due this many working days (Monday to Friday) after it is sent. No reply is never an approval." },
  "sme.review_link_expiry_days": { name: "How long a review link works", effect: "An expert's review link stops working this many days after it is sent." },
  "library.review_cadence_months": { name: "How often an entry comes up for a recheck", effect: "After this many months, an entry shows on Today for its owner to confirm." },
  "library.review_due_window_days": { name: "Notice before a recheck is due", effect: "Entries due within this many days are gathered into one item on Today." },
  "library.bulk_approve_max": { name: "Most entries approved at once", effect: "One bulk approval covers up to this many entries. Each still gets its own record." },
  "library.carry_rfp_approvals": { name: "When an approved answer joins the Library", effect: "Other RFPs can reuse an answer from this moment on." },
  "library.fold_accept": { name: "How alike two answers must be to fold together", effect: "Higher means fewer folds and more near-duplicates left for a person.", stricter: "higher" },
  "library.conflict_accept": { name: "How confident Signet must be that two answers disagree", effect: "At or above this, both are marked so a person picks the current one.", stricter: "lower" },
  "library.family_accept": { name: "How alike two answers must be to form a family", effect: "At or above this, two entries are grouped as versions of one answer.", stricter: "higher" },
  "library.topic_accept": { name: "How confident Signet must be to add a subject tag", effect: "Below this, an entry keeps only the tags people gave it.", stricter: "higher" },
  "library.client_specific_accept": { name: "How confident Signet must be that an answer was written for one client", effect: "At or above this, the answer ranks lower when other clients' questions are drafted.", stricter: "lower" },
  "library.company_neutral_accept": { name: "How confident Signet must be that an answer fits any TSI company", effect: "Below this, the answer is kept to TSI bids, not DebtNext or VetVantage ones.", stricter: "higher" },
  "library.subject_accept": { name: "How confident Signet must be to suggest an entry's owner", effect: "Below this, no owner is suggested.", stricter: "higher" },
  "library.facts_red_min": { name: "How confident Signet must be that a Library figure is wrong", effect: "At or above this, the figure is flagged for its owner.", stricter: "lower" },
  "spend.ceilings_usd": { name: "Weekly AI spend for each provider", effect: "For a provider with no per-person allowance, AI work through it stops for the week at this total." },
  "spend.per_user_usd": { name: "AI allowance a writer a week", effect: "A writer's AI work is paused for the week once they reach this. The team's pool grows with each writer." },
  "spend.super_admin_usd": { name: "AI allowance a super admin a day", effect: "A super admin's AI work is paused for the day once they reach this." },
  "spend.viewer_ask_usd": { name: "Ask allowance a viewer a week", effect: "A viewer's Ask is paused for the week once they reach this." },
  "spend.system_reserve_share": { name: "Share of the pool kept for background work", effect: "Reading files, Intake, the portal watch and CRM sync keep running when people have used the rest." },
  "spend.jev_daily_calls": { name: "fact checks a day", effect: "Once Signet has run this many in a day, further checks wait for the next day." },
  "spend.jev_live_reserve": { name: "Share of fact checks kept for open RFPs", effect: "Library work cannot use this share, so drafting and RFP checks always have room." },
  "spend.jev_model": { name: "Fact checker version", effect: "Every confidence level here was set on this version. It changes in code, after they are checked again." },
  "ask.turn_pause_usd": { name: "Cost at which an Ask reply pauses", effect: "A running Ask reply stops at this cost and asks whether to go on." },
  "export.ai_unedited_line": { name: "Sentence under an unchanged AI answer", effect: "Added under each approved, AI-drafted answer whose words nobody changed, in the Word export." },
  "retention.sessions_days": { name: "Keep ended sessions", effect: "Signed-out and expired browser sessions are deleted this many days after they end. They hold no work." },
  "retention.review_links_days": { name: "Keep unanswered review links", effect: "Review links nobody answered are deleted this many days after they expire. An answered link stays." },
  "retention.jobs_days": { name: "Keep finished background runs", effect: "Finished background runs are deleted this many days after they end. What they saved stays." },
  "retention.ai_output_days": { name: "Keep AI output text", effect: "The text a model returned is deleted this many days after the call. Who ran it, when and the cost stay." },
  "retention.export_files_days": { name: "Keep export files", effect: "Exported Word and spreadsheet files are deleted this many days after they are made. Exporting again makes a fresh one." },
  "retention.closed_rfp_text_days": { name: "Keep a closed RFP's file text", effect: "The text read out of a closed RFP's files is deleted this many days after it closes. The files stay." },
};

/** Which stages read the value, so an approver can see the effect. From the code's readers. */
const USED_ON: Record<string, string[]> = {
  "decision.loss_theme_accept": ["Triage"],
  "decision.gate_judge_accept": ["Triage", "Today"],
  "reading.terms_scope": ["Plan"],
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
  "library.fold_accept": ["Library", "From RFPs"],
  "library.conflict_accept": ["Library"],
  "library.family_accept": ["Library"],
  "library.topic_accept": ["Library"],
  "library.client_specific_accept": ["Library", "Answers"],
  "library.subject_accept": ["Library"],
  "library.company_neutral_accept": ["Library", "Answers"],
  "library.bulk_approve_max": ["Library"],
  "drafting.before_pursue": ["Answers", "Decision"],
  "decision.triage_checks_block_pursue": ["Decision", "Triage", "Today"],
  "drafting.clean_strict": ["Answers"],
  "drafting.list_holds_draft": ["Triage", "Answers"],
  "drafting.best_guess_experts_only": ["Answers"],
  "final_qa.starts_itself": ["Final QA", "Submit"],
  "submission.checks_at_approval": ["Submit"],
  "drafting.autopilot_cap_usd": ["Answers"],
  "spend.jev_daily_calls": ["Settings"],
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
};

/** The "Used on" names that are pages of their own. The rest are stages inside each RFP. */
const USED_ON_HREF: Record<string, string> = {
  Today: "/today",
  Intake: "/intake",
  Library: "/content",
  "Library used": "/content",
  "Library search": "/content/search",
  "From RFPs": "/content/inbox",
  "Facts registry": "/content/facts",
  Insights: "/insights",
  Settings: "/settings/system",
};

const PROVIDER: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic", azure: "Azure", google: "Google" };
/** Choice values read as what they do. */
const CHOICE_WORDS: Record<string, string> = { package_out: "When the package goes out", approved: "As soon as it is approved" };

const words = (s: string) => {
  const w = s.replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** "decision.decision_sla_hours" → "Decision SLA hours" when the path isn't in the map. */
export function settingName(path: string): string {
  return WORDS[path]?.name ?? words(path.split(".").slice(1).join(" "));
}

/** D-255. What moves when the value moves; empty for a value nobody has worded yet. */
export function settingEffect(path: string): string {
  return WORDS[path]?.effect ?? "";
}

/** How far from the code's proposal a threshold may sit and still read Standard. */
const STANDARD_WITHIN = 0.05;

/**
 * D-255. A 0 to 1 threshold as a band and a percent: "Standard (80%)". The code's proposal is
 * Standard; moving it the stricter way (a person sees more) reads Strict, the other way Loose.
 * Null for a value that isn't a worded threshold.
 */
export function thresholdBand(path: string, value: unknown, proposal: unknown): string | null {
  const way = WORDS[path]?.stricter;
  if (!way || typeof value !== "number" || typeof proposal !== "number") return null;
  const pct = `${Math.round(value * 100)}%`;
  const off = value - proposal;
  if (Math.abs(off) <= STANDARD_WITHIN + 1e-9) return `Standard (${pct})`;
  return `${(off > 0) === (way === "higher") ? "Strict" : "Loose"} (${pct})`;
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
    const months = key.endsWith("_months") ? entries.map(([, v]) => Number(v)).filter(Number.isFinite) : [];
    // "6 to 12 months, by subject", not a count of the subjects (D-255).
    if (months.length) {
      const lo = Math.min(...months), hi = Math.max(...months);
      const items = entries.map(([k, v]) => `${words(k)}: ${v} ${v === 1 ? "month" : "months"}`);
      return { value: `${lo === hi ? lo : `${lo} to ${hi}`} ${hi === 1 ? "month" : "months"}, by subject`, items };
    }
    const noun = key.includes("weights") ? "weights" : "values";
    const show = (v: unknown) => (typeof v !== "number" ? String(v) : key.endsWith("_months") ? `${v} ${v === 1 ? "month" : "months"}` : v.toFixed(2));
    return { value: `${entries.length} ${noun}`, items: entries.map(([k, v]) => `${words(k)}: ${show(v)}`) };
  }
  if (typeof value === "number") {
    if (key.endsWith("_hours")) return { value: `${value} ${value === 1 ? "hour" : "hours"}`, items: null };
    // D-343: an expert's due days count Monday to Friday.
    if (path === "sme.default_question_due_days") return { value: `${value} working ${value === 1 ? "day" : "days"}`, items: null };
    if (key.endsWith("_days")) return { value: `${value} ${value === 1 ? "day" : "days"}`, items: null };
    if (key.endsWith("_usd")) return { value: usdGrouped(value), items: null };
    // A share of a pool reads as a percent (D-255).
    if (/_(share|reserve)$/.test(key)) return { value: `${Math.round(value * 100)}%`, items: null };
    if (value >= 0 && value <= 1 && !Number.isInteger(value)) return { value: value.toFixed(2), items: null };
    return { value: value.toLocaleString("en-US"), items: null };
  }
  // The number check only flags: a "reject" saved before D-255 reads as what it does.
  if (key === "number_check_mode") return { value: "Flag", items: null };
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
    const { value: plain, items } = formatPolicyValue(path, entry.value);
    const proposal = opts.proposedOf?.(path);
    const band = thresholdBand(path, entry.value, proposal ?? entry.value);
    const value = band ?? plain;
    const changed = proposal !== undefined && JSON.stringify(proposal) !== JSON.stringify(entry.value);
    return {
      path,
      group: path.split(".")[0],
      setting: settingName(path),
      effect: settingEffect(path),
      value,
      items,
      status: entry.status,
      approver: entry.approver,
      approvers: approversOf(entry.approver),
      note: entry.note,
      used_on: USED_ON[path] ?? [],
      used_on_links: Object.fromEntries((USED_ON[path] ?? []).flatMap((u) => (USED_ON_HREF[u] ? [[u, USED_ON_HREF[u]]] : []))),
      raw_line: band ? plain : null,
      raw: entry.value,
      approved: entry.status === "approved" && entry.approved_by ? { by: opts.nameOf?.(entry.approved_by) ?? entry.approved_by, at: entry.approved_at ?? "", note: entry.approved_note ?? null } : null,
      proposed: changed ? (thresholdBand(path, proposal, proposal) ?? formatPolicyValue(path, proposal).value) : null,
    };
  });
}
