import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, intake_events, package_items, people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, JudgeResult } from "@/lib/ai-gateway/contracts";
import {
  CLASSIFICATION_UNAVAILABLE,
  classificationFailures,
  classifyIntake,
  convertToRfp,
  createIntakeEvent,
  findDuplicateCandidates,
  normalizeSubject,
  portalDocuments,
  reviewIntake,
  routedOwners,
  stagedFile,
} from "./intake";
import { seedIntakeQueue } from "./seed";
import { addendumTarget, addIntakeToRfp, noticeTarget, noticeText } from "./addenda";
import { classifyInBackground } from "./auto-classify";
import { decisionItem, intakeList, issuerFromSender, routeChoices } from "./intake-view";
import { recordEvent } from "@/lib/domain/events";

/**
 * A stub stands in for the gateway: the Anthropic key has no credit, so a live
 * `generate` would fail. The failing provider is itself a case under test.
 */
function stubGateway(behaviour: "ok" | "decline" | "throw", jev?: JudgeResult["answers"], rfp_title: string | null = null): AiGateway {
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
                rfp_title,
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

  it("routes to a named person and the list says who has it", () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    const person = db.insert(people).values({ name: "Dana Smith", department: "Compliance" }).returning().get();
    expect(routeChoices(db).map((p) => p.name)).toContain("Dana Smith");
    expect(() => reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "routed", reviewed_by: "nikki.parker", routed_to: "nobody" })).toThrow(/no person/);
    reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "routed", reviewed_by: "nikki.parker", routed_to: person.person_id });
    expect(routedOwners(db).get(row.intake_event_id)?.name).toBe("Dana Smith");
    expect(intakeList(db).find((r) => r.id === row.intake_event_id)?.routed_to).toBe("Dana Smith");
    // A later outcome replaces the routing.
    reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "parked", reviewed_by: "nikki.parker", routed_to: person.person_id });
    expect(routedOwners(db).has(row.intake_event_id)).toBe(false);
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

  it("reads the text of the files it moves, so inventory and extraction have something to read (end-to-end run)", async () => {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Questionnaire");
    ws.addRow(["ID", "Question", "Response"]);
    ws.addRow(["1.01", "Describe your collection methodology.", ""]);
    const xlsx = Buffer.from(await wb.xlsx.writeBuffer());
    const row = notice("Collections RFP", "City", "2026-09-01T10:00:00.000Z", [
      { original_filename: "Appendix A.xlsx", buffer: xlsx },
      { original_filename: "notice.txt", buffer: Buffer.from("Bid by October.") },
    ]);
    reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: "nikki.parker", reason: "Fits ARM." });
    const { rfp_id } = await convertToRfp(db, { intake_event_id: row.intake_event_id, converted_by: "nikki.parker", rfp_name: "City RFP", issuer_name: "City", line_of_business: "ARM" });
    const chunks = db.select().from(document_chunks).where(eq(document_chunks.rfp_id, rfp_id)).all();
    expect(chunks.some((c) => c.text.includes("collection methodology"))).toBe(true);
    const items = db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
    expect(items.find((i) => i.original_filename === "Appendix A.xlsx")?.text_extracted_at).toBeTruthy();
    expect(chunks.some((c) => c.text === "Bid by October.")).toBe(true);
  });

  it("keeps the client's short name the person gave at intake (D-219)", async () => {
    const row = notice("FAU ITN", "Florida Atlantic University", "2026-09-01T10:00:00.000Z");
    reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: "nikki.parker", reason: "Fits ARM." });
    const { rfp_id } = await convertToRfp(db, { intake_event_id: row.intake_event_id, converted_by: "nikki.parker", rfp_name: "FAU ITN", issuer_name: "Florida Atlantic University", client_short_name: "FAU", line_of_business: "ARM" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.client_short_name).toBe("FAU");
  });

  it("carries the read's RFP type onto the new RFP", async () => {
    const row = notice("Sources sought: collections", "City", "2026-09-01T10:00:00.000Z");
    recordEvent(db, { correlation_id: "c", intake_event_id: row.intake_event_id, event_type: "intake_event.classified", actor_type: "system", actor_id: "intake.classifyIntake", metadata: { rfx_type: "sources_sought" } });
    reviewIntake(db, { intake_event_id: row.intake_event_id, review_outcome: "converted_to_rfp_opportunity", reviewed_by: "nikki.parker", reason: "Fits ARM." });
    const { rfp_id } = await convertToRfp(db, { intake_event_id: row.intake_event_id, converted_by: "nikki.parker", rfp_name: "City", issuer_name: "City", line_of_business: "ARM" });
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.rfx_type).toBe("sources_sought");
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

  it("prefills the convert name with the bid's own title, else the subject (D-149)", async () => {
    const row = notice("West Virginia Department of Health Facilities", "SGI", "2026-09-01T10:00:00.000Z");
    const result = await classifyIntake(db, stubGateway("ok", undefined, "  Claims Coding, Billing and Collection Services "), row.intake_event_id, "corr-t");
    if (result.status !== "ok") throw new Error(result.status);
    expect(decisionItem(db, result.row, false).convert.rfp_name).toBe("Claims Coding, Billing and Collection Services");
    const plain = notice("Collections RFP", "SGI", "2026-09-02T10:00:00.000Z");
    const r2 = await classifyIntake(db, stubGateway("ok"), plain.intake_event_id, "corr-u");
    if (r2.status !== "ok") throw new Error(r2.status);
    expect(decisionItem(db, r2.row, false).convert.rfp_name).toBe("Collections RFP");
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

  it("takes the labels the fact checker is sure of and keeps the written reason (D-035)", async () => {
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
    // The Convert form still prefills the line the reads named beside the Canada read.
    expect(decisionItem(db, result.row, false)).toMatchObject({ suggestedLob: "TSI_CANADA", lineBeside: "ARM" });
  });

  it("sends a notice to an owner when the fact checker reads it as work TSI does not do", async () => {
    const row = notice("Roof replacement bid", "County", "2026-09-01T10:00:00.000Z");
    const jev: JudgeResult["answers"] = [{ kind: "choice", id: "fit", choice: "obvious_non_fit", probabilities: { obvious_non_fit: 0.99 } }];
    const result = await classifyIntake(db, stubGateway("ok", jev), row.intake_event_id, "corr-5");
    if (result.status !== "ok") throw new Error(result.status);
    expect(result.row.classification).toBe("needs_owner_review");
    expect(result.row.recommended_action).toBe("route");
    expect(result.row.recommendation_rationale).toMatch(/The fact checker reads this as work TSI does not do \(0\.99\)/);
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

describe("classificationFailures", () => {
  it("clears once a later read succeeds", async () => {
    const row = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    await classifyIntake(db, stubGateway("throw"), row.intake_event_id, "corr-f1");
    expect(classificationFailures(db).has(row.intake_event_id)).toBe(true);
    await classifyIntake(db, stubGateway("ok"), row.intake_event_id, "corr-f2");
    expect(classificationFailures(db).has(row.intake_event_id)).toBe(false);
  });
});

describe("classifyInBackground", () => {
  it("reads new items without being awaited and leaves decided ones alone", async () => {
    const fresh = notice("Collections RFP", "SGI", "2026-09-01T10:00:00.000Z");
    const decided = notice("Old RFP", "Other", "2026-09-01T10:00:00.000Z");
    reviewIntake(db, { intake_event_id: decided.intake_event_id, review_outcome: "parked", reviewed_by: "nikki.parker" });
    await new Promise<void>((resolve) => classifyInBackground(db, stubGateway("ok"), [fresh.intake_event_id, decided.intake_event_id], resolve));
    const read = (id: string) => db.select().from(intake_events).where(eq(intake_events.intake_event_id, id)).get()!;
    expect(read(fresh.intake_event_id).classification).toBe("potential_fit");
    expect(read(fresh.intake_event_id).review_outcome).toBeNull();
    expect(read(decided.intake_event_id).classification).toBe("unclassified");
  });
});

describe("addenda", () => {
  function unity() {
    return db.insert(rfp_opportunities).values({ rfp_name: "Unity Health Primary & Secondary Bad Debt RFP", issuer_name: "Unity Health Toronto", line_of_business: "ARM", solicitation_number: "UHT-2026-044" }).returning().get();
  }

  it("names the RFP an addendum is for, and leaves ordinary notices alone", () => {
    const rfp = unity();
    const addendum = notice("Addendum 1 - Bad Debt RFP", "Unity Health", "2026-09-10T10:00:00.000Z");
    expect(addendumTarget(db, addendum)).toMatchObject({ rfp_id: rfp.rfp_id });
    const byNumber = notice("Amendment to UHT-2026-044", "Procurement desk", "2026-09-10T10:00:00.000Z");
    expect(addendumTarget(db, byNumber)).toMatchObject({ rfp_id: rfp.rfp_id, why: expect.stringContaining("UHT-2026-044") });
    expect(addendumTarget(db, notice("New Bad Debt RFP", "Unity Health", "2026-09-10T10:00:00.000Z"))).toBeNull();
    expect(addendumTarget(db, notice("Addendum 3", "Someone Else", "2026-09-10T10:00:00.000Z"))).toBeNull();
  });

  it("moves the files into that RFP's package and records who did it", async () => {
    const rfp = unity();
    const row = notice("Addendum 1 - Bad Debt RFP", "Unity Health", "2026-09-10T10:00:00.000Z", [{ original_filename: "Addendum 1.txt", buffer: Buffer.from("Questions close Friday.") }]);
    const result = await addIntakeToRfp(db, { intake_event_id: row.intake_event_id, rfp_id: rfp.rfp_id, added_by: "nikki.parker" });
    expect(result).toEqual({ rfp_id: rfp.rfp_id, files: 1 });
    const after = db.select().from(intake_events).where(eq(intake_events.intake_event_id, row.intake_event_id)).get()!;
    expect(after).toMatchObject({ state: "added_to_rfp", review_outcome: "added_to_rfp", converted_rfp_id: rfp.rfp_id, reviewed_by: "nikki.parker" });
    expect(db.select().from(package_items).where(eq(package_items.rfp_id, rfp.rfp_id)).all().map((p) => p.original_filename)).toEqual(["Addendum 1.txt"]);
    expect(db.select().from(workflow_events).all().map((e) => e.event_type)).toContain("intake_event.added_to_rfp");
    await expect(addIntakeToRfp(db, { intake_event_id: row.intake_event_id, rfp_id: rfp.rfp_id, added_by: "nikki.parker" })).rejects.toThrow(/already/);
  });
});

describe("award notices (D-126)", () => {
  const unity = (lifecycle_state: "awaiting_outcome" | "drafting") =>
    db.insert(rfp_opportunities).values({ rfp_name: "Unity Health Primary & Secondary Bad Debt RFP", issuer_name: "Unity Health Toronto", line_of_business: "ARM", solicitation_number: "UHT-2026-044", lifecycle_state }).returning().get();

  it("names the RFP waiting on its result that a notice is for, and nothing else", () => {
    const rfp = unity("awaiting_outcome");
    expect(noticeTarget(db, notice("Notice of Award - UHT-2026-044", "Procurement desk", "2026-10-10T10:00:00.000Z"))).toMatchObject({ rfp_id: rfp.rfp_id });
    expect(noticeTarget(db, notice("Bad Debt RFP: unsuccessful proponent letter", "Unity Health", "2026-10-10T10:00:00.000Z"))).toMatchObject({ rfp_id: rfp.rfp_id });
    // An addendum is an addendum; an ordinary item is not a notice.
    expect(noticeTarget(db, notice("Addendum 2 - Bad Debt RFP", "Unity Health", "2026-10-10T10:00:00.000Z"))).toBeNull();
    expect(noticeTarget(db, notice("New Bad Debt RFP", "Unity Health", "2026-10-10T10:00:00.000Z"))).toBeNull();
  });

  it("goes by the fact checker's read of the notice's kind when the fact checker was sure, and the word lists otherwise", () => {
    const rfp = unity("awaiting_outcome");
    const judged = (subject: string, label: string, probability: number) => {
      const row = notice(subject, "Unity Health", "2026-10-10T10:00:00.000Z");
      recordEvent(db, { correlation_id: "c", intake_event_id: row.intake_event_id, event_type: "intake_event.classified", actor_type: "system", actor_id: "intake.classifyIntake", metadata: { jev_read: { notice_kind: { label, probability } } } });
      return row;
    };
    // "Successful proposer" isn't in the word list; Jev reads it as the decision.
    expect(noticeTarget(db, judged("Bad Debt RFP: you are the successful proposer", "award_notice", 0.99))).toMatchObject({ rfp_id: rfp.rfp_id });
    expect(noticeTarget(db, notice("Bad Debt RFP: you are the successful proposer", "Unity Health", "2026-10-10T10:00:00.000Z"))).toBeNull();
    // A new RFP that mentions Q&A is new work, not an addendum.
    db.update(rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(rfp_opportunities.rfp_id, rfp.rfp_id)).run();
    expect(addendumTarget(db, judged("Bad Debt RFP: Q&A session October 8", "new_request", 0.98))).toBeNull();
    expect(addendumTarget(db, notice("Bad Debt RFP: Q&A session October 8", "Unity Health", "2026-10-10T10:00:00.000Z"))).toMatchObject({ rfp_id: rfp.rfp_id });
    // Unsure: the word list decides.
    expect(addendumTarget(db, judged("Bad Debt RFP: Q&A session October 8", "new_request", 0.5))).toMatchObject({ rfp_id: rfp.rfp_id });
  });

  it("leaves RFPs still being written alone", () => {
    unity("drafting");
    expect(noticeTarget(db, notice("Notice of Award - UHT-2026-044", "Procurement desk", "2026-10-10T10:00:00.000Z"))).toBeNull();
  });

  it("hands Debrief the notice's words, before and after it is filed on the RFP", async () => {
    const rfp = unity("awaiting_outcome");
    const row = notice("Notice of Award - UHT-2026-044", "Procurement desk", "2026-10-10T10:00:00.000Z", [{ original_filename: "award.txt", buffer: Buffer.from("The contract has been awarded to Acme Recovery Ltd.") }]);
    expect(noticeText(db, row.intake_event_id, rfp.rfp_id)).toContain("awarded to Acme Recovery");
    expect(noticeText(db, row.intake_event_id, "another-rfp")).toBeNull();
    await addIntakeToRfp(db, { intake_event_id: row.intake_event_id, rfp_id: rfp.rfp_id, added_by: "nikki.parker" });
    expect(noticeText(db, row.intake_event_id, rfp.rfp_id)).toContain("Notice of Award");
  });
});

describe("groundCitations (end-to-end run, 2026-09-24)", () => {
  it("marks a paraphrase as not verbatim and strips the model's own quote marks", async () => {
    const { groundCitations } = await import("./intake");
    const body = "Subject: RFP-2026-117 Accounts Receivable Collection Services\n\nThe City seeks collection services for delinquent utility and parking accounts receivable.";
    const out = groundCitations(body, [
      { evidence_text: "“Accounts Receivable Collection Services”", locator_value: "subject" },
      { evidence_text: "New opportunity: Collections RFP", locator_value: "subject" },
      { evidence_text: "collection services for delinquent   utility", locator_value: "1" },
      { evidence_text: null, locator_value: "2" },
    ]);
    expect(out.map((c) => [c.evidence_text, c.verbatim])).toEqual([
      ["Accounts Receivable Collection Services", true],
      ["New opportunity: Collections RFP", false],
      ["collection services for delinquent   utility", true],
      [null, undefined],
    ]);
  });

  it("reads a quote that skips words with an ellipsis as verbatim, and drops one that cites another intake", async () => {
    const { groundCitations } = await import("./intake");
    const body = "The City of Maple Ridge (the City) invites proposals from qualified agencies to provide collection services for delinquent utility and parking accounts receivable.";
    const out = groundCitations(
      body,
      [
        { evidence_text: "The City ... invites proposals from qualified agencies to provide collection services for delinquent utility and parking accounts receivable.", source_object_id: "me" },
        { evidence_text: "The City ... invites tenders", source_object_id: "me" },
        { evidence_text: "invites proposals", source_object_id: "someone-else" },
      ],
      "me",
    );
    expect(out.map((c) => c.verbatim)).toEqual([true, false]);
  });
});

describe("issuerFromSender", () => {
  it("drops the buyer's office from the sender, keeps everything else", () => {
    expect(issuerFromSender("Purchasing, City of Maple Ridge")).toBe("City of Maple Ridge");
    expect(issuerFromSender("Procurement Office - Unity Health")).toBe("Unity Health");
    expect(issuerFromSender("City of Winnipeg")).toBe("City of Winnipeg");
    expect(issuerFromSender("Smith, Jane")).toBe("Smith, Jane");
    expect(issuerFromSender("")).toBe("");
  });
});

describe("files before converting (Nikki, 2026-10-06)", () => {
  it("finds a staged file by checksum and nothing else", () => {
    const row = notice("RFP 41 collections", "Regina", "2026-10-01T12:00:00Z", [{ original_filename: "RFP-41.pdf", buffer: Buffer.from("%PDF-1.4 hello") }]);
    const sum = crypto.createHash("sha256").update("%PDF-1.4 hello").digest("hex");
    const file = stagedFile(db, row.intake_event_id, sum);
    expect(file?.original_filename).toBe("RFP-41.pdf");
    expect(fs.readFileSync(file!.abs, "utf8")).toBe("%PDF-1.4 hello");
    expect(stagedFile(db, row.intake_event_id, "0".repeat(64))).toBeNull();
    // Another item's id never reaches this item's file.
    const other = notice("Something else", "Denver", "2026-10-01T12:00:00Z");
    expect(stagedFile(db, other.intake_event_id, sum)).toBeNull();
  });

  it("refuses a recorded path outside the stage directory", () => {
    const row = notice("RFP 42", "Regina", "2026-10-01T12:00:00Z", [{ original_filename: "a.txt", buffer: Buffer.from("a") }]);
    const ev = db.select().from(workflow_events).where(and(eq(workflow_events.intake_event_id, row.intake_event_id), eq(workflow_events.event_type, "intake_event.created"))).get()!;
    const meta = ev.metadata as { files: Array<{ path: string; checksum: string }> };
    meta.files[0].path = path.join(os.tmpdir(), "elsewhere.txt");
    fs.writeFileSync(meta.files[0].path, "x");
    // A row edited by hand, outside the app: the append-only trigger has to be gone for that.
    db.run(sql`drop trigger workflow_events_no_update`);
    db.update(workflow_events).set({ metadata: meta }).where(eq(workflow_events.sequence, ev.sequence)).run();
    expect(stagedFile(db, row.intake_event_id, meta.files[0].checksum)).toBeNull();
  });

  it("labels a portal's documents by file name, else by number, and drops keys and bad links", () => {
    const docs = portalDocuments({
      documents: [
        "https://canadabuys.canada.ca/sites/default/files/webform/tender_notice/1/Statement%20of%20Work.pdf",
        "https://sam.gov/api/prod/opps/v3/opportunities/resources/files/abc/download?api_key=SECRET&token=",
        "javascript:alert(1)",
        "not a url",
      ],
    } as never);
    expect(docs.map((d) => d.label)).toEqual(["Statement of Work.pdf", "Document 2"]);
    expect(docs[1].url).not.toContain("SECRET");
    expect(portalDocuments(null)).toEqual([]);
  });
});
