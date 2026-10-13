import { openProposalsByGate, proposable } from "@/lib/facts/propose";
import { readableLocator } from "@/lib/decide/decision-view";
import { desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_passages, package_items, required_artifacts, requirement_gates, requirement_reads, source_references } from "@/lib/domain/schema";
import { artifactLibraryStates, type AttachedDoc } from "@/lib/library/artifact-match";
import { personnelStates, type PersonnelState } from "@/lib/library/key-personnel";
import { actorName } from "@/lib/shell/people";
import { latestCoverage, type CoverageLevel } from "@/lib/library/coverage";
import { isJobLive } from "@/lib/extract/jobs";
import { latestStepJob } from "@/lib/chain/steps";
import { inDocumentOrder, isHeading, levelOf } from "./outline";
import type { RequiredFormKind, RequiredFormTiming } from "./listed-forms";

/**
 * WO-UI-23 Package › Requirements. One read for the table, the gate sheet and the artifacts,
 * shaped for the client so the page can filter and open rows without another round trip.
 */

export interface CitationRef {
  id: string;
  package_item_id: string;
  locator: string;
  /** "Appendix E Response Form Final.xlsx · Sheet 1, row 14". */
  label: string;
  excerpt: string | null;
}

export interface GateView {
  gate_id: string;
  category: string;
  classification: string;
  rationale: string;
  confidence: number;
  disposition: string;
  decided_by: string | null;
  decided_at: string | null;
  notes: string | null;
  citations: CitationRef[];
  /** D-194 3e: unmet for lack of TSI evidence, so a person can propose the fact. */
  proposable: boolean;
  /** The fact proposed on this gate while it waits on a super admin; null when none is waiting. */
  proposed: { statement: string; by: string; at: string } | null;
}

export interface RequirementView {
  id: string;
  label: string;
  /** The label as stored, for the edit form; null when the row shows its ordinal. */
  source_label: string | null;
  text: string;
  kind: string;
  /** D-174: 1-3 on a heading, null on anything else. */
  heading_level: number | null;
  mandatory: string;
  response: string;
  category: string;
  character_limit: number | null;
  slot: string | null;
  parent_label: string | null;
  citations: CitationRef[];
  gate: GateView | null;
  /**
   * Parsing step 2: what the second, independent read called this row when the two reads differ
   * on whether it is a question. Listed as a question until a person settles it; null otherwise.
   */
  reads_differ: string | null;
  /** D-069: what the library read found for a question, with its best answer. */
  library: { level: CoverageLevel; best: { id: string; title: string; trust_status: string; score: number } | null } | null;
}

/** A library file as the artifacts list shows it (D-021). */
export interface ArtifactFileView {
  content_item_id: string;
  title: string;
  /** The entry's trust: an unreviewed import's title is its file's words, not TSI's yet. */
  trust_status: string;
  valid_through: string | null;
  state: "current" | "expiring" | "expired" | "replaced";
}

export interface ArtifactView {
  id: string;
  name: string;
  provided: boolean;
  /** "Nikki Parker, Sep 23" when a person marked it provided. */
  provided_note: string | null;
  /** The library file attached, if it came from the library. */
  attached: ArtifactFileView | null;
  /** The current library file that would satisfy it, when nothing current is attached. */
  suggestion: ArtifactFileView | null;
  /** "TSI Canada W-9" when the library holds that kind of file; null for forms. */
  wanted: string | null;
  /** D-024: resumes or bios, chosen per person rather than as one file. */
  personnel: PersonnelState | null;
  /** D-150: what it is and when it is due, once sorted; null while not sorted yet. */
  kind: RequiredFormKind | null;
  timing: RequiredFormTiming | null;
  condition: string | null;
  citations: CitationRef[];
}

/** Parsing step 2: how much of a file the latest requirements read accounted for. */
export interface FileReadView {
  name: string;
  passages: number;
  accounted: number;
  /** The passages no read gave a kind, where they are and how they start. */
  unaccounted: Array<{ where: string; text: string }>;
  /** Passages not read beyond the ones listed. */
  more_unread: number;
  /** Passages the read called page furniture and listed no row for, where they are and how they start. */
  furniture: Array<{ where: string; text: string }>;
  more_furniture: number;
  /** Rows the second read didn't reach. */
  read_once: number;
  complete: boolean;
  /** Why the file had no passages to read, in words. */
  message: string | null;
}

export interface RequirementsData {
  rows: RequirementView[];
  /** The latest requirements read of each file, files not read whole first; empty before the first read on passages. */
  reads: FileReadView[];
  artifacts: ArtifactView[];
  facts: { requirements: number; questions: number; slots: number; gates: number; unresolved: number };
  /** D-069: the library read's counts, whether one is running, and when it last ran. */
  coverage: { counts: Record<CoverageLevel, number>; at: string | null; running: boolean } | null;
}

const NATURAL = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

