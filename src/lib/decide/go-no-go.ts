import { and, eq, gt, inArray, or } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { bid_decisions, extracted_fields, package_items, requirement_gates, rfp_opportunities, source_references, zoho_rfp_records } from "@/lib/domain/schema";
import { bandFor, type Band } from "@/lib/draft/confidence";
import { latestCoverage } from "@/lib/library/coverage";
import { trackRecord, type Tally } from "@/lib/outcomes/outcomes";
import { buyerQaCounts } from "@/lib/rfp/buyer-questions";
import { fieldLabel } from "@/lib/today/fields";
import { practiceIds } from "@/lib/tour/practice-scope";
import { decisionInputs, latestPackage, type DecisionPackageRow, type FieldLine, type GateLine } from "./context";
import { decisionHistory } from "./decision";
import { factorLines, readableLocator } from "./decision-view";
import { latestTierRecommendation, tierHistory } from "./tier";
import { teamNotes, type TeamNote } from "./team-notes";
import { biddingEntity } from "@/lib/rfp/entity";
import { isSettledField } from "@/lib/extract/field-value";
import { daysLeft } from "@/lib/time/zone";

/**
 * The go/no-go summary (design: project file go-no-go-brief/design.md). One page for a sales or
 * executive reader, recommendation first, made from records the app already keeps: the decision
 * package's cited lines (AI-TASK-006), the fields extraction read, the gates, the library read
 * (D-069), similar past bids (D-108) and the bid decision with any override (D-091, D-137).
 *
 * It selects and orders; it writes nothing new and calls no model. Every line carries the
 * sources it came from, and a line with nothing to cite stays out: the package's executive
 * summary is uncited prose, so it is left out. A field that is missing or conflicting is an open
 * question, never a fact. `goNoGoInputs` reads; `buildGoNoGo` is pure, so a frozen copy can be
 * rebuilt and tested without a database.
 */

export const GO_NO_GO_VERSION = 1;

/** One source, as the evidence panel opens it (`?ev=`), with what a reader sees in print. */
export interface Cite {
  ev: string;
  /** "p. 14", "Questions, row 2". */
  label: string;
  file: string | null;
}

export interface GoNoGoLine {
  /** "Factor", "Concern", "Possible blocker", "Condition", "Risk". */
  kind: string;
  text: string;
  cites: Cite[];
}

export interface GoNoGoFact {
  key: string;
  label: string;
  value: string;
  /** A person confirmed it, rather than the model reading it. */
  confirmed: boolean;
  cites: Cite[];
  /** Where a value without a document source came from: "Decision package", "The CRM", "Kick-off". */
  from?: string;
}

export type Headline =
  | {
      state: "decided";
      decision: string;
      source: string;
      decided_by: string;
      decided_at: string;
      /** The system's suggestion when the person went another way (BR-005 keeps both). */
      suggested: string | null;
      conditions: string[];
      /** The person's own words. */
      rationale: string;
    }
  | {
      state: "suggested";
      suggested: string;
      confidence: Band;
      due_at: string | null;
      owner_id: string | null;
    }
  | { state: "none" };

export interface GoNoGoSummary {
  version: typeof GO_NO_GO_VERSION;
  /** `entity`: D-202, the company that bids (rfp/entity.ts `biddingEntity`); absent on versions made before it. */
  rfp: { rfp_id: string; name: string; buyer: string; line_of_business: string; entity?: string; rfx_type: string | null; practice: boolean };
  read_at: string;
  package: {
    decision_package_id: string;
    version: number;
    generated_at: string;
    ai_run_id: string | null;
    /** A field or gate changed after the package was made, so its analysis may be behind the records. */
    stale: boolean;
  } | null;
  headline: Headline;
  /** D-194: what the team said, in their words, oldest first. Absent on summaries made before it. */
  team?: TeamNote[];
  glance: GoNoGoFact[];
  fit: {
    level: string | null;
    lines: GoNoGoLine[];
    /** Similar past bids, counted the way Decide counts them (D-108, D-109). */
    past: { all: Tally; issuer: Tally; line: Tally; since: string | null; bids: number } | null;
    library: { approved: number; total: number } | null;
  };
  value: GoNoGoFact[];
  risks: { level: string | null; gate_classification: string | null; gates: { total: number; open: number }; lines: GoNoGoLine[] };
  effort: {
    level: string | null;
    lines: GoNoGoLine[];
    questions: number;
    mandatory: number;
    deadline: string | null;
    /** Calendar days left on the deadline's clock when the summary was read (`read_at`); versions before 11-14 froze hours over 24, rounded up. */
    days_left: number | null;
    /** The deadline's own zone. Absent on versions made before 11-14. */
    timezone?: string | null;
    tier: { value: string; assigned: boolean } | null;
  };
  open: { missing: string[]; assumptions: string[]; fields: string[]; buyer_questions_waiting: number };
}

