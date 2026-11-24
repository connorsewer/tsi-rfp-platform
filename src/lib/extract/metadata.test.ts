import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { document_chunks, extracted_fields, package_items, portal_checklists, rfp_opportunities, source_references, workflow_events, zoho_rfp_records } from "@/lib/domain/schema";
import { extractMetadata, isoOrNull } from "./metadata";
import { recordEvent } from "@/lib/domain/events";
import { confirmField, markNotStated } from "./confirm";
import { createExtractStubGateway } from "./stub-gateway";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { fieldClaim } from "./field-check";

function setup(opts: { issuer_name?: string } = {}) {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "Metadata test", issuer_name: opts.issuer_name ?? "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  const item = db
    .insert(package_items)
    .values({
      rfp_id: rfp.rfp_id,
      source_type: "portal_download",
      original_filename: "Solicitation.pdf",
      normalized_display_name: "Solicitation",
      captured_by: "tester",
      storage_reference: "unused",
      document_type: "solicitation",
    })
    .returning()
    .get();
  db.insert(document_chunks)
    .values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "page 3", text: "Closing date 14 October 2026.", char_count: 29 })
    .run();
  return { db, rfp_id: rfp.rfp_id, package_item_id: item.package_item_id };
}

function cite(package_item_id: string, locator_value: string, evidence: string) {
  return { source_object_type: "package_item" as const, source_object_id: package_item_id, locator_type: "page" as const, locator_value, evidence_text: evidence };
}

function field(overrides: Record<string, unknown>) {
  return {
    field_name: "submission_deadline",
    extracted_value: null,
    normalized_value: null,
    confidence: 0.9,
    status: "found",
    citations: [],
    notes: null,
    ...overrides,
  };
}

function scripted(db: Db, fields: unknown[], judge?: (state: Record<string, unknown>) => Record<string, number>) {
  return createExtractStubGateway({
    outputs: { "AI-TASK-003": { status: "ok", failure: null, result: { fields } } },
    cost_usd: 0.0123,
    judge: judge
      ? async (state, questions): Promise<JudgeResult> => {
          const probabilities = judge(state);
          const pick = Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0][0];
          return {
            adapter: "typesafe",
            calibrated: true,
            answers: questions.map((q) => ({ kind: "choice" as const, id: q.id, choice: pick, probabilities })),
            usage: { input_tokens: 1, output_tokens: 1, cost_usd: null, latency_ms: 1 },
            ai_run_id: "stub-judge",
          };
        }
      : undefined,
  });
}