export { restoreLabels } from "@/lib/rfp/source-label";
import { restoreLabels } from "@/lib/rfp/source-label";
import { peopleNames } from "@/lib/people/roster";

/**
 * Loads the source references behind `ids` (and their files) once, and returns a lookup that
 * turns a row's reference ids into citations: "Solicitation.pdf · page 7" with the excerpt.
 */
export function citer(db: Db, ids: string[]): (ids: string[]) => CitationRef[] {
  const refIds = [...new Set(ids)];
  const refs = refIds.length ? db.select().from(source_references).where(inArray(source_references.source_reference_id, refIds)).all() : [];
  const itemIds = [...new Set(refs.filter((r) => r.source_object_type === "package_item").map((r) => r.source_object_id))];
  const files = new Map(
    itemIds.length
      ? db.select({ id: package_items.package_item_id, name: package_items.original_filename }).from(package_items).where(inArray(package_items.package_item_id, itemIds)).all().map((f) => [f.id, f.name] as const)
      : [],
  );
  const refById = new Map(refs.map((r) => [r.source_reference_id, r] as const));
  return (ids) =>
    ids
      .map((id) => refById.get(id))
      .filter((r) => r !== undefined)
      .map((r) => ({
        id: r.source_reference_id,
        package_item_id: r.source_object_id,
        locator: r.locator_value,
        label: [files.get(r.source_object_id), r.locator_value ? readableLocator(r.locator_value) : null].filter(Boolean).join(" · "),
        excerpt: r.evidence_text,
      }));
}

export function requirementsView(db: Db, rfp_id: string): RequirementsData {
  // A question a person removed (src/lib/extract/edit.ts) leaves the list, and its gate with it.
  const reqs = inDocumentOrder(db, rfp_id);
  const live = new Set(reqs.map((r) => r.requirement_id));
  const gates = db.select().from(requirement_gates).where(eq(requirement_gates.rfp_id, rfp_id)).all().filter((g) => live.has(g.requirement_id));
  // D-150: a row merged into another never shows.
  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all().filter((a) => !a.merged_into);
  const libraryStates = new Map(artifactLibraryStates(db, rfp_id).map((l) => [l.required_artifact_id, l]));
  const personnel = personnelStates(db, rfp_id);

  const cite = citer(db, [...reqs, ...gates, ...artifacts].flatMap((r) => r.source_reference_ids));

  const roster = peopleNames(db);
  const gateByReq = new Map(gates.map((g) => [g.requirement_id, g] as const));
  const read = latestCoverage(db, rfp_id);
  const libraryByReq = new Map((read?.rows ?? []).map((r) => [r.requirement_id, r] as const));
  const coverageJob = latestStepJob(db, rfp_id, "coverage");
  const restored = restoreLabels(reqs.map((r) => r.source_label ?? ""));
  // D-174: a heading carries no number of its own, so an inserted one doesn't repeat the row above's.
  // A row a person adds below another shares its ordinal, so it reads "#69a" rather than a second "#69".
  const repeats = new Map<number, number>();
  const unlabeled = new Map(
    reqs
      .filter((r) => !r.source_label && !isHeading(r))
      .map((r) => {
        const n = repeats.get(r.ordinal) ?? 0;
        repeats.set(r.ordinal, n + 1);
        return [r.requirement_id, `#${r.ordinal + 1}${n ? String.fromCharCode(96 + Math.min(n, 26)) : ""}`] as const;
      }),
  );
  const labelOf = (r: (typeof reqs)[number]) => (r.source_label ? (restored.get(r.source_label) ?? r.source_label) : isHeading(r) ? `H${levelOf(r)}` : (unlabeled.get(r.requirement_id) ?? `#${r.ordinal + 1}`));
  const labelById = new Map(reqs.map((r) => [r.requirement_id, labelOf(r)] as const));

  const proposals = openProposalsByGate(db, rfp_id);

  const rows: RequirementView[] = reqs.map((r) => {
    const g = gateByReq.get(r.requirement_id);
    return {
      id: r.requirement_id,
      label: labelOf(r),
      source_label: r.source_label,
      text: r.requirement_text,
      kind: r.kind,
      heading_level: isHeading(r) ? levelOf(r) : null,
      mandatory: r.mandatory_level,
      response: r.response_type,
      category: r.category,
      character_limit: r.character_limit,
      slot: r.answer_slot ? `${r.answer_slot.sheet} ${r.answer_slot.cell}` : null,
      parent_label: r.parent_requirement_id ? (labelById.get(r.parent_requirement_id) ?? null) : null,
      citations: cite(r.source_reference_ids),
      reads_differ: r.second_read_kind ?? null,
      library: (() => {
        const c = libraryByReq.get(r.requirement_id);
        return c ? { level: c.level, best: c.best ? { id: c.best.content_item_id, title: c.best.title, trust_status: c.best.trust_status, score: c.best.score } : null } : null;
      })(),
      gate: g
        ? {
            gate_id: g.gate_id,
            category: g.gate_category,
            classification: g.system_classification,
            rationale: g.system_rationale,
            confidence: g.confidence,
            disposition: g.final_disposition,
            decided_by: g.decided_by ? actorName(g.decided_by, roster) : null,
            decided_at: g.decided_at,
            notes: g.decision_notes,
            citations: cite(g.source_reference_ids),
            proposable: proposable(g),
            proposed: (() => {
              const p = proposals.get(g.gate_id);
              return p ? { statement: p.statement, by: actorName(p.by, roster), at: p.at } : null;
            })(),
          }
        : null,
    };
  });

  // Design plan: labels in natural order, so 1.2 comes before 1.10. Extraction order breaks ties.
  // D-174: once the RFP has headings, the list reads in the RFP's own order so each row sits under its heading.
  if (!reqs.some(isHeading)) rows.sort((a, b) => NATURAL.compare(a.label, b.label));

  return {
    rows,
    reads: fileReads(db, rfp_id),
    artifacts: artifacts.map((a) => {
      const lib = libraryStates.get(a.required_artifact_id);
      return {
        id: a.required_artifact_id,
        name: a.name,
        provided: a.provided,
        provided_note: a.provided && a.provided_by ? `${actorName(a.provided_by, roster)}${a.provided_at ? `, ${shortDay(a.provided_at)}` : ""}` : null,
        attached: lib?.attached ? fileView(lib.attached) : null,
        suggestion: lib?.suggestion ? fileView(lib.suggestion) : null,
        wanted: lib?.wanted ?? null,
        personnel: personnel.get(a.required_artifact_id) ?? null,
        kind: a.kind,
        timing: a.timing,
        condition: a.condition,
        citations: cite(a.source_reference_ids),
      };
    }),
    facts: {
      requirements: reqs.filter((r) => !isHeading(r)).length,
      questions: reqs.filter((r) => r.kind === "question").length,
      slots: reqs.filter((r) => r.answer_slot).length,
      gates: gates.length,
      unresolved: gates.filter((g) => g.final_disposition === "unresolved").length,
    },
    coverage:
      read || isJobLive(coverageJob)
        ? { counts: read?.counts ?? { approved: 0, unreviewed_only: 0, partial: 0, none: 0 }, at: read?.at ?? null, running: isJobLive(coverageJob) }
        : null,
  };
}