const GLANCE_FIELDS = ["solicitation_number", "contract_term", "incumbent", "submission_method", "questions_deadline", "pre_bid_datetime"] as const;
/** Fields the summary depends on: missing or conflicting, each is an open question. */
const WANTED_FIELDS = ["submission_deadline", "questions_deadline", "contract_term", "estimated_value", "incumbent", "submission_method"] as const;
/** D-485's settled rule; "confirmed" is how the decision inputs mark a field a person confirmed (context.ts). */
const settled = (status: string) => status === "confirmed" || isSettledField(status);
/** A gate nobody has settled yet. */
const OPEN_GATE = "unresolved";

export interface GoNoGoInputs {
  rfp: typeof rfp_opportunities.$inferSelect;
  practice: boolean;
  pkg: DecisionPackageRow | null;
  /** A field or gate changed after the package was made. */
  changed_since_package: boolean;
  decision: (typeof bid_decisions.$inferSelect) | null;
  team: TeamNote[];
  fields: FieldLine[];
  gates: GateLine[];
  questions: number;
  mandatory: number;
  /** Source reference id -> its locator and file. */
  refs: Map<string, { label: string; file: string | null; chunk: boolean }>;
  /** Package item id -> its file name, for the package's chunk citations. */
  files: Map<string, string>;
  past: GoNoGoSummary["fit"]["past"];
  library: GoNoGoSummary["fit"]["library"];
  tier: GoNoGoSummary["effort"]["tier"];
  tcv_usd: number | null;
  buyer_questions_waiting: number;
  now: Date;
}

function goNoGoInputs(db: Db, rfp_id: string, now = new Date()): GoNoGoInputs {
  const inputs = decisionInputs(db, rfp_id, now);
  const pkg = latestPackage(db, rfp_id);

  const refIds = [...new Set([...inputs.fields.flatMap((f) => f.source_reference_ids), ...inputs.gates.flatMap((g) => g.source_reference_ids)])];
  const srs = refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const itemIds = [...new Set([...srs.filter((s) => s.source_object_type === "package_item").map((s) => s.source_object_id), ...packageCiteItems(pkg)])];
  const files = new Map(
    (itemIds.length
      ? db
          .select({ id: package_items.package_item_id, original: package_items.original_filename, display: package_items.normalized_display_name })
          .from(package_items)
          .where(and(eq(package_items.rfp_id, rfp_id), inArray(package_items.package_item_id, itemIds)))
          .all()
      : []
    ).map((p) => [p.id, p.original ?? p.display] as const),
  );
  const refs = new Map(
    srs.map((s) => [s.source_reference_id, { label: readableLocator(s.locator_value), file: s.source_object_type === "package_item" ? (files.get(s.source_object_id) ?? null) : null, chunk: s.source_object_type === "package_item" }] as const),
  );

  const record = trackRecord(db, rfp_id, Infinity);
  const coverage = latestCoverage(db, rfp_id);
  const assigned = tierHistory(db, rfp_id)[0];
  const suggestedTier = latestTierRecommendation(db, rfp_id)?.recommendation.recommended_tier ?? pkg?.recommended_support_tier ?? null;
  const qa = buyerQaCounts(db, rfp_id);
  const crm = db.select({ tcv: zoho_rfp_records.tcv_usd }).from(zoho_rfp_records).where(eq(zoho_rfp_records.rfp_id, rfp_id)).get();
  const team = teamNotes(db, rfp_id);

  return {
    rfp: inputs.rfp,
    practice: practiceIds(db).has(rfp_id),
    pkg,
    changed_since_package: pkg ? changedSince(db, rfp_id, pkg.generated_at) || team.some((n) => n.at > pkg.generated_at) : false,
    decision: decisionHistory(db, rfp_id)[0] ?? null,
    team,
    fields: inputs.fields,
    gates: inputs.gates,
    questions: inputs.counts.by_kind.question ?? 0,
    mandatory: inputs.counts.by_mandatory_level.mandatory ?? 0,
    refs,
    files,
    past: record.lines.length ? { all: record.all, issuer: record.issuer, line: record.line_of_business, since: record.since, bids: record.lines.length } : null,
    library: coverage ? { approved: coverage.counts.approved, total: Object.values(coverage.counts).reduce((n, c) => n + c, 0) + coverage.unchecked } : null,
    tier: assigned ? { value: assigned.assigned_tier, assigned: true } : suggestedTier ? { value: suggestedTier, assigned: false } : null,
    tcv_usd: crm?.tcv ?? null,
    buyer_questions_waiting: qa.sent,
    now,
  };
}

