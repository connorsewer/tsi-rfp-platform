import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { otherSpeed, setDraftingSpeed, SPEED_NOTE, SPEED_SAME, speedOf, speedSetAt } from "./speed";

/** D-515: an RFP drafts at its own speed, else its deal owner's, else Standard. */

function seed(owner?: { speed: "standard" | "full" | null }) {
  const db = openDb(":memory:");
  const person = owner ? db.insert(S.people).values({ name: "Barb Doe", drafting_speed: owner.speed }).returning().get() : undefined;
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting", opportunity_owner_id: person?.person_id ?? null }).returning().get();
  return { db, rfp_id: rfp.rfp_id, person_id: person?.person_id };
}

describe("speedOf", () => {
  it("is Standard with no setting and no deal owner", () => {
    const { db, rfp_id } = seed();
    expect(speedOf(db, rfp_id)).toEqual({ speed: "standard", from: "default", owner: null });
  });

  it("follows the deal owner's setting when the RFP has none", () => {
    const { db, rfp_id } = seed({ speed: "full" });
    expect(speedOf(db, rfp_id)).toEqual({ speed: "full", from: "owner", owner: "Barb Doe" });
  });

  it("is Standard when the deal owner has no setting", () => {
    const { db, rfp_id } = seed({ speed: null });
    expect(speedOf(db, rfp_id)?.speed).toBe("standard");
  });

  it("takes the RFP's own setting over the deal owner's", () => {
    const { db, rfp_id } = seed({ speed: "full" });
    expect(setDraftingSpeed(db, { rfp_id, speed: "standard", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(speedOf(db, rfp_id)).toEqual({ speed: "standard", from: "rfp", owner: null });
  });

  it("is null for an RFP that does not exist", () => {
    expect(speedOf(seed().db, "nope")).toBeNull();
  });
});

describe("setDraftingSpeed", () => {
  it("records who set it and what it was, and refuses a no-op and a closed RFP", () => {
    const { db, rfp_id } = seed();
    expect(setDraftingSpeed(db, { rfp_id, speed: "full", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    const e = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "drafting.speed_set")).get()!;
    expect(e).toMatchObject({ actor_id: "nikki.parker", previous_state: null, new_state: "full", related_object_id: rfp_id });
    expect(setDraftingSpeed(db, { rfp_id, speed: "full", actor_id: "nikki.parker" })).toEqual({ ok: false, message: SPEED_SAME("full") });
    db.update(S.rfp_opportunities).set({ lifecycle_state: "won_closed" }).run();
    expect(setDraftingSpeed(db, { rfp_id, speed: "standard", actor_id: "nikki.parker" })).toEqual({ ok: false, message: "This RFP is closed." });
  });
});

describe("speedSetAt", () => {
  it("after an Undo, is the time of the set it brought back, not of the Undo", async () => {
    const { recordEvent } = await import("@/lib/domain/events");
    const { db, rfp_id } = seed();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-01T00:00:00.000Z"));
      setDraftingSpeed(db, { rfp_id, speed: "full", actor_id: "nikki.parker" });
      const first = speedSetAt(db, rfp_id);
      vi.setSystemTime(new Date("2026-11-02T00:00:00.000Z"));
      setDraftingSpeed(db, { rfp_id, speed: "standard", actor_id: "nikki.parker" });
      const second = db.select().from(S.workflow_events).where(eq(S.workflow_events.new_state, "standard")).get()!;
      expect(speedSetAt(db, rfp_id)).toBe(second.event_at);
      // Undo the second set: Full is back, and so is the first set's time.
      vi.setSystemTime(new Date("2026-11-03T00:00:00.000Z"));
      db.update(S.rfp_opportunities).set({ drafting_speed: "full" }).run();
      recordEvent(db, { correlation_id: "u", rfp_id, event_type: "drafting.speed_set", actor_type: "user", actor_id: "nikki.parker", previous_state: "standard", new_state: "full", metadata: { reverses: second.event_id, reverses_type: "drafting.speed_set" } });
      expect(speedSetAt(db, rfp_id)).toBe(first);
      expect(first).not.toBe(second.event_at);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the drafter's prompt", () => {
  const input = { requirement_id: "r", requirement_text: "Describe your staffing model.", parent_context: null, retrieved_sources: [], format_constraints: null, drafting_rule: [] };

  it("is unchanged at Standard: speed is only in the prompt at Full", () => {
    const standard = contentRetrievalAndResponseDraftTask.buildPrompt(input);
    expect(standard.user).not.toContain("speed");
    expect(standard.system).not.toContain("speed full");
  });

  it("at Full asks for depth, keeps plain acceptances plain and lets a limit and the notes win", () => {
    const full = contentRetrievalAndResponseDraftTask.buildPrompt({ ...input, speed: "full" });
    expect(full.user).toContain('"speed": "full"');
    expect(full.system).toContain("speed full in the JSON half");
    expect(full.system).toContain("a plain acceptance is still the whole answer");
    expect(full.system).toContain("format_constraints");
    expect(full.system).toContain("drafting_notes");
  });
});

describe("one answer at the other speed", () => {
  it("offers the opposite speed's note", () => {
    expect(otherSpeed("standard")).toBe("full");
    expect(otherSpeed("full")).toBe("standard");
    expect(SPEED_NOTE.full).toMatch(/fuller/);
    expect(SPEED_NOTE.standard).toMatch(/shorter/);
  });
});

describe("a person's speed on People", () => {
  it("is saved from the person dialog, and left as it is when the form does not carry it", async () => {
    const { updatePerson } = await import("@/lib/people/directory");
    const { db, rfp_id, person_id } = seed({ speed: null });
    expect(updatePerson(db, { person_id: person_id!, name: "Barb Doe", drafting_speed: "full", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(speedOf(db, rfp_id)).toEqual({ speed: "full", from: "owner", owner: "Barb Doe" });
    updatePerson(db, { person_id: person_id!, name: "Barb Doe", title: "Sales", actor_id: "nikki.parker" });
    expect(speedOf(db, rfp_id)?.speed).toBe("full");
    updatePerson(db, { person_id: person_id!, name: "Barb Doe", drafting_speed: "standard", actor_id: "nikki.parker" });
    expect(db.select().from(S.people).get()?.drafting_speed).toBeNull();
    expect(updatePerson(db, { person_id: person_id!, name: "Barb Doe", drafting_speed: "fast", actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("Apply after a speed change", () => {
  it("brings only the answers drafted before the change to the new speed, and nothing at a speed that came from the deal owner", async () => {
    const { notesPlan, applyWords } = await import("./notes");
    const { db, rfp_id } = seed({ speed: "full" });
    const q = (n: number) => db.insert(S.requirements).values({ rfp_id, ordinal: n, source_label: `1.${n}`, category: "security", requirement_text: `q${n}`, normalized_requirement: `q${n}` }).returning().get();
    const [a, b] = [q(1), q(2)];
    db.insert(S.response_items).values({ rfp_id, requirement_id: a.requirement_id, version: 1, response_text: "TSI encrypts data.", created_at: "2026-11-01T00:00:00.000Z" }).run();
    // Drafted at the deal owner's Full: nothing to apply.
    expect(notesPlan(db, rfp_id)).toMatchObject({ speedToApply: null, behind: [], targets: [] });
    expect(applyWords(notesPlan(db, rfp_id))).toBeNull();

    setDraftingSpeed(db, { rfp_id, speed: "standard", actor_id: "nikki.parker" });
    db.insert(S.response_items).values({ rfp_id, requirement_id: b.requirement_id, version: 1, response_text: "TSI backs up daily.", created_at: "2099-01-01T00:00:00.000Z" }).run();
    const plan = notesPlan(db, rfp_id);
    expect(plan).toMatchObject({ speedToApply: "standard", behind: [a.requirement_id], targets: [a.requirement_id] });
    expect(applyWords(plan)).toBe("Standard answers");
  });
});
