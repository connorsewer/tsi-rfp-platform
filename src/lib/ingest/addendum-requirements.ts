import { randomUUID } from "node:crypto";
import { removedFile } from "@/lib/domain/package-files";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items, requirements, workflow_events } from "@/lib/domain/schema";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { requirementDecomposerTask } from "@/lib/ai-gateway/tasks/requirement-decomposer";
import { buildDocumentContext, contextWindows } from "@/lib/extract/context";
import { isNoise, replacedWordings, sameKey, withoutLabel } from "@/lib/extract/requirements";
import { recordEvent } from "@/lib/export/paths";
import { labelFixer } from "@/lib/rfp/source-label";

/**
 * D-130. An addendum can add a question ("4.12 (new): Describe your
 * after-hours coverage") as well as change one. The check (D-032) found only the questions it
 * names that already exist and the dates it moves, so an added question never reached the
 * list, the drafter or the compliance matrix. Each unchecked addendum is now read once for
 * requirements, in the background with the inventory; what it asks that the RFP doesn't have
 * yet is offered in the check, and a person adds what holds.
 */

export const READ_EVENT = "package_item.addendum_requirements_read";

export interface ProposedRequirement {
  key: string;
  source_label: string | null;
  requirement_text: string;
  kind: "question" | "instruction";
  mandatory_level: string;
  response_type: string;
  category: string;
  character_limit: number | null;
  page_limit: number | null;
  evaluation_weight: number | null;
}

/** What the RFP already has: every wording's key and every label, the ones people replaced included. */
function onFile(db: Db, rfp_id: string): { keys: Set<string>; labels: Set<string> } {
  const rows = db.select({ text: requirements.requirement_text, normalized: requirements.normalized_requirement, label: requirements.source_label }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const keys = new Set<string>();
  for (const r of rows) for (const t of [r.text, r.normalized]) if (t) keys.add(sameKey(t));
  for (const r of replacedWordings(db, rfp_id)) keys.add(sameKey(r.requirement_text));
  // A spreadsheet label read as a number ("4.2" for "4.20") is on file under both spellings.
  const fix = labelFixer(db, rfp_id);
  const labels = new Set(rows.flatMap((r) => (r.label ? [r.label, fix(r.label)] : [])).map((l) => l.trim().toLowerCase()));
  return { keys, labels };
}

const hasRead = (db: Db, package_item_id: string) =>
  !!db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.event_type, READ_EVENT), eq(workflow_events.related_object_id, package_item_id))).get();

/**
 * Reads each unchecked addendum not read yet with the decomposer (one fast call per window) and
 * stores what it asks that the RFP lacks. A label already on file is a change, which the
 * label match reports; boilerplate asks nothing. Returns how many files were read.
 */
export async function readAddendumRequirements(
  db: Db,
  gateway: Pick<AiGateway, "generate">,
  rfp_id: string,
  package_item_ids: string[],
  correlation_id: string,
  /** `again`: a person asked for this file's read (Read this file), so a read already on file doesn't stop it. */
  opts: { again?: boolean } = {},
): Promise<number> {
  let read = 0;
  for (const package_item_id of package_item_ids) {
    if ((!opts.again && hasRead(db, package_item_id)) || chosenFor(db, package_item_id)) continue;
    const context = buildDocumentContext(db, rfp_id, { package_item_ids: [package_item_id] });
    const item = context.items[0];
    if (!item) continue;
    const have = onFile(db, rfp_id);
    const proposals = new Map<string, ProposedRequirement>();
    const ai_run_ids: string[] = [];
    let failed = false;
    for (const window of contextWindows(item)) {
      const run = await gateway.generate(requirementDecomposerTask, { documents: [window.untrusted], package_attested_complete: true }, { rfp_id, correlation_id });
      ai_run_ids.push(run.ai_run_id);
      if (run.output.status !== "ok" || !run.output.result) {
        failed = true;
        continue;
      }
      for (const r of run.output.result.requirements) {
        if (r.kind === "boilerplate" || r.kind === "heading" || isNoise(r.requirement_text)) continue;
        const label = r.source_label?.trim() || null;
        const text = withoutLabel(r.requirement_text, label).trim();
        const key = sameKey(text);
        if (!key || have.keys.has(key) || sameKey(r.normalized_requirement) && have.keys.has(sameKey(r.normalized_requirement)) || (label && have.labels.has(label.toLowerCase())) || proposals.has(key)) continue;
        proposals.set(key, {
          key,
          source_label: label,
          requirement_text: text,
          kind: r.kind,
          mandatory_level: r.mandatory_level,
          response_type: r.response_type,
          category: r.category,
          character_limit: r.character_limit,
          page_limit: r.page_limit,
          evaluation_weight: r.evaluation_weight,
        });
      }
    }
    // A read that failed outright is tried again with the next inventory; a partial one stands.
    if (failed && proposals.size === 0 && ai_run_ids.length) continue;
    recordEvent(db, {
      rfp_id,
      event_type: READ_EVENT,
      actor_type: "system",
      actor_id: "ingest.readAddendumRequirements",
      correlation_id,
      reason: null,
      related_object_type: "package_item",
      related_object_id: package_item_id,
      metadata: { proposals: [...proposals.values()], ai_run_ids },
    });
    read++;
  }
  return read;
}