/** How many passages a "not read" list names before it says how many more. */
const UNREAD_SHOWN = 20;

/** The latest requirements read of each file still in the package, files not read whole first. */
export function fileReads(db: Db, rfp_id: string): FileReadView[] {
  const latest = new Map<string, typeof requirement_reads.$inferSelect>();
  for (const r of db.select().from(requirement_reads).where(eq(requirement_reads.rfp_id, rfp_id)).orderBy(desc(requirement_reads.read_at)).all()) if (!latest.has(r.package_item_id)) latest.set(r.package_item_id, r);
  if (!latest.size) return [];
  const names = new Map(
    db
      .select({ id: package_items.package_item_id, name: package_items.original_filename, display: package_items.normalized_display_name })
      .from(package_items)
      .where(inArray(package_items.package_item_id, [...latest.keys()]))
      .all()
      .map((f) => [f.id, f.name ?? f.display] as const),
  );
  const unreadIds = [...latest.values()].flatMap((r) => [...r.unaccounted_ids.slice(0, UNREAD_SHOWN), ...r.furniture_ids.slice(0, UNREAD_SHOWN)]);
  const passages = new Map(unreadIds.length ? db.select().from(document_passages).where(inArray(document_passages.passage_id, unreadIds)).all().map((p) => [p.passage_id, p] as const) : []);
  return [...latest.values()]
    .filter((r) => names.has(r.package_item_id))
    .map((r) => {
      const listed = (ids: string[]) =>
        ids.slice(0, UNREAD_SHOWN).flatMap((id) => {
          const p = passages.get(id);
          return p ? [{ where: p.page ? `page ${p.page}` : readableLocator(p.locator), text: p.text.length > 140 ? `${p.text.slice(0, 139)}…` : p.text }] : [];
        });
      const shown = listed(r.unaccounted_ids);
      const furniture = listed(r.furniture_ids);
      return {
        name: names.get(r.package_item_id)!,
        passages: r.passage_count,
        accounted: r.accounted,
        unaccounted: shown,
        more_unread: r.unaccounted_ids.length - shown.length,
        furniture,
        more_furniture: r.furniture_ids.length - furniture.length,
        read_once: r.by_kind.read_once ?? 0,
        complete: r.complete,
        message: r.message,
      };
    })
    .sort((a, b) => Number(a.complete) - Number(b.complete) || a.name.localeCompare(b.name));
}

const fileView = (d: AttachedDoc): ArtifactFileView => ({ content_item_id: d.content_item_id, title: d.title, trust_status: d.trust_status, valid_through: d.valid_through, state: d.state });

const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
