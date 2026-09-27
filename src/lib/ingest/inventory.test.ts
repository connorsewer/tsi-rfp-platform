import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { document_chunks, package_items, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask } from "@/lib/ai-gateway/contracts";
import { runInventory } from "./inventory";
import { createStubGateway } from "./stub-gateway";

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Inventory test RFP", issuer_name: "Issuer" }).returning().get();
  return { db, rfp_id: rfp.rfp_id };
}

describe("runInventory", () => {
  it("maps output back by exact filename and never renames original_filename", async () => {
    const { db, rfp_id } = setup();
    const item = db
      .insert(package_items)
      .values({
        rfp_id,
        source_type: "portal_download",
        original_filename: "Pricing Form.pdf",
        normalized_display_name: "Pricing Form",
        captured_by: "tester",
        storage_reference: "unused-in-this-test",
      })
      .returning()
      .get();
    db.insert(document_chunks)
      .values({ package_item_id: item.package_item_id, rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 1", text: "Pricing details go here.", char_count: 24 })
      .run();

    const result = await runInventory(createStubGateway(), db, rfp_id, "c1");

    expect(result.updated).toBe(1);
    expect(result.ignored_filenames).toEqual([]);
    const updated = db.select().from(package_items).where(eq(package_items.package_item_id, item.package_item_id)).get()!;
    expect(updated.document_type).toBe("pricing_form");
    expect(updated.original_filename).toBe("Pricing Form.pdf");
  });

  it("ignores filenames in the model output that don't match any package item", async () => {
    const { db, rfp_id } = setup();
    const item = db
      .insert(package_items)
      .values({
        rfp_id,
        source_type: "portal_download",
        original_filename: "Doc.pdf",
        normalized_display_name: "Doc",
        captured_by: "tester",
        storage_reference: "unused-in-this-test",
      })
      .returning()
      .get();

    const gateway: AiGateway = {
      async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>): Promise<AiRunResult<TOutput>> {
        const output = {
          status: "ok" as const,
          failure: null,
          result: {
            items: [
              {
                original_filename: "Doc.pdf",
                normalized_display_name: "Doc",
                document_type: "solicitation",
                version_status: "current" as const,
                required_for_response: true,
                capture_completeness: "full" as const,
                rationale: "matches a known filename",
              },
              {
                original_filename: "Ghost File Not Uploaded.pdf",
                normalized_display_name: "Ghost",
                document_type: "solicitation",
                version_status: "current" as const,
                required_for_response: true,
                capture_completeness: "full" as const,
                rationale: "the model hallucinated this filename",
              },
            ],
            suspected_missing: [],
          },
        };
        return {
          ai_run_id: "test-run-1",
          output: output as unknown as TOutput,
          provenance: {
            task_id: task.id,
            task_version: task.version,
            provider: "anthropic",
            model_id: "test",
            prompt_hash: "test",
            schema_version: "1.0.0",
            retrieval_snapshot_id: null,
            source_reference_ids: [],
            generated_at: new Date().toISOString(),
            human_confirmed: false,
          },
          usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 },
        };
      },
      async judge() {
        throw new Error("not used in this test");
      },
    };

    const result = await runInventory(gateway, db, rfp_id, "c2");

    expect(result.updated).toBe(1);
    expect(result.ignored_filenames).toEqual(["Ghost File Not Uploaded.pdf"]);
    const updated = db.select().from(package_items).where(eq(package_items.package_item_id, item.package_item_id)).get()!;
    expect(updated.original_filename).toBe("Doc.pdf");
  });

  it("excludes reference items (TSI's own prior response) from the model input", async () => {
    const { db, rfp_id } = setup();
    db.insert(package_items)
      .values({
        rfp_id,
        source_type: "manual_upload",
        original_filename: "TSI Prior Response.pdf",
        normalized_display_name: "TSI Prior Response",
        captured_by: "tester",
        storage_reference: "unused-in-this-test",
        version_status: "reference",
        document_type: "tsi_prior_response",
        required_for_response: false,
      })
      .run();

    const result = await runInventory(createStubGateway(), db, rfp_id, "c3");
    expect(result.updated).toBe(0); // the only item is a reference item and was never sent to the model
    expect(result.ignored_filenames).toEqual([]);
  });

  describe("a file the model calls reference (Jev audit step 5)", () => {
    function referenceGateway(read: number | null): AiGateway {
      return {
        async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>): Promise<AiRunResult<TOutput>> {
          const output = {
            status: "ok" as const,
            failure: null,
            result: {
              items: [{ original_filename: "Exhibit B.pdf", normalized_display_name: "Exhibit B", document_type: "reference", version_status: "reference" as const, required_for_response: false, capture_completeness: "full" as const, rationale: "looks like background" }],
              suspected_missing: [],
            },
          };
          return {
            ai_run_id: "r",
            output: output as unknown as TOutput,
            provenance: { task_id: task.id, task_version: task.version, provider: "anthropic", model_id: "test", prompt_hash: "t", schema_version: "1.0.0", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: new Date().toISOString(), human_confirmed: false },
            usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 },
          };
        },
        async judge() {
          if (read === null) throw new Error("Jev unavailable");
          return { adapter: "typesafe", calibrated: true, answers: [{ kind: "noul", id: "reference", probability: read }], usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 }, ai_run_id: "j" };
        },
      };
    }
    async function statusAfter(read: number | null) {
      const { db, rfp_id } = setup();
      const item = db
        .insert(package_items)
        .values({ rfp_id, source_type: "portal_download", original_filename: "Exhibit B.pdf", normalized_display_name: "Exhibit B", captured_by: "tester", storage_reference: "x" })
        .returning()
        .get();
      await runInventory(referenceGateway(read), db, rfp_id, "c");
      return db.select().from(package_items).where(eq(package_items.package_item_id, item.package_item_id)).get()!.version_status;
    }

    it("leaves it out of extraction only when Jev agrees", async () => {
      expect(await statusAfter(0.95)).toBe("reference");
    });

    it("keeps it in when Jev doesn't agree, or can't read it", async () => {
      expect(await statusAfter(0.3)).toBe("unknown");
      expect(await statusAfter(null)).toBe("unknown");
    });
  });
});
