import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/domain/db";
import { openDb } from "@/lib/domain/db";
import { ai_runs } from "@/lib/domain/schema";
import { SpendCeilingError } from "./contracts";
import { generate } from "./gateway";
import { metadataExtractorTask } from "./tasks/metadata-extractor";
import { TASK_SCHEMA_VERSION } from "./task-schemas";

vi.mock("./providers", () => ({
  resolveModel: vi.fn(() => ({ modelId: "mock-model" })),
}));

const generateObjectMock = vi.fn();
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return { ...actual, generateObject: (...args: unknown[]) => generateObjectMock(...args) };
});

let db: Db;

beforeEach(() => {
  db = openDb(":memory:");
  generateObjectMock.mockReset();
  delete process.env.ANTHROPIC_SPEND_CEILING_USD;
});

const input = { documents: [{ source_object_type: "package_item" as const, source_object_id: "x", text: "solicitation text" }], field_names: [] };

describe("gateway.generate", () => {
  it("throws SpendCeilingError and writes a refused_ceiling row without calling the provider", async () => {
    process.env.ANTHROPIC_SPEND_CEILING_USD = "0.0001";

    await expect(generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "c1" }, db)).rejects.toBeInstanceOf(SpendCeilingError);

    expect(generateObjectMock).not.toHaveBeenCalled();
    const rows = db.select().from(ai_runs).all();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("refused_ceiling");
    expect(rows[0].correlation_id).toBe("c1");
  });

  it("records an ai_runs row with prompt_hash, schema_version, and human_confirmed false in the envelope", async () => {
    generateObjectMock.mockResolvedValue({
      object: { status: "ok", result: { fields: [] }, failure: null },
      usage: { inputTokens: 120, outputTokens: 40 },
    });

    const result = await generate(metadataExtractorTask, input, { rfp_id: null, correlation_id: "c2" }, db);

    expect(result.provenance.human_confirmed).toBe(false);
    expect(result.provenance.schema_version).toBe(TASK_SCHEMA_VERSION);
    expect(result.provenance.prompt_hash).toMatch(/^[0-9a-f]{64}$/);

    const row = db.select().from(ai_runs).where(eq(ai_runs.ai_run_id, result.ai_run_id)).get();
    expect(row).toBeDefined();
    expect(row?.prompt_hash).toBe(result.provenance.prompt_hash);
    expect(row?.schema_version).toBe(TASK_SCHEMA_VERSION);
    expect(row?.status).toBe("ok");
  });
});
