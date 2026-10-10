import { describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { buyer_questions, document_chunks, package_items, portal_checklists, requirement_gates, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { addRequirement, changeRequirementKinds } from "./edit";
import { decomposeRequirements } from "./requirements";
import { rereadRefusal, rereadRequirements } from "./reread";
import { createExtractStubGateway } from "./stub-gateway";

const LIST = ["Areas to Cover in Your Proposal", "- Areas to Cover", "- Proposed platform", "- Functional capabilities mapped to Berkley requirements", "- Migration approach", "- Migration", "- Q one", "- Q two"].join("\n");

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(rfp_opportunities)
    .values({ rfp_name: "WRB test", issuer_name: "Issuer", package_completeness_state: "complete_attested", lifecycle_state: "decision_pending" })
    .returning()
    .get();
  db.insert(portal_checklists).values({ rfp_id: rfp.rfp_id, package_complete: true, attested_by: "nikki.parker" }).run();
  const item = db
    .insert(package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "RFP.docx", normalized_display_name: "RFP", captured_by: "tester", storage_reference: "unused", document_type: "solicitation" })
    .returning()
    .get();
  db.insert(document_chunks).values({ package_item_id: item.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "paragraph", locator_value: "paragraph 1", text: LIST, char_count: LIST.length }).run();
  return { db, rfp_id: rfp.rfp_id };
}

/** The reader's output: one row per [text, kind], the later ones under the first. */
const reads = (rows: Array<[string, "question" | "instruction" | "boilerplate"]>) =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-004": {
        status: "ok",
        failure: null,
        result: {
          requirements: rows.map(([text, kind], i) => ({
            temp_id: `R-${i}`,
            parent_temp_id: i === 0 ? null : "R-0",
            requirement_text: text,
            normalized_requirement: text.toLowerCase(),
            category: "implementation",
            kind,
            mandatory_level: "requested",
            response_type: "narrative",
            character_limit: null,
            page_limit: null,
            evaluation_weight: null,
            source_label: null,
            citations: [],
          })),
          required_artifacts: [],
        },
      },
      "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } },
    },
  });

const rows = (db: Db) => db.select({ text: requirements.requirement_text, kind: requirements.kind, ordinal: requirements.ordinal }).from(requirements).orderBy(asc(requirements.ordinal)).all();

describe("changeRequirementKinds", () => {
  it("marks several at once, one edit event each, and says how many", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads([["Areas to Cover", "boilerplate"], ["Proposed platform", "instruction"], ["Migration approach", "instruction"]]), rfp_id, "c1");
    const ids = db.select({ id: requirements.requirement_id }).from(requirements).orderBy(asc(requirements.ordinal)).all().map((r) => r.id);
    const r = changeRequirementKinds(db, { rfp_id, requirement_ids: ids.slice(1), kind: "question", actor_id: "nikki.parker" });
    expect(r).toEqual({ ok: true, message: "2 marked Question to answer." });
    expect(rows(db).map((x) => x.kind)).toEqual(["boilerplate", "question", "question"]);
    const events = db.select().from(workflow_events).all().filter((e) => e.event_type === "requirement.edited");
    expect(events).toHaveLength(2);
    expect(events[0].actor_id).toBe("nikki.parker");
    expect(events[0].metadata).toMatchObject({ changed: ["kind"], before: { kind: "instruction" }, after: { kind: "question" } });
  });

  it("keeps a question with a draft a question, and refuses an unknown kind or no one", () => {
    const { db, rfp_id } = setup();
    const a = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q one.", mandatory_level: "mandatory", kind: "question" }).requirement_id!;
    const b = addRequirement(db, { rfp_id, actor_id: "a.b", text: "Q two.", mandatory_level: "mandatory", kind: "question" }).requirement_id!;
    db.insert(response_items).values({ rfp_id, requirement_id: a, response_text: "Draft." }).run();
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [a, b], kind: "instruction", actor_id: "a.b" }).message).toBe(
      "1 marked Instruction. 1 stays a question: it has a draft or an expert question.",
    );
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [a], kind: "instruction", actor_id: "a.b" })).toEqual({
      ok: false,
      message: "Nothing changed: 1 has a draft or an expert question, so it stays a question.",
    });
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: ["gone-1"], kind: "instruction", actor_id: "a.b" })).toEqual({ ok: false, message: "Nothing changed: 1 was removed by someone else." });
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [b], kind: "heading", actor_id: "a.b" }).ok).toBe(false);
    expect(changeRequirementKinds(db, { rfp_id, requirement_ids: [b], kind: "question", actor_id: "" }).ok).toBe(false);
  });
});