/**
 * Whether what the package read moved after it was made: a field read again or confirmed, or a gate
 * settled. A note from the team after it counts too (D-194), and is read beside this. The bid decision comes after the package by design, so it doesn't count.
 */
function changedSince(db: Db, rfp_id: string, at: string): boolean {
  const field = db
    .select({ id: extracted_fields.extracted_field_id })
    .from(extracted_fields)
    .where(and(eq(extracted_fields.rfp_id, rfp_id), or(gt(extracted_fields.created_at, at), gt(extracted_fields.confirmed_at, at))))
    .get();
  if (field) return true;
  return !!db
    .select({ id: requirement_gates.gate_id })
    .from(requirement_gates)
    .where(and(eq(requirement_gates.rfp_id, rfp_id), gt(requirement_gates.decided_at, at)))
    .get();
}

/** The package items the package's citations name, so their file names can be read. */
function packageCiteItems(pkg: DecisionPackageRow | null): string[] {
  if (!pkg) return [];
  return allFactors(pkg).flatMap((l) => l.cites.map((c) => c.ev.split(":")[1]!));
}

const summaryOf = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const levelOf = (v: unknown) => {
  const level = summaryOf(v).level;
  return typeof level === "string" && level !== "unknown" ? level : null;
};

function allFactors(pkg: DecisionPackageRow) {
  const gate = summaryOf(pkg.gate_summary);
  const attract = summaryOf(pkg.attractiveness_summary);
  return [
    ...factorLines("Factor", attract.positive_factors),
    ...factorLines("Concern", attract.concerns),
    ...factorLines("Possible blocker", gate.blockers),
    ...factorLines("Condition", gate.conditions),
    ...factorLines("Risk", summaryOf(pkg.risk_summary).risks),
    ...factorLines("Factor", summaryOf(pkg.delivery_feasibility_summary).factors),
  ];
}

/** Package lines keep only the citations that resolve, and a line with none is dropped (the citation rule). */
function cited(kind: string, list: unknown, files: Map<string, string>): GoNoGoLine[] {
  return factorLines(kind, list)
    .map((l) => ({
      kind: l.kind,
      text: l.text,
      // Only this RFP's own files: `files` is read for this RFP, so an id from anywhere else drops out.
      cites: l.cites.flatMap((c) => {
        const file = files.get(c.ev.split(":")[1]!);
        return file ? [{ ev: c.ev, label: c.label, file }] : [];
      }),
    }))
    .filter((l) => l.cites.length > 0);
}

function fieldCites(f: FieldLine, refs: GoNoGoInputs["refs"]): Cite[] {
  return f.source_reference_ids.flatMap((id) => {
    const r = refs.get(id);
    return r?.chunk ? [{ ev: `ref:${id}`, label: r.label, file: r.file }] : [];
  });
}

/**
 * A field reads as a fact when it is settled and either a person confirmed it or a document backs
 * it. A model's read with no source behind it is left out.
 */
function fact(f: FieldLine | undefined, refs: GoNoGoInputs["refs"]): GoNoGoFact | null {
  if (!f || !settled(f.status) || !f.value?.trim()) return null;
  const cites = fieldCites(f, refs);
  const confirmed = f.status !== "found";
  if (!confirmed && !cites.length) return null;
  return { key: f.field_name, label: fieldLabel(f.field_name), value: f.value.trim(), confirmed, cites };
}