describe("extractMetadata", () => {
  it("keeps every citation on a conflicting field and never copies it to the RFP row", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(db, [
      field({
        field_name: "submission_deadline",
        extracted_value: "14 October 2026 at 14:00",
        normalized_value: "2026-10-14T14:00:00-06:00",
        status: "conflicting",
        confidence: 0.95,
        citations: [cite(package_item_id, "page 3", "Closing date 14 October 2026"), cite(package_item_id, "page 41", "Addendum 2: closing date 21 October 2026")],
        notes: "Body and addendum disagree.",
      }),
    ]);

    const result = await extractMetadata(db, gateway, rfp_id, "c1");

    expect(result.status).toBe("ok");
    expect(result.conflicting).toBe(1);
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;
    expect(row.status).toBe("conflicting");
    expect(row.source_reference_ids).toHaveLength(2);
    const refs = db.select().from(source_references).all();
    expect(refs.map((r) => r.locator_value).sort()).toEqual(["page 3", "page 41"]);
    expect(refs.every((r) => r.captured_by === "extract.metadata")).toBe(true);
    // A conflicting deadline stays visible and unapplied (WO-004 acceptance).
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(rfp.submission_deadline).toBeNull();
    expect(result.copied_to_rfp).toEqual([]);
  });

  it("copies to the RFP row only when status is found and Jev's read-back is at least 0.8", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const supports = (claim: string) => (claim.includes("RFP-26-26") ? 0.79 : claim.includes("Regina") ? 0.9 : 0.8);
    const gateway = scripted(
      db,
      [
        field({ field_name: "submission_deadline", normalized_value: "2026-10-14T20:00:00Z", status: "found", confidence: 0.95, citations: [cite(package_item_id, "page 3", "Closing 14 October")] }),
        field({ field_name: "submission_timezone", normalized_value: "America/Regina", status: "found", confidence: 0.95, citations: [cite(package_item_id, "page 3", "Regina time")] }),
        field({ field_name: "solicitation_number", normalized_value: "RFP-26-26", status: "found", confidence: 0.95, citations: [cite(package_item_id, "page 3", "RFP-26-26")] }),
      ],
      (state) => {
        const p = supports(String(state.claim));
        return { supports: p, contradicts: 0, says_nothing: 1 - p };
      },
    );

    await extractMetadata(db, gateway, rfp_id, "c1");

    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(rfp.submission_deadline).toBe("2026-10-14T20:00:00.000Z");
    expect(rfp.submission_timezone).toBe("America/Regina");
    expect(rfp.solicitation_number).toBeNull(); // 0.79 is below the bar
  });

  it("never copies onto the RFP without a Jev read, however sure the extractor is", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(db, [field({ field_name: "submission_deadline", normalized_value: "2026-10-14T20:00:00Z", status: "found", confidence: 0.99, citations: [cite(package_item_id, "page 3", "Closing 14 October")] })]);
    const result = await extractMetadata(db, gateway, rfp_id, "c1");
    expect(result.copied_to_rfp).toEqual([]);
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBeNull();
  });

  it("leaves a non-empty issuer alone and never writes human_confirmed", async () => {
    const { db, rfp_id } = setup({ issuer_name: "Saskatchewan Government Insurance" });
    const gateway = scripted(db, [field({ field_name: "issuer_name", normalized_value: "SGI Canada", status: "found", confidence: 0.99 })]);

    await extractMetadata(db, gateway, rfp_id, "c1");

    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.issuer_name).toBe("Saskatchewan Government Insurance");
    expect(db.select().from(extracted_fields).all().every((f) => f.status !== "human_confirmed" && f.confirmed_by === null)).toBe(true);
  });

  it("lets the RFP's own name replace one only copied from the CRM, never a person's (D-247)", async () => {
    const { db, rfp_id, package_item_id } = setup({ issuer_name: "Florida Atlantic Univ" });
    db.insert(zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id, row: { "Client / Prospect Name": "Florida Atlantic Univ" } }).run();
    const name = "Florida Atlantic University College of Medicine";
    const read = () =>
      scripted(db, [field({ field_name: "issuer_name", normalized_value: name, status: "found", confidence: 0.99, citations: [cite(package_item_id, "page 3", name)] })], () => ({ supports: 0.95, contradicts: 0, says_nothing: 0.05 }));
    await extractMetadata(db, read(), rfp_id, "c1");
    const issuer = () => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.issuer_name;
    expect(issuer()).toBe(name);

    // A person's own name for the client stays, even when it matches the CRM's.
    db.update(rfp_opportunities).set({ issuer_name: "Florida Atlantic Univ" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    recordEvent(db, { correlation_id: rfp_id, rfp_id, event_type: "rfp.details_edited", actor_type: "user", actor_id: "nikki.parker", metadata: { before: {}, after: { issuer_name: "Florida Atlantic Univ" } } });
    await extractMetadata(db, read(), rfp_id, "c2");
    expect(issuer()).toBe("Florida Atlantic Univ");
  });

  it("keeps what the buyer says about the bid only when found, and never as a gap to fill (D-117)", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const long = `Riders wait too long. ${"More detail. ".repeat(80)}`;
    const gateway = scripted(db, [
      field({ field_name: "incumbent", extracted_value: null, status: "missing", confidence: 0 }),
      field({ field_name: "objectives", extracted_value: "Cut waits.", status: "ambiguous", confidence: 0.4 }),
      field({ field_name: "background", extracted_value: long, normalized_value: "Long waits.", status: "found", confidence: 0.9, citations: [cite(package_item_id, "page 3", "Riders wait too long.")] }),
    ]);

    await extractMetadata(db, gateway, rfp_id, "c1");

    const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).all();
    expect(rows.map((r) => r.field_name)).toEqual(["background"]);
    expect(rows[0].extracted_value!.length).toBeLessThanOrEqual(600);
  });

  it("refuses a closed RFP; an attestation is no longer needed (D-151)", async () => {
    const { db, rfp_id } = setup();
    db.update(rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();

    const result = await extractMetadata(db, scripted(db, []), rfp_id, "c1");

    expect(result.status).toBe("skipped");
    expect(db.select().from(workflow_events).all()).toHaveLength(0);
  });
});

