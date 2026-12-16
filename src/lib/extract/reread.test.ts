import { describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { answer_comments, buyer_questions, document_chunks, package_items, portal_checklists, proposed_changes, requirement_gates, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { GUESS_SET_ASIDE_BY, heldByGuess } from "@/lib/draft/guess-hold";
import { firstDraftsTakenBack, putBackPreview } from "@/lib/draft/take-back";
import { questionChangedSince } from "@/lib/write/question-changed";
import { wordsChanged } from "./words-changed";
import { addRequirement, changeRequirementKinds } from "./edit";
import { decomposeRequirements } from "./requirements";
import { GenerateError } from "@/lib/ai-gateway/gateway";
import { moveRequirements, TOP_OF_LIST, unmoveRequirements } from "./move";
import { movedRequirementIds, REREAD_DROPPED, rereadRefusal, rereadRequirements, touchedRequirementIds } from "./reread";
import { classified, createExtractStubGateway, passageClass } from "./stub-gateway";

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

type Kind = "question" | "instruction" | "boilerplate" | "heading";

/**
 * The reader's output by passage of LIST: P1 its lead-in, P2 to P8 its items ("- Areas to Cover" is
 * P2, "- Proposed platform" P3, "- Functional capabilities…" P4, "- Migration approach" P5,
 * "- Migration" P6, "- Q one" P7, "- Q two" P8). A passage left out gets no answer, so no row.
 * `["P3", "instruction"]` joins a passage onto the one before it.
 */
const classesFor = (spec: Record<string, Kind | [string, Kind]>) => (input: unknown) => {
  const ids = (input as { passage_ids: string[] }).passage_ids;
  return classified(
    ids.flatMap((id) => {
      const k = spec[id];
      if (!k) return [];
      const [continues, kind] = Array.isArray(k) ? k : [null, k];
      return passageClass(id, { kind, heading_level: kind === "heading" ? 1 : null, continues, parent: id === "P1" ? null : "P1", category: "implementation", mandatory_level: "requested" });
    }),
  );
};
const reads = (spec: Record<string, Kind | [string, Kind]>) =>
  createExtractStubGateway({
    outputs: {
      "AI-TASK-036": classesFor(spec),
      "AI-TASK-037": (input: unknown) => ({ status: "ok", failure: null, result: { passages: (input as { passage_ids: string[] }).passage_ids.map((id) => ({ id, kind: [spec[id]].flat().at(-1) ?? "boilerplate" })) } }),
      "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } },
    },
  });

const rows = (db: Db) => db.select({ text: requirements.requirement_text, kind: requirements.kind, ordinal: requirements.ordinal }).from(requirements).orderBy(asc(requirements.ordinal)).all();

describe("changeRequirementKinds", () => {
  it("marks several at once, one edit event each, and says how many", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P2: "boilerplate", P3: "instruction", P5: "instruction" }), rfp_id, "c1");
    const ids = db.select({ id: requirements.requirement_id }).from(requirements).orderBy(asc(requirements.ordinal)).all().map((r) => r.id);
    const r = changeRequirementKinds(db, { rfp_id, requirement_ids: ids.slice(1), kind: "question", actor_id: "nikki.parker" });
    expect(r).toEqual({ ok: true, message: "2 marked Question to answer.", batch: expect.any(String) });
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
    db.insert(response_items).values({ rfp_id, requirement_id: a, response_text: "Draft.", edited_by: "a.b" }).run();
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
    await decomposeRequirements(db, reads({ P2: "boilerplate", P3: "instruction", P4: ["P3", "instruction"], P6: "instruction" }), rfp_id, "c1");
    const [, merged, migration] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    changeRequirementKinds(db, { rfp_id, requirement_ids: [migration.requirement_id], kind: "question", actor_id: "nikki.parker" });
    db.insert(requirement_gates).values({ rfp_id, requirement_id: merged.requirement_id, gate_category: "implementation", system_classification: "unresolved", system_rationale: "r", confidence: 0.5 }).run();
    db.insert(buyer_questions).values({ rfp_id, requirement_id: merged.requirement_id, question_text: "Which platforms?", asked_by: "system" }).run();

    const r = await rereadRequirements(
      db,
      reads({ P1: "boilerplate", P3: "question", P4: "question", P6: "question" }),
      rfp_id,
      "c2",
      "nikki.parker",
    );
    // "Migration" is the kept row's passage, so it isn't added twice. The four passages the read gave no answer are listed, not dropped.
    expect(r).toEqual({ replaced: 2, kept: 1, written: 3, questions: 3, from_unread: 0, note: "; 4 passages not read yet; read again to finish" });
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

  it("keeps a question that has only a comment on it, even a withdrawn one (D-204)", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const [platform] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    // Nothing drafted for it: the comment is the only thing that hangs off the row.
    db.insert(answer_comments).values({ rfp_id, requirement_id: platform.requirement_id, thread_id: "t1", body: "Name the platform.", author_name: "Nikki Parker", withdrawn_at: new Date().toISOString() }).run();

    const r = await rereadRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c2", "nikki.parker");
    expect(r).toMatchObject({ kept: 1, replaced: 1 });
    expect(rows(db).map((x) => x.text)).toEqual(["Proposed platform", "Migration"]);
    expect(db.select({ r: answer_comments.requirement_id }).from(answer_comments).get()).toEqual({ r: platform.requirement_id });
  });

  it("leaves the list as it was when the read fails", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "instruction" }), rfp_id, "c1");
    const failing = reads({ P3: "question" });
    failing.generate = async () => {
      throw new Error("Bad Gateway");
    };
    await expect(rereadRequirements(db, failing, rfp_id, "c2", "nikki.parker")).rejects.toThrow("Bad Gateway");
    expect(rows(db)).toEqual([{ text: "Proposed platform", kind: "instruction", ordinal: 0 }]);
  });

  it("keeps the old row for a passage a timed-out part left unread, and replaces the rest (D-633)", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const migration = db.select().from(requirements).where(eq(requirements.requirement_text, "Migration")).get()!;
    const slow = reads({ P3: "question", P6: "question" });
    const answer = slow.generate;
    // Every call that holds P6 times out: the whole part, then its second half.
    slow.generate = async (task, input, o) => {
      if (task.id === "AI-TASK-036" && (input as { passage_ids: string[] }).passage_ids.includes("P6")) throw new GenerateError("run-x", "error", "no answer within 180 seconds", "openai");
      return answer(task, input, o);
    };
    const r = await rereadRequirements(db, slow, rfp_id, "c2", "a.writer");
    expect(r).toMatchObject({ replaced: 1, note: expect.stringContaining("not read yet") });
    expect(rows(db).map((x) => x.text)).toEqual(["Proposed platform", "Migration"]);
    expect(db.select().from(requirements).where(eq(requirements.requirement_text, "Migration")).get()!.requirement_id).toBe(migration.requirement_id);
  });

  it("writes no second row from part of a kept row's passages when the lost half cut it (D-633)", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P4: "question", P5: ["P4", "question"] }), rfp_id, "c1");
    const joined = db.select().from(requirements).all().find((r) => r.passage_ids.length === 2)!;
    const slow = reads({ P3: "question", P4: "question", P5: ["P4", "question"] });
    const answer = slow.generate;
    // The halves are P1-P4 and P5-P8: every call holding P5 times out, so the row P4+P5 is half read.
    slow.generate = async (task, input, o) => {
      if (task.id === "AI-TASK-036" && (input as { passage_ids: string[] }).passage_ids.includes("P5")) throw new GenerateError("run-x", "error", "no answer within 180 seconds", "openai");
      return answer(task, input, o);
    };
    await rereadRequirements(db, slow, rfp_id, "c2", "a.writer");
    // The joined row stays as it was, and no new row repeats its first passage.
    expect(db.select().from(requirements).all().map((r) => r.requirement_id)).toContain(joined.requirement_id);
    expect(rows(db).map((x) => x.text)).toEqual(["Proposed platform", expect.stringContaining("Functional capabilities")]);
  });

  it("leaves the list as it was when the provider answers no part at all (D-633)", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "instruction" }), rfp_id, "c1");
    const down = reads({ P3: "question" });
    down.generate = async () => {
      throw new GenerateError("run-x", "error", "no answer within 180 seconds", "openai");
    };
    await expect(rereadRequirements(db, down, rfp_id, "c2", "a.writer")).rejects.toBeInstanceOf(GenerateError);
    expect(rows(db)).toEqual([{ text: "Proposed platform", kind: "instruction", ordinal: 0 }]);
  });

  it("refuses a closed RFP", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "instruction" }), rfp_id, "c1");
    db.update(rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).run();
    expect(rereadRefusal(db, rfp_id)).toMatch(/closed/);
  });
});

