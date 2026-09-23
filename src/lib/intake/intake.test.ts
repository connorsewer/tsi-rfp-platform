import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { intake_events, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, JudgeResult } from "@/lib/ai-gateway/contracts";
import {
  CLASSIFICATION_UNAVAILABLE,
  classificationFailures,
  classifyIntake,
  convertToRfp,
  createIntakeEvent,
  findDuplicateCandidates,
  normalizeSubject,
  reviewIntake,
} from "./intake";
import { seedIntakeQueue } from "./seed";

/**
 * A stub stands in for the gateway: the Anthropic key has no credit, so a live
 * `generate` would fail. The failing provider is itself a case under test.
 */
function stubGateway(behaviour: "ok" | "decline" | "throw", jev?: JudgeResult["answers"]): AiGateway {
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>): Promise<AiRunResult<TOutput>> {
      if (behaviour === "throw") throw new Error("401 insufficient credit balance");
      const result =
        behaviour === "decline"
          ? { status: "cannot_complete_safely", result: null, failure: { reason_code: "missing_source", summary: "Nothing to read.", missing_inputs: ["body"], required_human_action: "Attach the notice." } }
          : {
              status: "ok",
              failure: null,
              result: {
                classification: "potential_fit",
                recommended_action: "download_package",
                recommended_line_of_business: "ARM",
                rfx_type: "rfp",
                urgency: "normal",
                recommendation_confidence: 0.82,
                recommendation_rationale: "A public collections solicitation with a named buyer.",
                human_review_required: false,
                duplicate_candidate_note: null,
                citations: [],
              },
            };
      return {
        ai_run_id: `stub-${task.id}`,
        output: result as unknown as TOutput,
        provenance: {
          task_id: task.id,
          task_version: task.version,
          provider: "anthropic",
          model_id: "stub",
          prompt_hash: "stub",
          schema_version: "1.0.0",
          retrieval_snapshot_id: null,
          source_reference_ids: [],
          generated_at: new Date().toISOString(),
          human_confirmed: false,
        },
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 },
      } as AiRunResult<TOutput>;
    },
    async judge(): Promise<JudgeResult> {
      if (!jev) throw new Error("not used");
      return { adapter: "typesafe", calibrated: true, answers: jev, usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 }, ai_run_id: "stub-jev" };
    },
  };
}

let db: Db;
beforeEach(() => {
  // Staged uploads go to a throwaway directory, not the repo's data/ folder.
  process.env.INTAKE_STAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "intake-stage-"));
  db = openDb(":memory:");
});

const notice = (subject: string, sender: string, received: string, files?: { original_filename: string; buffer: Buffer }[]) =>
  createIntakeEvent(db, {
    source_channel: "shared_mailbox",
    subject,
    sender: { name: sender, email: `p@${sender.replace(/\W+/g, "").toLowerCase()}.example.com` },
    received_datetime: received,
    files,
  });

describe("findDuplicateCandidates", () => {
  it("matches the same normalized subject through a reply prefix", () => {
    const first = notice("RFP 26-26 Collections Services – notice", "SGI", "2026-09-01T10:00:00.000Z");
    const second = notice("RE: RFP 26-26 Collections Services — Notice", "Someone Else", "2026-09-02T10:00:00.000Z");
    const found = findDuplicateCandidates(db, second.intake_event_id);
    expect(found.map((f) => [f.intake_event_id, f.reason])).toEqual([[first.intake_event_id, "same_subject"]]);
    const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, second.intake_event_id)).get();
    expect(row?.duplicate_of_intake_event_id).toBe(first.intake_event_id);
    expect(row?.classification).toBe("duplicate_candidate");
  });

  it("matches the same issuer inside 30 days and not outside it", () => {
    const first = notice("Bad debt RFP phase one", "Unity Health", "2026-08-01T10:00:00.000Z");
    const inside = notice("Bad debt RFP phase two", "Unity Health", "2026-08-20T10:00:00.000Z");
    expect(findDuplicateCandidates(db, inside.intake_event_id)).toEqual([
      expect.objectContaining({ intake_event_id: first.intake_event_id, reason: "same_issuer_within_30_days" }),
    ]);
    const outside = notice("Bad debt RFP phase three", "Unity Health", "2026-11-01T10:00:00.000Z");
    expect(findDuplicateCandidates(db, outside.intake_event_id)).toEqual([]);
  });

  it("matches an identical file checksum under a different subject and sender", () => {
    const buffer = Buffer.from("Solicitation body, byte for byte.\n");
    const first = notice("Original notice", "Denver Health", "2026-09-01T10:00:00.000Z", [{ original_filename: "notice.txt", buffer }]);
    const second = notice("Completely different words", "An Aggregator", "2026-09-03T10:00:00.000Z", [{ original_filename: "copy.txt", buffer }]);
    expect(findDuplicateCandidates(db, second.intake_event_id)).toEqual([
      expect.objectContaining({ intake_event_id: first.intake_event_id, reason: "same_file_checksum" }),
    ]);
  });

  it("never flags the original as a duplicate of its own later resend", () => {
    const first = notice("RFP 26-26 Collections Services – notice", "SGI", "2026-09-01T10:00:00.000Z");
    notice("RE: RFP 26-26 Collections Services — Notice", "SGI", "2026-09-02T10:00:00.000Z");
    expect(findDuplicateCandidates(db, first.intake_event_id)).toEqual([]);
    const row = db.select().from(intake_events).where(eq(intake_events.intake_event_id, first.intake_event_id)).get();
    expect(row?.duplicate_of_intake_event_id).toBeNull();
    expect(row?.classification).toBe("unclassified");
  });

  it("finds nothing for an unrelated item and leaves its classification alone", () => {
    notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    const other = notice("Free webinar on receivables", "Receivables Weekly", "2026-09-02T10:00:00.000Z");
    expect(findDuplicateCandidates(db, other.intake_event_id)).toEqual([]);
    expect(db.select().from(intake_events).where(eq(intake_events.intake_event_id, other.intake_event_id)).get()?.classification).toBe("unclassified");
  });

  it("normalizes subjects the way a human would read them", () => {
    expect(normalizeSubject("Fwd: RE: RFP 26-26  Collections!")).toBe("rfp 26 26 collections");
    expect(normalizeSubject(null)).toBe("");
  });
});