function buildGoNoGo(i: GoNoGoInputs): GoNoGoSummary {
  const { rfp, pkg, decision } = i;
  const byName = new Map(i.fields.map((f) => [f.field_name, f] as const));
  const facts = (names: readonly string[]) => names.map((n) => fact(byName.get(n), i.refs)).filter((f): f is GoNoGoFact => !!f);

  const headline: Headline = decision
    ? {
        state: "decided",
        decision: decision.decision,
        source: decision.decision_source,
        decided_by: decision.decision_owner_id,
        decided_at: decision.decided_at,
        suggested: decision.system_recommendation !== decision.decision ? decision.system_recommendation : null,
        conditions: decision.conditions,
        rationale: decision.rationale,
      }
    : pkg
      ? { state: "suggested", suggested: pkg.recommended_decision, confidence: bandFor(pkg.recommendation_confidence), due_at: pkg.decision_due_at, owner_id: pkg.required_decision_owner_id === "unassigned" ? null : pkg.required_decision_owner_id }
      : { state: "none" };

  const gateSummary = summaryOf(pkg?.gate_summary);
  const attract = summaryOf(pkg?.attractiveness_summary);
  const feasible = summaryOf(pkg?.delivery_feasibility_summary);

  const value: GoNoGoFact[] = [];
  const estimate = fact(byName.get("estimated_value"), i.refs);
  if (estimate) value.push(estimate);
  if (rfp.estimated_annual_value_usd != null) value.push({ key: "annual_value", label: "Estimated annual value", value: String(rfp.estimated_annual_value_usd), confirmed: false, cites: [], from: rfp.value_source ?? "The RFP's details" });
  if (rfp.estimated_total_value_usd != null) value.push({ key: "total_value", label: "Estimated total value", value: String(rfp.estimated_total_value_usd), confirmed: false, cites: [], from: rfp.value_source ?? "The RFP's details" });
  if (i.tcv_usd != null) value.push({ key: "tcv", label: "TCV", value: String(i.tcv_usd), confirmed: false, cites: [], from: "The CRM" });
  // Strategic value is set by a person on the RFP's details, never read from the documents.
  if (rfp.strategic_value !== "unknown") value.push({ key: "strategic_value", label: "Strategic value", value: rfp.strategic_value, confirmed: true, cites: [], from: "The RFP's details" });

  const deadline = rfp.submission_deadline;
  // A wanted field is open when it isn't a fact: missing, unclear, disputed, or read with no page behind it.
  const openFields = WANTED_FIELDS.flatMap((n) => {
    const f = byName.get(n);
    if (fact(f, i.refs)) return [];
    if (f?.status === "not_applicable") return [];
    const why =
      f?.status === "conflicting"
        ? "the documents disagree"
        : f?.status === "ambiguous"
          ? "unclear in the documents"
          : f && settled(f.status) && f.value?.trim()
            ? "read, but no page backs it yet"
            : "not found in the documents";
    return [`${fieldLabel(n)}: ${why}`];
  });

  return {
    version: GO_NO_GO_VERSION,
    rfp: { rfp_id: rfp.rfp_id, name: rfp.rfp_name, buyer: rfp.issuer_name, line_of_business: rfp.line_of_business, ...bidderOf(rfp), rfx_type: rfp.rfx_type, practice: i.practice },
    read_at: i.now.toISOString(),
    package: pkg ? { decision_package_id: pkg.decision_package_id, version: pkg.version, generated_at: pkg.generated_at, ai_run_id: pkg.ai_run_id, stale: i.changed_since_package } : null,
    headline,
    team: i.team,
    glance: facts(GLANCE_FIELDS),
    fit: {
      level: levelOf(attract),
      lines: [...cited("Factor", attract.positive_factors, i.files), ...cited("Concern", attract.concerns, i.files)],
      past: i.past,
      library: i.library && i.library.total > 0 ? i.library : null,
    },
    value,
    risks: {
      level: levelOf(pkg?.risk_summary),
      gate_classification: typeof gateSummary.classification === "string" ? gateSummary.classification : null,
      gates: gateCounts(i.gates),
      lines: [...cited("Possible blocker", gateSummary.blockers, i.files), ...cited("Condition", gateSummary.conditions, i.files), ...cited("Risk", summaryOf(pkg?.risk_summary).risks, i.files)],
    },
    effort: {
      level: levelOf(feasible),
      lines: cited("Factor", feasible.factors, i.files),
      questions: i.questions,
      mandatory: i.mandatory,
      deadline,
      // Calendar days on the deadline's own clock, as the header counts them (D-053, D-288).
      days_left: daysLeft(deadline, i.now, rfp.submission_timezone),
      timezone: rfp.submission_timezone ?? null,
      tier: i.tier,
    },
    open: {
      missing: pkg?.missing_information ?? [],
      assumptions: pkg?.material_assumptions ?? [],
      fields: openFields,
      buyer_questions_waiting: i.buyer_questions_waiting,
    },
  };
}

/** Gates a person ruled "not a gate" don't count. */
function gateCounts(gates: GateLine[]) {
  const real = gates.filter((g) => g.final_disposition !== "not_a_gate");
  return { total: real.length, open: real.filter((g) => g.final_disposition === OPEN_GATE).length };
}

export function goNoGoSummary(db: Db, rfp_id: string, now = new Date()): GoNoGoSummary {
  return buildGoNoGo(goNoGoInputs(db, rfp_id, now));
}

/** A summary can be made once there is something to say: a decision package, or a decision recorded without one (D-169). */
export function canMakeGoNoGo(db: Db, rfp_id: string): boolean {
  return !!latestPackage(db, rfp_id) || decisionHistory(db, rfp_id).length > 0;
}

/** D-202. The bidder, named only when it isn't TSI itself. */
function bidderOf(rfp: { entity: string | null; line_of_business: string }): { entity?: string } {
  const bidder = biddingEntity(rfp.entity, rfp.line_of_business);
  return bidder === "TSI" ? {} : { entity: bidder };
}