describe("extractMetadata re-run", () => {
  it("replaces its own earlier rows and leaves a human-confirmed field alone", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const first = scripted(db, [
      field({ field_name: "submission_deadline", normalized_value: null, status: "ambiguous", confidence: 0.4, citations: [cite(package_item_id, "page 3", "Closing 14 October")] }),
      field({ field_name: "solicitation_number", normalized_value: "RFP-26-26", status: "found", confidence: 0.9 }),
    ]);
    await extractMetadata(db, first, rfp_id, "c1");
    const deadline = db.select().from(extracted_fields).where(eq(extracted_fields.field_name, "submission_deadline")).get()!;
    confirmField(db, { extracted_field_id: deadline.extracted_field_id, human_value: "2026-10-14T14:00:00-06:00", confirmed_by: "nikki.parker" });

    const second = scripted(db, [
      field({ field_name: "submission_deadline", normalized_value: "2026-10-21T20:00:00Z", status: "found", confidence: 0.95 }),
      field({ field_name: "solicitation_number", normalized_value: "RFP-26-26-A", status: "found", confidence: 0.9 }),
    ]);
    const result = await extractMetadata(db, second, rfp_id, "c2");

    const rows = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).all();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.field_name === "submission_deadline")!.status).toBe("human_confirmed");
    expect(rows.find((r) => r.field_name === "solicitation_number")!.normalized_value).toBe("RFP-26-26-A");
    expect(result.fields_written).toBe(1);
    // The confirmed deadline is not overwritten by the second run's found value.
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBe("2026-10-14T20:00:00.000Z");
  });
});

describe("a person's \"not stated\" on a read again (D-382)", () => {
  it("keeps the field settled instead of asking for it again", async () => {
    const { db, rfp_id } = setup();
    await extractMetadata(db, scripted(db, [field({ field_name: "pre_bid_datetime", normalized_value: null, extracted_value: null, status: "missing", confidence: 0 })]), rfp_id, "c1");
    const pre = db.select().from(extracted_fields).where(eq(extracted_fields.field_name, "pre_bid_datetime")).get()!;
    expect(markNotStated(db, { extracted_field_id: pre.extracted_field_id, confirmed_by: "nikki.parker" }).ok).toBe(true);
    await extractMetadata(db, scripted(db, [field({ field_name: "pre_bid_datetime", normalized_value: null, extracted_value: null, status: "missing", confidence: 0 })]), rfp_id, "c2");
    const rows = db.select().from(extracted_fields).where(eq(extracted_fields.field_name, "pre_bid_datetime")).all();
    expect(rows.map((r) => r.status)).toEqual(["not_applicable"]);
  });

  it("reads again a not_applicable the model wrote, since no person said it", async () => {
    const { db, rfp_id } = setup();
    await extractMetadata(db, scripted(db, [field({ field_name: "pre_bid_datetime", normalized_value: null, extracted_value: null, status: "not_applicable", confidence: 0.6 })]), rfp_id, "c1");
    await extractMetadata(db, scripted(db, [field({ field_name: "pre_bid_datetime", normalized_value: "2026-11-20T15:00:00Z", extracted_value: "Nov 20, 10 AM", status: "found", confidence: 0.9 })]), rfp_id, "c2");
    const rows = db.select().from(extracted_fields).where(eq(extracted_fields.field_name, "pre_bid_datetime")).all();
    expect(rows.map((r) => r.status)).toEqual(["found"]);
  });
});