describe("Read again keeps hand edits where they stood (Nikki, 8 Oct)", () => {
  it("keeps a heading added by hand between the rows it sat between, and an edited row in reading order", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P2: "boilerplate", P3: "instruction", P5: "instruction", P7: "question" }), rfp_id, "c1");
    const id = (text: string) => db.select().from(requirements).all().find((r) => r.requirement_text === text)!.requirement_id;
    // A heading the reader missed, just under "Proposed platform", and a kind change on "Migration approach".
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "Partner Expectations", mandatory_level: "mandatory", kind: "heading", heading_level: "2", after: id("Proposed platform") });
    changeRequirementKinds(db, { rfp_id, requirement_ids: [id("Migration approach")], kind: "question", actor_id: "nikki.parker" });

    await rereadRequirements(db, reads({ P2: "boilerplate", P3: "question", P5: "instruction", P7: "question" }), rfp_id, "c2", "nikki.parker");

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
    const byFile = (input: unknown) => ((input as { file: { name: string } }).file.name === "FAU Q&A.docx" ? classesFor({ P1: "question" }) : classesFor({ P3: "question" }))(input);
    const gateway = createExtractStubGateway({ outputs: { "AI-TASK-036": byFile, "AI-TASK-005": { status: "ok", failure: null, result: { gates: [] } } } });
    await decomposeRequirements(db, gateway, rfp_id, "c1");
    expect(rows(db).map((r) => r.text)).toEqual(["Q&A: answers to vendor questions"]);

    // Nikki marks the Q&A Not read and the RFP Read, then reads the RFP again.
    db.update(package_items).set({ requirements_source: true }).run();
    db.update(package_items).set({ requirements_source: false }).where(eq(package_items.package_item_id, qa)).run();
    const r = await rereadRequirements(db, gateway, rfp_id, "c2", "nikki.parker");
    expect(rows(db).map((x) => x.text)).toEqual(["Proposed platform"]);
    expect(r).toMatchObject({ replaced: 1, kept: 0, written: 1 });
  });
});

