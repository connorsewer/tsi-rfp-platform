import type { WORKFLOW_EVENT_TYPES } from "@/lib/domain/enums";

/**
 * D-450 PR 1b (asked by D-453). Where time in Signet goes: each 5-minute window a person acted in is counted
 * toward the family of most of that window's acts, so a window is counted once. "Checking" is the list, the
 * extraction and the package files; gates are counted apart; "writing" is the answers and everything that
 * carries them out. Read only.
 */

export type Family = "list" | "gates" | "extraction" | "package" | "writing" | "other";

export const FAMILIES: readonly Family[] = ["list", "gates", "extraction", "package", "writing", "other"];

/**
 * The families that check what the RFP asks, as against writing the answer. Gates are apart: a gate is a
 * decision a person or an expert makes, not reading.
 */
export const CHECKING: ReadonlySet<Family> = new Set(["list", "extraction", "package"]);

type Prefix = (typeof WORKFLOW_EVENT_TYPES)[number] extends `${infer P}.${string}` ? P : never;

/**
 * Every event-type prefix, named. A new prefix fails the type check here and the test beside it until it is
 * given a family, so nothing falls to "other" unseen.
 */
export const FAMILY_OF: Readonly<Record<Prefix, Family>> = {
  // The question list.
  requirement: "list",
  requirements: "list",
  matrix_note: "list",
  // Gates: decisions on the RFP's pass or fail terms.
  requirement_gate: "gates",
  // Reading the files.
  extraction: "extraction",
  document_import: "extraction",
  // The package: files in, deliverables out.
  package_item: "package",
  package: "package",
  required_artifact: "package",
  // Writing the answer and carrying it out, including expert work and the library it draws on.
  response_item: "writing",
  proposed_change: "writing",
  proposal: "writing",
  section: "writing",
  comment: "writing",
  drafting: "writing",
  final_qa: "writing",
  exhibit: "writing",
  export: "writing",
  submission: "writing",
  portal_checklist: "writing",
  buyer_question: "writing",
  sme_question: "writing",
  review_request: "writing",
  expert: "writing",
  expert_document: "writing",
  expert_page: "writing",
  expert_desk: "writing",
  department: "writing",
  content: "writing",
  library: "writing",
  fact: "writing",
  // Other on purpose: deciding, planning, admin, agents and records about the bid, not reading or writing it.
  rfp: "other",
  intake_event: "other",
  bid_decision: "other",
  decision: "other",
  decision_package: "other",
  go_no_go: "other",
  predecision_work: "other",
  kickoff: "other",
  project_plan: "other",
  milestone: "other",
  task: "other",
  outcome: "other",
  crm: "other",
  zoho: "other",
  email: "other",
  portal_watch: "other",
  ask: "other",
  ask_note: "other",
  ai_run: "other",
  retrieval: "other",
  prompt: "other",
  insight_table: "other",
  subject_area: "other",
  domain_owner: "other",
  person: "other",
  account: "other",
  activity: "other",
  agent_hook: "other",
  agent_key: "other",
  agent_request: "other",
  agent_routine: "other",
  backup: "other",
  policy: "other",
  retention: "other",
  settings: "other",
  support_tier: "other",
};

const BY_PREFIX = new Map<string, Family>(Object.entries(FAMILY_OF));

/** The family of an event type, by the part before its first dot. */
export function eventFamily(type: string): Family {
  const dot = type.indexOf(".");
  return BY_PREFIX.get(dot < 0 ? type : type.slice(0, dot)) ?? "other";
}

export interface Act {
  type: string;
  at: string;
  actor: string;
}

/**
 * Minutes per family. Acts by people are grouped into windows of `windowMinutes` per person; a window goes to
 * the family with the most acts in it, and on a tie to the family of its first act.
 */
export function minutesByFamily(acts: readonly Act[], windowMinutes: number): Record<Family, number> {
  const windows = new Map<string, { counts: Map<Family, number>; first: Family }>();
  for (const a of acts) {
    const key = `${a.actor}|${Math.floor(Date.parse(a.at) / (windowMinutes * 60_000))}`;
    const f = eventFamily(a.type);
    const w = windows.get(key) ?? { counts: new Map<Family, number>(), first: f };
    w.counts.set(f, (w.counts.get(f) ?? 0) + 1);
    windows.set(key, w);
  }
  const out = Object.fromEntries(FAMILIES.map((f) => [f, 0])) as Record<Family, number>;
  for (const w of windows.values()) {
    let best = w.first;
    for (const [f, n] of w.counts) if (n > (w.counts.get(best) ?? 0)) best = f;
    out[best] += windowMinutes;
  }
  return out;
}
