import { log } from "@/lib/log/logger";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import type { Db } from "@/lib/domain/db";
import { required_artifacts, requirements, workflow_events } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { DecomposedRequirementSchema } from "@/lib/ai-gateway/task-schemas";
import { requirementDecomposerTask } from "@/lib/ai-gateway/tasks/requirement-decomposer";
import { canStartExtraction } from "@/lib/ingest/portal-checklist";
import { questionnaireLayout, type QuestionnaireLayout } from "@/lib/ingest/text/xlsx";
import { buildDocumentContext, contextWindows, writeSourceReferences, type ContextItem } from "./context";
import { NONE_MARKED, requirementFiles } from "./sources";
import { recordEvent } from "@/lib/domain/events";
import { withoutReversed } from "@/lib/actions/reverse";

/**
 * WO-extract item 4. AI-TASK-004 per questionnaire or solicitation item, in
 * page windows for long PDFs, de-duplicated by normalized text. temp_ids from
 * the model are remapped to minted uuids (plan §5b rule 3).
 */

export const CAPTURED_BY = "extract.requirements";

type Decomposed = z.infer<typeof DecomposedRequirementSchema>;

export interface DecomposeResult {
  status: "ok" | "skipped";
  reason?: string;
  requirements_written: number;
  by_kind: Record<string, number>;
  duplicates_dropped: number;
  /** Headers, footers, page numbers and title rows the model still emitted. */
  noise_dropped: number;
  artifacts_written: number;
  answer_slots_set: number;
  windows: number;
  ai_run_ids: string[];
  cost_usd: number;
  /**
   * A re-read only: rows from before that the reader read again, and the place in its reading
   * order where it found each, so a kept row stands where the RFP has it (reread.ts).
   */
  seen_again?: Map<string, number>;
}