describe("confirmField", () => {
  it("applies the human value to the RFP row and records the confirmation", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(db, [
      field({ field_name: "submission_deadline", normalized_value: null, status: "ambiguous", confidence: 0.4, citations: [cite(package_item_id, "page 3", "Closing 14 October")] }),
    ]);
    await extractMetadata(db, gateway, rfp_id, "c1");
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;

    const result = confirmField(db, { extracted_field_id: row.extracted_field_id, human_value: "2026-10-14T14:00:00-06:00", confirmed_by: "nikki.parker" });

    expect(result.ok).toBe(true);
    expect(result.applied_column).toBe("submission_deadline");
    const confirmed = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, row.extracted_field_id)).get()!;
    expect(confirmed.status).toBe("human_confirmed");
    expect(confirmed.confirmed_by).toBe("nikki.parker");
    expect(confirmed.confirmed_at).not.toBeNull();
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBe("2026-10-14T20:00:00.000Z");
    expect(db.select().from(workflow_events).all().some((e) => e.event_type === "extraction.field_confirmed")).toBe(true);
  });

  it("refuses a deadline that doesn't read as a date and time, and leaves the field open", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(db, [
      field({ field_name: "submission_deadline", normalized_value: null, status: "ambiguous", confidence: 0.4, citations: [cite(package_item_id, "page 3", "Closing 14 October")] }),
    ]);
    await extractMetadata(db, gateway, rfp_id, "c1");
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;
    const before = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline;

    const result = confirmField(db, { extracted_field_id: row.extracted_field_id, human_value: "Oct 14 at 2", confirmed_by: "nikki.parker" });

    expect(result.ok).toBe(false);
    expect(db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, row.extracted_field_id)).get()!.status).toBe("ambiguous");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBe(before);
  });

  it("refuses an agent, whoever calls it, and leaves the field open with no event (D-440)", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(db, [
      field({ field_name: "submission_deadline", normalized_value: null, status: "ambiguous", confidence: 0.4, citations: [cite(package_item_id, "page 3", "Closing 14 October")] }),
    ]);
    await extractMetadata(db, gateway, rfp_id, "c1");
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;
    const before = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline;

    const result = confirmField(db, { extracted_field_id: row.extracted_field_id, human_value: "2026-10-14T14:00:00-06:00", confirmed_by: "agent.claude" });

    expect(result).toEqual({ ok: false, error: "Only a person confirms a field." });
    expect(db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, row.extracted_field_id)).get()!.status).toBe("ambiguous");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBe(before);
    expect(db.select().from(workflow_events).all().some((e) => e.event_type === "extraction.field_confirmed")).toBe(false);
  });
});

