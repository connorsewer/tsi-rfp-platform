/**
 * WO-UI-03. One table from every governance enum value to how it renders
 * (DESIGN.md "Governance chip"). Pure; the chip component draws the icon.
 * Hue, icon shape and words each carry the verdict, so a chip reads in grayscale.
 */

export type GovFamily = "supports" | "unverified" | "contradicts" | "blocked" | "neutral";

export type GovIcon =
  | "circle-check"
  | "circle-dashed"
  | "rotate-ccw-clock"
  | "circle-x"
  | "octagon-x"
  | "book-open"
  | "lock"
  | "arrow-right"
  | "archive"
  | "circle-slash"
  | "circle-minus"
  | "user-check";

export interface GovEncoding {
  family: GovFamily;
  label: string;
  icon: GovIcon;
}

const E = (family: GovFamily, label: string, icon: GovIcon): GovEncoding => ({ family, label, icon });

export const DEFAULT_ICON: Record<GovFamily, GovIcon> = {
  supports: "circle-check",
  unverified: "circle-dashed",
  contradicts: "circle-x",
  blocked: "octagon-x",
  neutral: "circle-minus",
};

export const TRUST_ENCODING: Record<string, GovEncoding> = {
  imported_unreviewed: E("unverified", "Unreviewed", "circle-dashed"),
  review_needed: E("unverified", "In review", "circle-dashed"),
  stale: E("unverified", "Stale", "rotate-ccw-clock"),
  approved_trusted: E("supports", "Approved", "circle-check"),
  approved_with_conditions: E("supports", "Approved with conditions", "circle-check"),
  reference_only: E("neutral", "Reference only", "book-open"),
  opportunity_specific: E("neutral", "Opportunity specific", "lock"),
  superseded: E("neutral", "Superseded", "arrow-right"),
  archived: E("neutral", "Archived", "archive"),
  rejected: E("neutral", "Rejected", "circle-slash"),
};

/** Number check and citation check share green/amber/red; the words differ. */
const NUMBER_CHECK_ENCODING: Record<string, GovEncoding> = {
  green: E("supports", "Matches registry", "circle-check"),
  amber: E("unverified", "Not in registry", "circle-dashed"),
  red: E("contradicts", "Contradicts registry", "circle-x"),
};

const CITATION_ENCODING: Record<string, GovEncoding> = {
  green: E("supports", "Supported", "circle-check"),
  amber: E("unverified", "Partly supported", "circle-dashed"),
  red: E("contradicts", "Not supported", "circle-x"),
};

const GATE_DISPOSITION_ENCODING: Record<string, GovEncoding> = {
  pass: E("supports", "Pass", "circle-check"),
  exception_approved: E("supports", "Exception approved", "circle-check"),
  equivalent_control_accepted: E("supports", "Equivalent control", "circle-check"),
  unresolved: E("unverified", "Unresolved", "circle-dashed"),
  fail: E("contradicts", "Fail", "circle-x"),
  not_a_gate: E("neutral", "Not a gate", "circle-minus"),
};

/** A system classification is always a suggestion: the chip renders it dashed. */
const GATE_CLASSIFICATION_ENCODING: Record<string, GovEncoding> = {
  pass_candidate: E("supports", "Likely pass", "circle-check"),
  conditional_candidate: E("unverified", "Conditional", "circle-dashed"),
  unresolved: E("unverified", "Unresolved", "circle-dashed"),
  likely_fail_candidate: E("contradicts", "Likely fail", "circle-x"),
};

const EXTRACTED_FIELD_ENCODING: Record<string, GovEncoding> = {
  found: E("supports", "Found", "circle-check"),
  human_confirmed: E("supports", "Confirmed", "user-check"),
  missing: E("unverified", "Missing", "circle-dashed"),
  ambiguous: E("unverified", "Ambiguous", "circle-dashed"),
  conflicting: E("contradicts", "Conflicting", "circle-x"),
  not_applicable: E("neutral", "Not applicable", "circle-minus"),
};

const D3_ENCODING: Record<string, GovEncoding> = {
  blocked: E("blocked", "Blocked claim", "octagon-x"),
};

/** Governance flag verdicts on an answer (number check, D3, trust, promise, citation). */
const VERDICT_ENCODING: Record<string, GovEncoding> = {
  green: E("supports", "Supports", "circle-check"),
  amber: E("unverified", "Unverified", "circle-dashed"),
  red: E("contradicts", "Contradicts", "circle-x"),
  blocked: E("blocked", "Blocked", "octagon-x"),
};

export type GovDomain = "trust" | "number_check" | "citation" | "gate_disposition" | "gate_classification" | "extracted_field" | "d3" | "verdict";

const TABLES: Record<GovDomain, Record<string, GovEncoding>> = {
  trust: TRUST_ENCODING,
  number_check: NUMBER_CHECK_ENCODING,
  citation: CITATION_ENCODING,
  gate_disposition: GATE_DISPOSITION_ENCODING,
  gate_classification: GATE_CLASSIFICATION_ENCODING,
  extracted_field: EXTRACTED_FIELD_ENCODING,
  d3: D3_ENCODING,
  verdict: VERDICT_ENCODING,
};

/** Unknown values render neutral with the raw value in sentence case, never as a guess at a verdict. */
export function encode(domain: GovDomain, value: string): GovEncoding {
  const hit = TABLES[domain][value];
  if (hit) return hit;
  const words = value.replace(/_/g, " ");
  return E("neutral", words.charAt(0).toUpperCase() + words.slice(1), "circle-minus");
}