describe("Read again keeps moved rows where a person moved them (D-383, Oakland CC)", () => {
  // "Areas to Cover" and "Migration" are headings; the file has "Proposed platform" under the first.
  const spec = { P2: "heading", P3: "question", P5: "question", P6: "heading", P7: "question", P8: "question" } as const;
  const id = (db: Db, text: string) => db.select().from(requirements).all().find((r) => r.requirement_text === text)!.requirement_id;
  const texts = (db: Db) => rows(db).map((r) => r.text);
  const moved = ["Areas to Cover", "Migration approach", "Migration", "Q one", "Q two", "Proposed platform"];

  it("keeps a row moved under a later heading under it, with its id, on Read the RFP again", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads(spec), rfp_id, "c1");
    const platform = id(db, "Proposed platform");
    expect(moveRequirements(db, { rfp_id, requirement_ids: [platform], under: id(db, "Migration"), actor_id: "nikki.parker" }).ok).toBe(true);
    expect(texts(db)).toEqual(moved);
    expect(movedRequirementIds(db, rfp_id)).toEqual(new Set([platform]));

    const r = await rereadRequirements(db, reads(spec), rfp_id, "c2", "nikki.parker");
    // The reader meets "Proposed platform" again under "Areas to Cover", but the row stays where Nikki moved it.
    expect(texts(db)).toEqual(moved);
    expect(id(db, "Proposed platform")).toBe(platform);
    expect(r).toMatchObject({ kept: 1, replaced: 5 });
    expect(rows(db).map((x) => x.ordinal)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("keeps a row moved to the top of the list first, and keeps it on Read this file again", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads(spec), rfp_id, "c1");
    moveRequirements(db, { rfp_id, requirement_ids: [id(db, "Q two")], under: TOP_OF_LIST, actor_id: "nikki.parker" });
    const file = db.select({ id: package_items.package_item_id }).from(package_items).get()!.id;
    await rereadRequirements(db, reads(spec), rfp_id, "c2", "nikki.parker", { file });
    expect(texts(db)).toEqual(["Q two", "Areas to Cover", "Proposed platform", "Migration approach", "Migration", "Q one"]);
  });

  it("keeps several moved rows in the order they were moved", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads(spec), rfp_id, "c1");
    moveRequirements(db, { rfp_id, requirement_ids: [id(db, "Proposed platform"), id(db, "Migration approach")], under: id(db, "Migration"), actor_id: "nikki.parker" });
    const order = ["Areas to Cover", "Migration", "Q one", "Q two", "Proposed platform", "Migration approach"];
    expect(texts(db)).toEqual(order);
    await rereadRequirements(db, reads(spec), rfp_id, "c2", "nikki.parker");
    expect(texts(db)).toEqual(order);
  });

  it("puts a row back where the file has it once its move is undone", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads(spec), rfp_id, "c1");
    const m = moveRequirements(db, { rfp_id, requirement_ids: [id(db, "Proposed platform")], under: id(db, "Migration"), actor_id: "nikki.parker" });
    expect(unmoveRequirements(db, { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" }, { rfp_id, batch: m.batch! }).ok).toBe(true);
    expect(movedRequirementIds(db, rfp_id).size).toBe(0);
    const r = await rereadRequirements(db, reads(spec), rfp_id, "c2", "nikki.parker");
    expect(r).toMatchObject({ kept: 0, replaced: 6 });
    expect(texts(db)).toEqual(["Areas to Cover", "Proposed platform", "Migration approach", "Migration", "Q one", "Q two"]);
  });
});