describe("field check (D-031)", () => {
  it("states the value and its normalized form as one claim", () => {
    expect(fieldClaim({ field_name: "submission_deadline", extracted_value: "14 October 2026", normalized_value: "2026-10-14" })).toBe(
      'The submission deadline is "14 October 2026", normalized as 2026-10-14.',
    );
    expect(fieldClaim({ field_name: "submission_method", extracted_value: "Portal", normalized_value: "Portal" })).toBe('The submission method is "Portal".');
  });

  it("reads the stored chunk, not the excerpt, and uses Jev's supports probability as the confidence", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const states: Array<Record<string, unknown>> = [];
    const gateway = scripted(
      db,
      [field({ extracted_value: "2026-10-14T14:00:00-06:00", normalized_value: "2026-10-14T14:00:00-06:00", confidence: 0.6, citations: [cite(package_item_id, "page 3", "an excerpt the model wrote")] })],
      (state) => {
        states.push(state);
        return { supports: 0.97, contradicts: 0.02, says_nothing: 0.01 };
      },
    );
    await extractMetadata(db, gateway, rfp_id, "c1");
    expect(states[0].source_passage).toBe("Closing date 14 October 2026.");
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;
    expect(row.confidence).toBe(0.97);
    expect(row.status).toBe("found");
    // Jev's read cleared the 0.8 line, so the deadline reaches the RFP row.
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBe("2026-10-14T20:00:00.000Z");
  });

  it("turns a contradicted value ambiguous, says why, and keeps it off the RFP row", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(
      db,
      [field({ extracted_value: "2026-09-30T14:00:00-06:00", normalized_value: "2026-09-30T14:00:00-06:00", confidence: 0.95, citations: [cite(package_item_id, "page 3", "Closing date")] })],
      () => ({ supports: 0.03, contradicts: 0.96, says_nothing: 0.01 }),
    );
    await extractMetadata(db, gateway, rfp_id, "c1");
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;
    expect(row.status).toBe("ambiguous");
    expect(row.confidence).toBe(0.03);
    expect(row.notes).toContain("contradicts this value (0.96)");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBeNull();
  });

  it("doesn't let the extractor's own quote vouch for a value nothing stored backs (adversarial M2)", async () => {
    const { db, rfp_id, package_item_id } = setup();
    let asked = 0;
    const gateway = scripted(
      db,
      [field({ extracted_value: "2026-10-14T14:00:00-06:00", normalized_value: "2026-10-14T14:00:00-06:00", confidence: 0.95, citations: [cite(package_item_id, "page 99", "Closing date 14 October 2026.")] })],
      () => (asked++, { supports: 0.99, contradicts: 0, says_nothing: 0.01 }),
    );
    await extractMetadata(db, gateway, rfp_id, "c1");
    expect(asked).toBe(0);
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!;
    expect(row.confidence).toBeLessThan(0.8);
    expect(row.notes).toContain("No stored passage");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBeNull();
  });

  it("keeps the extractor's confidence when the judge is unavailable", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const gateway = scripted(db, [field({ extracted_value: "Portal", normalized_value: "Portal", field_name: "submission_method", confidence: 0.7, citations: [cite(package_item_id, "page 3", "x")] })]);
    await extractMetadata(db, gateway, rfp_id, "c1");
    expect(db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp_id)).get()!.confidence).toBe(0.7);
  });
});

describe("deadline zones (D-052)", () => {
  // Jev reads every cited value back as supported, so only the zone logic is under test.
  const readBack = () => ({ supports: 0.95, contradicts: 0, says_nothing: 0.05 });

  it("reads a zone-less deadline on the RFP's clock, using the zone the same run found", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const at = [cite(package_item_id, "page 3", "Closing date 14 October 2026")];
    const gateway = scripted(
      db,
      [
        field({ field_name: "submission_deadline", normalized_value: "2026-10-14 14:00", status: "found", confidence: 0.9, citations: at }),
        field({ field_name: "submission_timezone", normalized_value: "Central Time", status: "found", confidence: 0.9, citations: at }),
      ],
      readBack,
    );
    await extractMetadata(db, gateway, rfp_id, "c1");
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(rfp.submission_deadline).toBe("2026-10-14T19:00:00.000Z");
  });

  it("reads it on TSI's clock when no zone is known, and again when a person names the zone", async () => {
    const { db, rfp_id, package_item_id } = setup();
    const at = [cite(package_item_id, "page 3", "Closing date 14 October 2026")];
    await extractMetadata(db, scripted(db, [field({ field_name: "submission_deadline", normalized_value: "2026-10-14T14:00", status: "found", confidence: 0.9, citations: at }), field({ field_name: "submission_timezone", normalized_value: null, status: "not_found", confidence: 0.2 })], readBack), rfp_id, "c1");
    const read = () => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!;
    expect(read().submission_deadline).toBe("2026-10-14T18:00:00.000Z");

    const zone = db.select().from(extracted_fields).where(eq(extracted_fields.field_name, "submission_timezone")).get()!;
    confirmField(db, { extracted_field_id: zone.extracted_field_id, human_value: "America/Regina", confirmed_by: "nikki.parker" });
    expect(read()).toMatchObject({ submission_timezone: "America/Regina", submission_deadline: "2026-10-14T20:00:00.000Z" });
  });

  it("refuses a date with text after it instead of storing it", async () => {
    const { db, rfp_id } = setup();
    await extractMetadata(db, scripted(db, [field({ field_name: "submission_deadline", normalized_value: "2026-10-14 14:00 CST", status: "found", confidence: 0.9 })]), rfp_id, "c1");
    expect(db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()!.submission_deadline).toBeNull();
    const row = db.select().from(extracted_fields).where(eq(extracted_fields.field_name, "submission_deadline")).get()!;
    expect(confirmField(db, { extracted_field_id: row.extracted_field_id, human_value: "2026-10-14 25:00", confirmed_by: "nikki.parker" }).ok).toBe(false);
  });
});