export async function decomposeRequirements(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  /**
   * `replacing`: rows a re-read is about to replace, so their wording doesn't count as already seen.
   * `package_item_ids`: read only these files (Read this file), not the ones requirements are read from.
   */
  opts: { maxChars?: number; pageWindow?: number; overlap?: number; replacing?: ReadonlySet<string>; package_item_ids?: string[] } = {},
): Promise<DecomposeResult> {
  const empty = { requirements_written: 0, by_kind: {}, duplicates_dropped: 0, noise_dropped: 0, artifacts_written: 0, answer_slots_set: 0, windows: 0, ai_run_ids: [], cost_usd: 0 };
  if (!canStartExtraction(db, rfp_id)) {
    return { status: "skipped", reason: "This RFP is closed, so its package isn't read again.", ...empty };
  }

  // Same budget as metadata (D-012): the fast tier reads about 40 pages a minute,
  // so a 287-page package would take ten minutes of windows. What is trimmed is
  // reported in the event and on the extraction page.
  // Only the files requirements are read from (sources.ts): a person's choice, else the RFP's questions by
  // type, else (before the inventory has typed anything) every file nobody marked Not read.
  const files = requirementFiles(db, rfp_id);
  const read = (ids: string[]) => buildDocumentContext(db, rfp_id, { maxChars: opts.maxChars, package_item_ids: ids });
  let context = read(opts.package_item_ids ?? files.chosen);
  if (!opts.package_item_ids && context.items.length === 0 && files.fallback.length > 0) context = read(files.fallback);
  const items = context.items;
  if (items.length === 0) {
    return { status: "skipped", reason: files.none_marked ? NONE_MARKED : "No questionnaire or solicitation text to decompose.", ...empty };
  }

  // Text key -> requirement_id, seeded with what a previous run wrote so a re-run adds nothing twice.
  // Both the source text and the model's normalized wording count: the wording changes between runs.
  const keys = (r: { requirement_text: string; normalized_requirement: string | null }) => [sameKey(r.requirement_text), r.normalized_requirement ? sameKey(r.normalized_requirement) : ""].filter(Boolean);
  // A person's correction counts too: the wording they replaced maps to their row, so it isn't added back.
  const seen = new Map<string, string>(
    [
      ...replacedWordings(db, rfp_id),
      ...db
        .select({ requirement_id: requirements.requirement_id, requirement_text: requirements.requirement_text, normalized_requirement: requirements.normalized_requirement })
        .from(requirements)
        .where(eq(requirements.rfp_id, rfp_id))
        .all()
        .filter((r) => !opts.replacing?.has(r.requirement_id)),
    ].flatMap((r) => keys(r).map((k) => [k, r.requirement_id] as const)),
  );
  const removedArtifacts = removedArtifactNames(db, rfp_id);
  const ai_run_ids: string[] = [];
  const by_kind: Record<string, number> = {};
  let requirements_written = 0;
  let duplicates_dropped = 0;
  let noise_dropped = 0;
  let artifacts_written = 0;
  let answer_slots_set = 0;
  let windows = 0;
  let cost_usd = 0;
  let ordinal = nextOrdinal(db, rfp_id);
  const seen_again = new Map<string, number>();
  const writtenNow = new Set<string>();

  for (const item of items) {
    const layouts = await layoutsFor(db, item);
    for (const window of contextWindows(item, { pageWindow: opts.pageWindow, overlap: opts.overlap })) {
      windows++;
      const run = await gateway.generate(
        requirementDecomposerTask,
        { documents: [window.untrusted], package_attested_complete: true },
        { rfp_id, correlation_id },
      );
      ai_run_ids.push(run.ai_run_id);
      cost_usd += run.usage.cost_usd ?? 0;
      if (run.output.status !== "ok" || !run.output.result) continue;

      // Pass 1: mint an id per temp_id in this window, dropping duplicates by normalized text.
      const minted = new Map<string, string>();
      const kept: Array<{ req: Decomposed; requirement_id: string; again?: true }> = [];
      const listed = listItemKeys(window.untrusted.text);
      for (const req of run.output.result.requirements) {
        // A short list item ("Migration approach") is a requirement, not a stray header.
        // D-174: a section heading is short by nature, so only the page furniture test applies to it.
        const noise = req.kind === "heading" ? isPageFurniture(req.requirement_text) : isNoise(req.requirement_text) && !listed.has(sameKey(withoutLabel(req.requirement_text, req.source_label)));
        if (noise) {
          noise_dropped++;
          continue;
        }
        const reqKeys = keys(req);
        const existing = reqKeys.map((k) => seen.get(k)).find(Boolean);
        if (existing) {
          duplicates_dropped++;
          // A row from before, met again: it takes this place in the reading order (pass 2).
          if (opts.replacing && !writtenNow.has(existing) && !seen_again.has(existing)) {
            seen_again.set(existing, -1);
            kept.push({ req, requirement_id: existing, again: true });
          }
          minted.set(req.temp_id, existing); // a child of a duplicate still hangs off the kept row
          continue;
        }
        const requirement_id = crypto.randomUUID();
        minted.set(req.temp_id, requirement_id);
        writtenNow.add(requirement_id);
        for (const k of reqKeys) seen.set(k, requirement_id);
        kept.push({ req, requirement_id }); // the id travels with the row: a model may reuse a temp_id
      }

      // Pass 2: write, with parents remapped inside this window.
      for (const { req, requirement_id, again } of kept) {
        if (again) {
          seen_again.set(requirement_id, ordinal++);
          continue;
        }
        const source_reference_ids = writeSourceReferences(db, req.citations, CAPTURED_BY);
        const answer_slot = answerSlotFor(req, layouts);
        if (answer_slot) answer_slots_set++;
        // A questionnaire row with a response cell needs an answer, however it is phrased.
        const kind = answer_slot ? "question" : req.kind;
        const heading_level = kind === "heading" ? Math.min(Math.max(req.heading_level ?? 1, 1), 4) : null;
        db.insert(requirements)
          .values({
            requirement_id,
            rfp_id,
            parent_requirement_id: req.parent_temp_id ? minted.get(req.parent_temp_id) ?? null : null,
            ordinal: ordinal++,
            requirement_text: withoutLabel(req.requirement_text, req.source_label),
            normalized_requirement: withoutLabel(req.normalized_requirement, req.source_label),
            category: req.category,
            kind,
            heading_level,
            mandatory_level: req.mandatory_level,
            response_type: req.response_type,
            character_limit: req.character_limit,
            page_limit: req.page_limit,
            evaluation_weight: req.evaluation_weight,
            source_label: req.source_label,
            answer_slot,
            source_reference_ids,
            ai_run_id: run.ai_run_id,
          })
          .run();
        requirements_written++;
        by_kind[kind] = (by_kind[kind] ?? 0) + 1;
      }

      for (const artifact of run.output.result.required_artifacts) {
        const name = artifact.name.trim();
        if (!name || removedArtifacts.has(normalize(name)) || artifactExists(db, rfp_id, name)) continue;
        db.insert(required_artifacts)
          .values({ rfp_id, name, source_reference_ids: writeSourceReferences(db, artifact.citations, CAPTURED_BY), ai_run_id: run.ai_run_id })
          .run();
        artifacts_written++;
      }
    }
  }

  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "extraction.requirements_recorded",
    actor_type: "system",
    actor_id: "extract.decomposeRequirements",
    metadata: { requirements_written, by_kind, duplicates_dropped, noise_dropped, artifacts_written, answer_slots_set, windows, ai_run_ids, trimmed: context.trimmed },
  });

  return {
    status: "ok",
    requirements_written,
    by_kind,
    duplicates_dropped,
    noise_dropped,
    artifacts_written,
    answer_slots_set,
    windows,
    ai_run_ids,
    cost_usd,
    ...(opts.replacing ? { seen_again } : {}),
  };
}