describe("reviewIntake", () => {
  it("is the only writer of review_outcome and records the actor", () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    expect(row.review_outcome).toBeNull();
    const reviewed = reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "routed", reviewed_by: "nikki.parker", reason: "Routed to the ARM owner." });
    expect(reviewed.review_outcome).toBe("routed");
    expect(reviewed.reviewed_by).toBe("nikki.parker");
    expect(reviewed.state).toBe("routed");

    const event = db
      .select()
      .from(workflow_events)
      .where(and(eq(workflow_events.intake_event_id, row.intake_event_id), eq(workflow_events.event_type, "intake_event.reviewed")))
      .get();
    expect(event?.actor_id).toBe("nikki.parker");
    expect(event?.reason).toBe("Routed to the ARM owner.");
  });

  it("refuses to close without a reason and closes with one", () => {
    const row = notice("Free webinar", "Receivables Weekly", "2026-09-01T10:00:00.000Z");
    expect(() => reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "deleted_untracked", reviewed_by: "nikki.parker" })).toThrow(/close_reason_present/);
    expect(() => reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "passed_before_zoho", reviewed_by: "nikki.parker", reason: "   " })).toThrow(/close_reason_present/);
    const closed = reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "deleted_untracked", reviewed_by: "nikki.parker", reason: "Marketing newsletter, not a solicitation." });
    expect(closed.state).toBe("closed_pre_zoho");
  });
});

describe("convertToRfp", () => {
  it("creates the RFP, moves the files, and writes both events", async () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z", [{ original_filename: "notice.txt", buffer: Buffer.from("Bid by October.") }]);
    reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: "nikki.parker", reason: "Fits ARM and the timeline works." });
    const { rfp_id, package_item_ids } = await convertToRfp(db, {
      intake_event_id: row.intake_event_id,
      converted_by: "nikki.parker",
      rfp_name: "SGI RFP 26-26 Collections Services",
      issuer_name: "Saskatchewan Government Insurance",
      line_of_business: "TSI_CANADA",
    });

    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
    expect(rfp?.rfp_name).toBe("SGI RFP 26-26 Collections Services");
    expect(rfp?.intake_event_id).toBe(row.intake_event_id);
    expect(package_item_ids).toHaveLength(1);

    const after = db.select().from(intake_events).where(eq(intake_events.intake_event_id, row.intake_event_id)).get();
    expect(after?.state).toBe("converted_to_rfp");
    expect(after?.converted_rfp_id).toBe(rfp_id);

    const types = db.select().from(workflow_events).all().map((e) => e.event_type);
    expect(types).toContain("intake_event.converted");
    expect(types).toContain("rfp.created");
  });

  it("refuses to convert until reviewIntake has recorded the outcome", async () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    await expect(
      convertToRfp(db, { intake_event_id: row.intake_event_id, converted_by: "nikki.parker", rfp_name: "X", issuer_name: "Y", line_of_business: "ARM" }),
    ).rejects.toThrow(/reviewIntake/);
    expect(db.select().from(rfp_opportunities).all()).toHaveLength(0);
  });
});

