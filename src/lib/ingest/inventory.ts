import { asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { document_chunks, package_items, source_references, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { advisory, readNoul } from "@/lib/ai-gateway/judge-read";
import { policy } from "@/config/policy";
import { packageInventoryAnalyzerTask, type PackageInventoryInput } from "@/lib/ai-gateway/tasks/package-inventory-analyzer";
import { corrections } from "./corrections";

function firstChars(db: Db, package_item_id: string, n: number): string {
  const chunks = db
    .select({ text: document_chunks.text })
    .from(document_chunks)
    .where(eq(document_chunks.package_item_id, package_item_id))
    .orderBy(asc(document_chunks.ordinal))
    .all();
  let out = "";
  for (const c of chunks) {
    out += (out ? "\n" : "") + c.text;
    if (out.length >= n) break;
  }
  return out.slice(0, n);
}

/**
 * Jev audit step 5. The inventory model can call a file "reference", and a reference file is left
 * out of extraction (extract/context.ts). A file dropped by mistake loses its questions and dates
 * without anyone seeing it, so the model's word alone isn't enough: Jev reads the same opening
 * text, and the file is left out only when Jev agrees at or above the policy line. Without a read,
 * the file stays in: reading a file too many costs a little text; missing one costs answers.
 */
export const REFERENCE_QUESTION: JudgeQuestion = {
  kind: "noul",
  id: "reference",
  question:
    "Is this file TSI's own earlier proposal or background reading, rather than part of the buyer's request that TSI must read or answer (instructions, questions, forms, pricing sheets, terms, addenda or attachments)?",
};

async function referenceAgreed(gateway: Pick<AiGateway, "judge">, filename: string, opening: string, opts: { rfp_id: string; correlation_id: string }): Promise<boolean> {
  const p = await advisory(async () => {
    const r = await gateway.judge({ filename, opening_text: opening }, [REFERENCE_QUESTION], { ...opts, cache: true, feature: "file_reference" });
    return r.calibrated ? readNoul(r, "reference") : null;
  });
  return typeof p === "number" && p >= policy.decision.reference_file_accept.value;
}

export interface RunInventoryResult {
  updated: number;
  ignored_filenames: string[];
  suspected_missing: string[];
}

/**
 * WO-ingest step 6. TSI's own prior-response files are loaded with
 * `version_status: "reference"` directly (see demo-load.ts) and are excluded
 * from the model input here — they're TSI's output, not part of the package
 * to classify, and must not be reclassified by the model.
 */
export async function runInventory(gateway: AiGateway, db: Db, rfp_id: string, correlation_id: string): Promise<RunInventoryResult> {
  const items = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
  const candidates = items.filter((i) => i.version_status !== "reference");

  // AI-TASK-002 is defined once, in the gateway's task registry. Excerpts travel as untrusted text.
  const input: PackageInventoryInput = {
    files: candidates.map((i) => ({
      original_filename: i.original_filename ?? i.normalized_display_name,
      size_bytes: i.size_bytes,
      page_count: i.page_count,
      content: { source_object_type: "package_item", source_object_id: i.package_item_id, text: firstChars(db, i.package_item_id, 1500) },
    })),
    portal_captures: [],
  };

  const run = await gateway.generate(packageInventoryAnalyzerTask, input, { rfp_id, correlation_id });
  const { output } = run;

  if (output.status !== "ok" || !output.result) {
    db.insert(workflow_events)
      .values({
        correlation_id,
        rfp_id,
        event_type: "package.inventory_recorded",
        actor_type: "system",
        actor_id: "ingest.runInventory",
        metadata: { status: output.status, reason_code: output.failure?.reason_code ?? null, ai_run_id: run.ai_run_id },
      })
      .run();
    return { updated: 0, ignored_filenames: [], suspected_missing: [] };
  }

  const byFilename = new Map(candidates.map((i) => [i.original_filename, i] as const));
  const corrected = corrections(db, rfp_id);
  const ignored_filenames: string[] = [];
  let updated = 0;

  for (const modelItem of output.result.items) {
    const match = byFilename.get(modelItem.original_filename);
    if (!match) {
      ignored_filenames.push(modelItem.original_filename);
      continue;
    }
    // A field a person corrected keeps their value; the model still sets the rest.
    const kept = corrected.get(match.package_item_id)?.fields;
    let version_status = modelItem.version_status;
    let rationale = modelItem.rationale;
    if (version_status === "reference" && !kept?.has("version_status")) {
      const name = match.original_filename ?? match.normalized_display_name;
      if (!(await referenceAgreed(gateway, name, firstChars(db, match.package_item_id, 1500), { rfp_id, correlation_id }))) {
        version_status = "unknown";
        rationale = `${rationale} Kept in extraction: Jev didn't confirm it is reference only.`;
      }
    }
    db.update(package_items)
      .set({
        ...(kept?.has("document_type") ? {} : { document_type: modelItem.document_type }),
        ...(kept?.has("version_status") ? {} : { version_status }),
        ...(kept?.has("required_for_response") ? {} : { required_for_response: modelItem.required_for_response }),
        capture_completeness: modelItem.capture_completeness,
        ai_run_id: run.ai_run_id,
      })
      .where(eq(package_items.package_item_id, match.package_item_id))
      .run();

    db.insert(source_references)
      .values({
        source_object_type: "package_item",
        source_object_id: match.package_item_id,
        locator_type: "whole_document",
        locator_value: "whole document",
        evidence_text: rationale.slice(0, 600),
        captured_by: "ingest.runInventory",
      })
      .run();
    updated++;
  }

  if (ignored_filenames.length) {
    console.warn(`[ingest] inventory output referenced unknown filenames, ignored: ${ignored_filenames.join(", ")}`);
  }

  db.insert(workflow_events)
    .values({
      correlation_id,
      rfp_id,
      event_type: "package.inventory_recorded",
      actor_type: "system",
      actor_id: "ingest.runInventory",
      metadata: { updated, ignored_filenames, suspected_missing: output.result.suspected_missing, ai_run_id: run.ai_run_id },
    })
    .run();

  return { updated, ignored_filenames, suspected_missing: output.result.suspected_missing };
}