const DIRECTIVE = /\b(shall|must|should|will|provide|describe|confirm|submit|include|identify|explain|list|attach|indicate|state|demonstrate|complete|specify|propos|require|ensure|maintain|support|name|define|outline|detail|summari[sz]e|give|answer|respond|offer|certify|acknowledge)/i;

/**
 * A page header, footer, page number, banner or sheet title that a fast model
 * emitted as a "requirement". Short, asks nothing, directs nothing.
 * ponytail: word-count heuristic; a classifier if real questions start getting dropped.
 */
export function isNoise(text: string): boolean {
  const t = text.trim();
  if (isPageFurniture(t)) return true;
  const words = t.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
  if (words.length >= 8) return false;
  // A short line that is a sentence (ends in . or !) or asks or directs is kept.
  return !/[.!?]$/.test(t) && !DIRECTIVE.test(t);
}

/** A page number, a "Page" line or a confidentiality banner: never a requirement or a heading. Pure. */
function isPageFurniture(text: string): boolean {
  const t = text.trim();
  return !t || /P\s?a\s?g\s?e\b|^proprietary and confidential\b|\bpage \d+ of \d+\b/i.test(t) || /^\d+$/.test(t);
}

/** The items of the lists in a window, one per line as the Word reader writes them ("- x", "3. x"). */
export function listItemKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const line of text.split("\n")) {
    const m = /^\s*(?:-|\d+[.)]|[a-z][.)])\s+(.+)$/i.exec(line);
    if (m) keys.add(sameKey(m[1]));
  }
  return keys;
}

