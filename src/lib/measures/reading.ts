/**
 * D-450 PR 1b (asked by D-453). Where time in Signet goes: each 5-minute window a person acted in is counted
 * toward the family of most of that window's acts, so a window is counted once. "Checking" is the list, the
 * extraction and the package files; "writing" is the answers and everything that carries them out. Read only.
 */

export type Family = "list" | "extraction" | "package" | "writing" | "other";

export const FAMILIES: readonly Family[] = ["list", "extraction", "package", "writing", "other"];

/** The families that check what the RFP asks, as against writing the answer. */
export const CHECKING: ReadonlySet<Family> = new Set(["list", "extraction", "package"]);

const BY_PREFIX = new Map<string, Family>(
  Object.entries({
    requirement: "list",
    requirements: "list",
    requirement_gate: "list",
    matrix_note: "list",
    extraction: "extraction",
    document_import: "extraction",
    package_item: "package",
    package: "package",
    required_artifact: "package",
    response_item: "writing",
    proposed_change: "writing",
    proposal: "writing",
    comment: "writing",
    sme_question: "writing",
    review_request: "writing",
    expert: "writing",
    expert_document: "writing",
    export: "writing",
    exhibit: "writing",
    drafting: "writing",
    final_qa: "writing",
  } satisfies Record<string, Family>),
);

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