describe("Read again carries Signet's untouched drafts (D-521)", () => {
  const draft = (db: Db, rfp_id: string, requirement_id: string, more: Partial<typeof response_items.$inferInsert> = {}) =>
    db.insert(response_items).values({ rfp_id, requirement_id, response_text: "A draft.", status: "drafted", created_at: "2000-01-01T00:00:00.000Z", ...more }).returning().get();
  const guess = (db: Db, rfp_id: string, requirement_id: string) =>
    db.insert(proposed_changes).values({ rfp_id, source: "best_guess", batch_id: "autopilot", target_type: "response_item", target_id: requirement_id, base_version: 0, base_text: "", current_version: 0, proposed_text: "[To confirm: x]", decision: "pending", created_by: "system" }).returning().get();

  it("moves each untouched draft and waiting guess to the new row with the same words, with no mark and nothing redrafted", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const [platform, migration] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    const a = draft(db, rfp_id, platform.requirement_id);
    const g = guess(db, rfp_id, migration.requirement_id);

    const r = await rereadRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c2", "nikki.parker");
    expect(r).toMatchObject({ replaced: 2, kept: 0, carried: 2, dropped: 0 });
    const [p2, m2] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    expect(p2.requirement_id).not.toBe(platform.requirement_id);
    expect(p2.status).toBe(platform.status);
    expect(db.select().from(response_items).where(eq(response_items.response_item_id, a.response_item_id)).get()?.requirement_id).toBe(p2.requirement_id);
    expect(db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, g.proposed_change_id)).get()).toMatchObject({ target_id: m2.requirement_id, decision: "pending" });
    expect(questionChangedSince(db, [{ ...a, requirement_id: p2.requirement_id }]).size).toBe(0);
    expect(db.select().from(workflow_events).all().filter((e) => e.event_type === "requirement.edited")).toHaveLength(0);
  });

  it("marks a carried draft when the reader's words for its passages changed, and keeps it off the Requirements mark (D-393)", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const [platform] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    const a = draft(db, rfp_id, platform.requirement_id);
    // The new reading joins P4 onto P3: the same first passage, other words.
    await rereadRequirements(db, reads({ P3: "question", P4: ["P3", "question"], P6: "question" }), rfp_id, "c2", "nikki.parker");
    const now = db.select().from(response_items).where(eq(response_items.response_item_id, a.response_item_id)).get()!;
    const row = db.select().from(requirements).where(eq(requirements.requirement_id, now.requirement_id)).get()!;
    expect(row.requirement_text).toMatch(/Functional capabilities/);
    expect(questionChangedSince(db, [now]).has(a.response_item_id)).toBe(true);
    expect(wordsChanged(db, rfp_id, new Map([[row.requirement_id, row.requirement_text]])).size).toBe(0);
    // The carried row is not a person's: the next re-read may replace it again.
    expect(touchedRequirementIds(db, rfp_id).has(row.requirement_id)).toBe(false);
  });

  it("keeps a row whose draft a person edited, as before", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const [platform] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    draft(db, rfp_id, platform.requirement_id, { edited_by: "joana" });
    const r = await rereadRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c2", "nikki.parker");
    expect(r).toMatchObject({ kept: 1, replaced: 1 });
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, platform.requirement_id)).get()).toBeTruthy();
  });

  it("keeps a row whose draft a person asked Signet to revise, with their note, when the new reading no longer has it", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const [platform] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    const v = draft(db, rfp_id, platform.requirement_id, { version: 2 });
    db.insert(workflow_events).values({ rfp_id, correlation_id: "rev", event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "response_item", related_object_id: v.response_item_id, metadata: { requirement_id: platform.requirement_id, version: 2, revised_from: 1, notes: [{ kind: "person" }] } }).run();
    const r = await rereadRequirements(db, reads({ P7: "question" }), rfp_id, "c2", "nikki.parker");
    expect(r).toMatchObject({ kept: 1 });
    expect(db.select().from(response_items).where(eq(response_items.response_item_id, v.response_item_id)).get()?.requirement_id).toBe(platform.requirement_id);
  });

  it("drops the untouched draft of a question the new reading no longer has, and sets its guess aside", async () => {
    const { db, rfp_id } = setup();
    await decomposeRequirements(db, reads({ P3: "question", P6: "question" }), rfp_id, "c1");
    const [platform, migration] = db.select().from(requirements).orderBy(asc(requirements.ordinal)).all();
    draft(db, rfp_id, platform.requirement_id);
    const g = guess(db, rfp_id, migration.requirement_id);
    const r = await rereadRequirements(db, reads({ P7: "question" }), rfp_id, "c2", "nikki.parker");
    expect(r).toMatchObject({ carried: 0, dropped: 2 });
    expect(db.select().from(response_items).all()).toHaveLength(0);
    // Withdrawn as Undo this turn withdraws: the version is kept on its event, under the re-read, never as a take back.
    const [gone] = db.select().from(workflow_events).all().filter((e) => e.event_type === "response_item.draft_withdrawn");
    expect(gone).toMatchObject({ correlation_id: "c2", reason: REREAD_DROPPED, metadata: { requirement_id: platform.requirement_id, dropped_by_reread: "c2", kept: { row: { requirement_id: platform.requirement_id } } } });
    expect((gone.metadata as Record<string, unknown>).undoes_run).toBeUndefined();
    expect(db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, g.proposed_change_id)).get()).toMatchObject({ decision: "rejected", decided_by: GUESS_SET_ASIDE_BY });
    // What the re-read dropped is not a person's: it holds no question, and Put back has nothing of it to offer.
    expect(heldByGuess(db, rfp_id).has(migration.requirement_id)).toBe(false);
    expect(firstDraftsTakenBack(db, rfp_id)).toBe(false);
    expect(putBackPreview(db, rfp_id).ok).toBe(false);
  });
});