describe("rereadRequirements", () => {
  it("replaces the rows nobody touched with the new reading, keeps a person's, and records it", async () => {
    const { db, rfp_id } = setup();
    expect(rereadRefusal(db, rfp_id)).toBe("Nothing has been read yet. Read the files on Files first.");
    await decomposeRequirements(db, reads([["Areas to Cover", "boilerplate"], ["Proposed platform Functional capabilities mapped", "instruction"], ["Migration", "instruction"]]), rfp_id, "c1");
    const [, merged, migration] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    changeRequirementKinds(db, { rfp_id, requirement_ids: [migration.requirement_id], kind: "question", actor_id: "nikki.parker" });
    db.insert(requirement_gates).values({ rfp_id, requirement_id: merged.requirement_id, gate_category: "implementation", system_classification: "unresolved", system_rationale: "r", confidence: 0.5 }).run();
    db.insert(buyer_questions).values({ rfp_id, requirement_id: merged.requirement_id, question_text: "Which platforms?", asked_by: "system" }).run();

    const r = await rereadRequirements(
      db,
      reads([["Areas to Cover in Your Proposal", "boilerplate"], ["Proposed platform", "question"], ["Functional capabilities mapped to Berkley requirements", "question"], ["Migration", "question"]]),
      rfp_id,
      "c2",
      "nikki.parker",
    );
    // "Migration" is the kept row's wording, so it isn't added twice.
    expect(r).toEqual({ replaced: 2, kept: 1, written: 3, questions: 3, from_unread: 0 });
    expect(rows(db)).toEqual([
      { text: "Areas to Cover in Your Proposal", kind: "boilerplate", ordinal: 0 },
      { text: "Proposed platform", kind: "question", ordinal: 1 },
      { text: "Functional capabilities mapped to Berkley requirements", kind: "question", ordinal: 2 },
      // The kept row stands where the new reading has it, not first.
      { text: "Migration", kind: "question", ordinal: 3 },
    ]);
    expect(db.select().from(requirement_gates).all()).toHaveLength(0);
    expect(db.select({ q: buyer_questions.question_text, r: buyer_questions.requirement_id }).from(buyer_questions).all()).toEqual([{ q: "Which platforms?", r: null }]);
    const [event] = db.select().from(workflow_events).all().filter((e) => e.event_type === "requirements.reread");
    expect(event).toMatchObject({ actor_id: "nikki.parker", metadata: { replaced: 2, kept: 1, written: 3 } });
  });

  it("leaves the list as it was when the read fails", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads([["Proposed platform", "instruction"]]), rfp_id, "c1");
    const failing = reads([["Proposed platform", "question"]]);
    failing.generate = async () => {
      throw new Error("Bad Gateway");
    };
    await expect(rereadRequirements(db, failing, rfp_id, "c2", "nikki.parker")).rejects.toThrow("Bad Gateway");
    expect(rows(db)).toEqual([{ text: "Proposed platform", kind: "instruction", ordinal: 0 }]);
  });

  it("refuses a closed RFP", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads([["Proposed platform", "instruction"]]), rfp_id, "c1");
    db.update(rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).run();
    expect(rereadRefusal(db, rfp_id)).toMatch(/closed/);
  });
});

describe("Read again keeps hand edits where they stood (Nikki, 8 Oct)", () => {
  it("keeps a heading added by hand between the rows it sat between, and an edited row in reading order", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads([["Areas to Cover", "boilerplate"], ["Proposed platform", "instruction"], ["Migration approach", "instruction"], ["Q one", "question"]]), rfp_id, "c1");
    const id = (text: string) => db.select().from(requirements).all().find((r) => r.requirement_text === text)!.requirement_id;
    // A heading the reader missed, just under "Proposed platform", and a kind change on "Migration approach".
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Partner Expectations", mandatory_level: "mandatory", kind: "heading", heading_level: "2", after: id("Proposed platform") });
    changeRequirementKinds(db, { rfp_id, requirement_ids: [id("Migration approach")], kind: "question", actor_id: "nikki.parker" });

    await rereadRequirements(db, reads([["Areas to Cover", "boilerplate"], ["Proposed platform", "question"], ["Migration approach", "instruction"], ["Q one", "question"]]), rfp_id, "c2", "nikki.parker");

    expect(rows(db).map((r) => [r.text, r.kind])).toEqual([
      ["Areas to Cover", "boilerplate"],
      ["Proposed platform", "question"],
      ["Partner Expectations", "heading"],
      ["Migration approach", "question"],
      ["Q one", "question"],
    ]);
  });
});

describe("rereadRequirements after a file is marked Not read (Nikki, 9 Oct: FAU's Q&A)", () => {
  it("takes out the Q&A's rows nobody worked on and reads the RFP's", async () => {
    const { db, rfp_id } = setup();
    // Only the Q&A came in first, and nothing marked it, so it was read.
    db.update(package_items).set({ requirements_source: false }).run();
    const qa = db
      .insert(package_items)
      .values({ rfp_id, source_type: "manual_upload", original_filename: "FAU Q&A.docx", normalized_display_name: "FAU Q&A", captured_by: "nikki.parker", storage_reference: "unused" })
      .returning()
      .get().package_item_id;
    db.insert(document_chunks).values({ package_item_id: qa, rfp_id, ordinal: 0, locator_type: "paragraph", locator_value: "paragraph 1", text: "Q&A: answers to vendor questions", char_count: 32 }).run();
    const byFile = (input: unknown) => {
      const qaText = JSON.stringify(input).includes("Q&A: answers");
      return {
        status: "ok",
        failure: null,
        result: {
          requirements: [
            {
              temp_id: "R-0",
              parent_temp_id: null,
              requirement_text: qaText ? "When are site visits?" : "Describe your platform.",
              normalized_requirement: qaText ? "when are site visits" : "describe your platform",
              category: "implementation",
              kind: "question",
              mandatory_level: "requested",
              response_type: "narrative",
              character_limit: null,
              page_limit: null,
              evaluation_weight: null,
              source_label: null,
              citations: [],
            },
          ],
          required_artifacts: [],
        },
      };
    };
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-004": byFile, "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } } } });
    await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(rows(db).map((r) => r.text)).toEqual(["When are site visits?"]);

    // Nikki marks the Q&A Not read and the RFP Read, then reads the RFP again.
    db.update(package_items).set({ requirements_source: true }).run();
    db.update(package_items).set({ requirements_source: false }).where(eq(package_items.package_item_id, qa)).run();
    const r = await rereadRequirements(db, gateway, rfp_id, "c2", "nikki.parker");
    expect(rows(db).map((x) => x.text)).toEqual(["Describe your platform."]);
    expect(r).toMatchObject({ replaced: 1, kept: 0, written: 1 });
  });
});