describe("openDb (D-052)", () => {
  it("rewrites a stored wall clock once, as an instant on the RFP's clock", () => {
    const file = `${process.env.TMPDIR ?? "/tmp"}/zone-backfill-${process.pid}-${Date.now()}.sqlite`;
    const db = openDb(file);
    // Older rows, from before the app refused a due time with no zone: planted the way they got in.
    db.insert(rfp_opportunities).values({ rfp_name: "a", issuer_name: "a", submission_timezone: "America/Chicago", questions_deadline: "2026-10-01T12:00:00.000Z" }).run();
    db.insert(rfp_opportunities).values({ rfp_name: "b", issuer_name: "b", pre_bid_datetime: "TBD" }).run();
    db.$client.prepare("UPDATE rfp_opportunities SET submission_deadline = ? WHERE rfp_name = ?").run("2026-10-14T14:00", "a");
    db.$client.prepare("UPDATE rfp_opportunities SET submission_deadline = ? WHERE rfp_name = ?").run("2026-10-14 14:00", "b");
    const again = openDb(file);
    const rows = again.select().from(rfp_opportunities).all();
    expect(rows.find((r) => r.rfp_name === "a")).toMatchObject({ submission_deadline: "2026-10-14T19:00:00.000Z", questions_deadline: "2026-10-01T12:00:00.000Z" });
    expect(rows.find((r) => r.rfp_name === "b")).toMatchObject({ submission_deadline: "2026-10-14T18:00:00.000Z", pre_bid_datetime: "TBD" });
  });
});

describe("isoOrNull with a zone in parentheses (end-to-end run)", () => {
  it("reads the zone the model wrote after the time", () => {
    expect(isoOrNull("2026-10-30 14:00 (Pacific Time)")).toBe("2026-10-30T21:00:00.000Z");
    expect(isoOrNull("2026-10-30 14:00 (somewhere)", "America/New_York")).toBeNull();
    expect(isoOrNull("2026-10-30 14:00", "Pacific Time")).toBe("2026-10-30T21:00:00.000Z");
  });

  it("reads text after the clock only when it names a place, and the place over the zone word", () => {
    // Regina keeps Central Standard Time all year: 14:00 is 20:00 UTC, where Chicago's would be 19:00 in October.
    expect(isoOrNull("2026-10-21 14:00 Central Standard Time (Regina local time)")).toBe("2026-10-21T20:00:00.000Z");
    expect(isoOrNull("2026-10-21 14:00 Central Time")).toBeNull();
    expect(isoOrNull("2026-10-21 14:00", "Central Standard Time (Regina local time)")).toBe("2026-10-21T20:00:00.000Z");
    expect(isoOrNull("2026-10-21 14:00 at the front desk", "America/New_York")).toBeNull();
  });
});