function nextOrdinal(db: Db, rfp_id: string): number {
  const rows = db.select({ ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  return rows.reduce((max, r) => Math.max(max, r.ordinal + 1), 0);
}

function artifactExists(db: Db, rfp_id: string, name: string): boolean {
  return db
    .select({ name: required_artifacts.name })
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .some((r) => normalize(r.name) === normalize(name));
}

/**
 * The wording people replaced on this RFP's questions (`requirement.edited`, src/lib/extract/edit.ts).
 * A re-run that reads the original wording again maps it to the corrected row.
 */
export function replacedWordings(db: Db, rfp_id: string): Array<{ requirement_id: string; requirement_text: string; normalized_requirement: string | null }> {
  const edits = db
    .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.edited")))
    .orderBy(workflow_events.sequence)
    .all();
  // An edit Undo this turn took back replaced nothing.
  return withoutReversed(edits).flatMap((e) => {
    const before = (e.metadata.before ?? {}) as { requirement_text?: string; normalized_requirement?: string | null };
    return e.id && before.requirement_text ? [{ requirement_id: e.id, requirement_text: before.requirement_text, normalized_requirement: before.normalized_requirement ?? null }] : [];
  });
}

/** Required artifacts a person took off the list, by normalized name, so a re-run doesn't add them back. */
function removedArtifactNames(db: Db, rfp_id: string): Set<string> {
  const events = db
    .select({ event_id: workflow_events.event_id, type: workflow_events.event_type, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["required_artifact.removed", "required_artifact.added"])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const removed = new Set<string>();
  // In order, so adding one back by hand after removing it lets extraction see it again. A change Undo this turn took back counts as never made.
  for (const e of withoutReversed(events)) {
    const name = typeof e.metadata.artifact === "string" ? normalize(e.metadata.artifact) : "";
    if (!name) continue;
    if (e.type === "required_artifact.removed") removed.add(name);
    else removed.delete(name);
  }
  return removed;
}

export function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").replace(/[^a-z0-9 ]/g, "").trim();
}

/** "1.01 ", "4.2) ", "A.3: " or "2. " at the start: an outline label, not part of what is asked. A bare "3 " is kept. */
const LEADING_LABEL = /^\s*\(?(?:(?:[A-Za-z]|\d+)(?:\.\d+)+[.):]?|\d+[.)])\s+(?=\S)/;

/** The key two runs agree on: one window writes "1.01 Describe your company", another "Describe your company". Pure. */
export function sameKey(text: string): string {
  return normalize(text.replace(LEADING_LABEL, ""));
}

/** The text without the row's own label in front: the Label column already shows it. Pure. */
export function withoutLabel<T extends string | null>(text: T, label: string | null | undefined): T {
  if (!text || !label) return text;
  const t = text.trimStart();
  const l = label.trim();
  if (!l || !t.startsWith(l)) return text;
  // "1.1 Describe" loses its label; "1.10 Describe" and "1.1.2 Describe" are other labels and stay whole.
  const gap = /^[.):]?\s+(?=\S)/.exec(t.slice(l.length));
  return (gap ? t.slice(l.length + gap[0].length) : text) as T;
}

/** XLSX items only: the sheet layouts that hold the answer columns. */
async function layoutsFor(db: Db, item: ContextItem): Promise<QuestionnaireLayout[]> {
  const isSpreadsheet = item.display_name.toLowerCase().endsWith(".xlsx") || item.locators.some((l) => l.locator_type === "row");
  if (!isSpreadsheet) return [];
  try {
    return await questionnaireLayout(db, item.package_item_id);
  } catch (err) {
    log.warn("extract", "no sheet layout", { file: item.display_name, err });
    return [];
  }
}

/** "Mandatory Requirements row 12" or a source_label of "row 12" -> {sheet, cell: "D12"}. */
function answerSlotFor(req: Decomposed, layouts: QuestionnaireLayout[]): { sheet: string; cell: string } | null {
  if (layouts.length === 0) return null;
  const candidates = [...req.citations.map((c) => c.locator_value), req.source_label ?? ""];
  for (const candidate of candidates) {
    const row = rowNumber(candidate);
    if (row === null) continue;
    const layout = layouts.find((l) => candidate.toLowerCase().includes(l.sheet.toLowerCase())) ?? (layouts.length === 1 ? layouts[0] : null);
    if (!layout || !layout.answer_column_letter) continue;
    if (!layout.question_rows.includes(row)) continue;
    return { sheet: layout.sheet, cell: `${layout.answer_column_letter}${row}` };
  }
  return null;
}

function rowNumber(text: string): number | null {
  const match = /row\s*(\d+)/i.exec(text);
  return match ? Number(match[1]) : null;
}