/**
 * A file a person marked Read or Not read for requirements isn't offered as an addendum's new questions:
 * Read brings its questions in on Read the RFP again, and Not read means none of them.
 */
const chosenFor = (db: Db, package_item_id: string) =>
  db.select({ s: package_items.requirements_source }).from(package_items).where(eq(package_items.package_item_id, package_item_id)).get()?.s != null;

/** What the latest read of one addendum proposes that the RFP still lacks. Stored reads only: no call. */
export function addendumAdditions(db: Db, rfp_id: string, package_item_id: string): ProposedRequirement[] {
  if (chosenFor(db, package_item_id) || removedFile(db, package_item_id)) return [];
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, READ_EVENT), eq(workflow_events.related_object_id, package_item_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const proposals = (ev?.metadata as { proposals?: ProposedRequirement[] } | undefined)?.proposals ?? [];
  if (!proposals.length) return [];
  const have = onFile(db, rfp_id);
  return proposals.filter((p) => !have.keys.has(p.key) && !(p.source_label && have.labels.has(p.source_label.toLowerCase())));
}

/** A person adds what an addendum asks. Each goes on the list as they confirmed it, marked with its file. */
export function addFromAddendum(db: Db, input: { rfp_id: string; package_item_id: string; file: string; keys: string[]; actor_id: string }): number {
  const chosen = addendumAdditions(db, input.rfp_id, input.package_item_id).filter((p) => input.keys.includes(p.key));
  let ordinal = db
    .select({ ordinal: requirements.ordinal })
    .from(requirements)
    .where(eq(requirements.rfp_id, input.rfp_id))
    .all()
    .reduce((max, r) => Math.max(max, r.ordinal + 1), 0);
  for (const p of chosen) {
    const row = db
      .insert(requirements)
      .values({
        rfp_id: input.rfp_id,
        ordinal: ordinal++,
        requirement_text: p.requirement_text,
        normalized_requirement: p.requirement_text,
        category: p.category,
        kind: p.kind,
        mandatory_level: p.mandatory_level as typeof requirements.$inferInsert.mandatory_level,
        response_type: p.response_type as typeof requirements.$inferInsert.response_type,
        character_limit: p.character_limit,
        page_limit: p.page_limit,
        evaluation_weight: p.evaluation_weight,
        source_label: p.source_label,
        // A person ticked it against the file, so it starts confirmed like one they typed.
        status: "confirmed",
      })
      .returning()
      .get();
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "requirement.added",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id: randomUUID(),
      reason: `Added by ${input.file}.`,
      related_object_type: "requirement",
      related_object_id: row.requirement_id,
      metadata: { text: row.requirement_text, label: row.source_label, mandatory_level: row.mandatory_level, kind: row.kind, from_package_item_id: input.package_item_id },
    });
  }
  return chosen.length;
}