/** Flag kind to the table its verdict reads from. */
export function encodeFlag(flag: { kind: string; verdict: string }): GovEncoding {
  if (flag.verdict === "blocked") return D3_ENCODING.blocked;
  if (flag.kind === "number_check") return encode("number_check", flag.verdict);
  if (flag.kind === "citation_check") return encode("citation", flag.verdict);
  if (flag.kind === "trust_status") return flag.verdict === "green" ? TRUST_ENCODING.approved_trusted : TRUST_ENCODING.imported_unreviewed;
  if (flag.kind === "restricted_source") return E("unverified", "Restricted", "lock");
  if (flag.kind === "promise_expansion") {
    return flag.verdict === "green" ? E("supports", "Within promise", "circle-check") : flag.verdict === "red" ? E("contradicts", "Expands promise", "circle-x") : E("unverified", "Check promise", "circle-dashed");
  }
  return encode("verdict", flag.verdict);
}

export interface VerdictCounts {
  blocked?: number;
  contradicts?: number;
  unverified?: number;
  supports?: number;
}

const ROLLUP_ORDER = ["blocked", "contradicts", "unverified", "supports"] as const;
const ROLLUP_WORDS: Record<(typeof ROLLUP_ORDER)[number], [string, string]> = {
  blocked: ["blocked claim", "blocked claims"],
  contradicts: ["contradicted claim", "contradicted claims"],
  unverified: ["unverified", "unverified"],
  supports: ["supported", "supported"],
};

/** "1 blocked claim, 1 contradicted claim, 6 unverified". Zeros are left out; order is fixed. */
export function rollupName(counts: VerdictCounts): string {
  const parts = ROLLUP_ORDER.filter((k) => (counts[k] ?? 0) > 0).map((k) => {
    const n = counts[k] ?? 0;
    return `${n} ${ROLLUP_WORDS[k][n === 1 ? 0 : 1]}`;
  });
  return parts.length ? parts.join(", ") : "No flags";
}

export function rollupEntries(counts: VerdictCounts): Array<{ family: GovFamily; count: number }> {
  return ROLLUP_ORDER.filter((k) => (counts[k] ?? 0) > 0).map((k) => ({ family: k, count: counts[k] ?? 0 }));
}

export function countVerdicts(flags: Array<{ kind: string; verdict: string }>): VerdictCounts {
  const out: Required<VerdictCounts> = { blocked: 0, contradicts: 0, unverified: 0, supports: 0 };
  for (const f of flags) {
    const family = encodeFlag(f).family;
    if (family !== "neutral") out[family] += 1;
  }
  return out;
}

/** A library entry's trust status as a person says it; "Not reviewed yet" rather than the stored `imported_unreviewed`. */
export const TRUST_WORDS: Record<string, string> = {
  ...Object.fromEntries(Object.entries(TRUST_ENCODING).map(([status, e]) => [status, e.label])),
  imported_unreviewed: "Not reviewed yet",
};

/**
 * A trust check's detail with the status in words. The check stores "Not approved: imported_unreviewed. <title>",
 * "Approved (approved_trusted): <title>" or "stale: <title> is not usable…"; the stored value stays as it is.
 */
export function trustDetail(detail: string): string {
  return detail
    .replace(/^Approved \((\w+)\): /, (_, s: string) => `${TRUST_WORDS[s] ?? "Approved"}: `)
    .replace(/^Not approved: (\w+)\. /, (_, s: string) => `${TRUST_WORDS[s] ?? "Not approved"}: `)
    .replace(/^(\w+): /, (whole, s: string) => (s in TRUST_ENCODING ? `${TRUST_WORDS[s]}: ` : whole));
}

/**
 * One check as a chip and a plain sentence, for lists that show both (a reviewer packet's evidence).
 * A trust check takes its chip from the entry's own status, so "Stale" never reads as "Unreviewed",
 * and its sentence drops the status the chip already says.
 */
export function flagLine(flag: { kind: string; verdict: string; detail: string }): { chip: GovEncoding; text: string } {
  if (flag.kind === "trust_status") {
    const m = /^(?:Approved \((\w+)\)|Not approved: (\w+)\.|(\w+):)\s*([\s\S]*)$/.exec(flag.detail);
    const status = m && (m[1] ?? m[2] ?? m[3]);
    if (m && status && TRUST_ENCODING[status]) return { chip: TRUST_ENCODING[status], text: m[4] };
  }
  return { chip: encodeFlag(flag), text: plainDetail(flag.detail) };
}

/**
 * A check's detail in the reviewer's words. Stored details name
 * decision records ("D3") and registry sources ("D1 overlay, pending sign-off"); the
 * reader needs who decides and whether the figure is signed off, not our ids.
 */
export function plainDetail(detail: string): string {
  return trustDetail(detail)
    .replace(/ \(registry\)/g, "")
    .replace(/ \((?:D\d+|demo) overlay, pending sign-off\)/gi, " (a newer figure, waiting for sign-off)")
    .replace(/ \((?:D\d+|demo) overlay\)/gi, " (a newer figure)")
    .replace(/\(D\d+, ([^()]+) \(([^)]+)\)\)/g, "(set by $1, $2)")
    .replace(/\(D\d+, ([^)]+)\)/g, "(set by $1)")
    .replace(/It supersedes the registry row, which says ([^.]+)\./g, "It replaces the registry’s older figure, $1.")
    .replace(/(?<!the )\bregistry says\b/g, "the facts registry says")
    .replace(/\bthe registry says\b/g, "the facts registry says");
}