describe("classifyIntake", () => {
  it("writes the classification, forces human review, and logs the event", async () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    const result = await classifyIntake(db, stubGateway("ok"), row.intake_event_id, "corr-1");
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.row.state).toBe("classified");
    expect(result.row.classification).toBe("potential_fit");
    expect(result.row.recommendation_confidence).toBeCloseTo(0.82);
    // The model said false; the app does not accept that.
    expect(result.row.human_review_required).toBe(true);
  });

  it("surfaces a provider failure as a reviewable state and keeps the row manual", async () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    const result = await classifyIntake(db, stubGateway("throw"), row.intake_event_id, "corr-2");
    expect(result.status).toBe("unavailable");
    expect(result.row.state).toBe("received");
    expect(result.row.classification).toBe("unclassified");
    expect(classificationFailures(db).get(row.intake_event_id)).toMatch(/insufficient credit/);
    const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "intake_event.classified")).get();
    expect(event?.reason).toBe(CLASSIFICATION_UNAVAILABLE);
    // The manual path is still open.
    expect(reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "routed", reviewed_by: "nikki.parker" }).review_outcome).toBe("routed");
  });

  it("marks a declined classification for owner review", async () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    const result = await classifyIntake(db, stubGateway("decline"), row.intake_event_id, "corr-3");
    expect(result.status).toBe("cannot_complete_safely");
    expect(result.row.classification).toBe("needs_owner_review");
    expect(result.row.recommended_action).toBe("urgent_review");
  });

  it("takes the labels Jev is sure of and keeps the written reason (D-035)", async () => {
    const row = notice("Collections RFP", "City of Winnipeg", "2026-09-01T10:00:00.000Z");
    const jev: JudgeResult["answers"] = [
      { kind: "choice", id: "fit", choice: "potential_fit", probabilities: { potential_fit: 0.97 } },
      { kind: "choice", id: "lob", choice: "ARM", probabilities: { ARM: 0.95 } },
      { kind: "noul", id: "canada", probability: 0.98 },
      { kind: "choice", id: "rfx", choice: "rfp", probabilities: { rfp: 1 } },
      { kind: "choice", id: "urgency", choice: "high", probabilities: { high: 0.99 } },
    ];
    const result = await classifyIntake(db, stubGateway("ok", jev), row.intake_event_id, "corr-4");
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.row.classification).toBe("potential_fit");
    expect(result.row.recommended_line_of_business).toBe("TSI_CANADA");
    expect(result.row.recommendation_confidence).toBeCloseTo(0.97);
    expect(result.row.recommendation_rationale).toBe("A public collections solicitation with a named buyer.");
    const event = db.select().from(workflow_events).where(eq(workflow_events.event_type, "intake_event.classified")).get()!;
    expect(event.metadata).toMatchObject({ urgency: "high", written_read: { recommended_line_of_business: "ARM" } });
  });

  it("sends a notice to an owner when Jev reads it as work TSI does not do", async () => {
    const row = notice("Roof replacement bid", "County", "2026-09-01T10:00:00.000Z");
    const jev: JudgeResult["answers"] = [{ kind: "choice", id: "fit", choice: "obvious_non_fit", probabilities: { obvious_non_fit: 0.99 } }];
    const result = await classifyIntake(db, stubGateway("ok", jev), row.intake_event_id, "corr-5");
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.row.classification).toBe("needs_owner_review");
    expect(result.row.recommended_action).toBe("route");
    expect(result.row.recommendation_rationale).toMatch(/Jev reads this as work TSI does not do \(0\.99\)/);
    // Labels Jev gave no read for stay with the written read.
    expect(result.row.recommended_line_of_business).toBe("ARM");
  });
});

describe("seedIntakeQueue", () => {
  it("seeds a mix once and stays idempotent", () => {
    const first = seedIntakeQueue(db);
    expect(first).toHaveLength(5);
    const second = seedIntakeQueue(db);
    expect(second.map((r) => r.intake_event_id)).toEqual(first.map((r) => r.intake_event_id));
    expect(db.select().from(intake_events).all()).toHaveLength(5);
  });

  it("includes a resend the duplicate check finds", () => {
    const rows = seedIntakeQueue(db);
    const resend = rows.find((r) => r.subject_line?.startsWith("RE: "));
    expect(resend).toBeDefined();
    expect(findDuplicateCandidates(db, resend!.intake_event_id).map((f) => f.reason)).toContain("same_subject");
  });
});
