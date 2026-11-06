import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { proposalBody } from "@/lib/export/proposal/build";
import { documentOf } from "@/lib/write/document";
import { readySections } from "@/lib/write/sections";
import { recordEvent } from "@/lib/domain/events";
import { HEADING_PRINT_REVERSERS, headingPrints, readsAsContext, setHeadingPrint } from "./heading-print";
import { headingPrintPreview } from "./requirement-previews";
import { inDocumentOrder, printedOutline } from "./outline";
import { touchedRequirementIds } from "./reread";

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };

function rfp(db: ReturnType<typeof openDb>, name = "RIHCA") {
  const r = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  let n = 0;
  const row = (kind: "question" | "heading" | "boilerplate", text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id: r.rfp_id, ordinal: n++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, ...extra })
      .returning()
      .get();
  return { rfp_id: r.rfp_id, row };
}

/** RIHCA's shape: an intro, a section with questions, an evaluation section with one, and a subsection. */
function setup() {
  const db = openDb(":memory:");
  const { rfp_id, row } = rfp(db);
  const about = row("heading", "About RIHCA");
  row("boilerplate", "RIHCA serves the state's community health centers.");
  const scope = row("heading", "Scope of Services", { source_label: "2" });
  const q1 = row("question", "Describe your coding audits.");
  const sub = row("heading", "Coding audits", { heading_level: 2 });
  const q2 = row("question", "How often do you audit?");
  const evaluation = row("heading", "Evaluation Criteria Proposals will be evaluated using the following criteria:", { source_label: "6" });
  const q3 = row("question", "Demonstrated experience with CHCs.");
  return { db, rfp_id, about, scope, q1, sub, q2, evaluation, q3 };
}

describe("D-261: how a heading prints", () => {
  it("reads the buyer's own context, and only that", () => {
    expect(readsAsContext("About RIHCA")).toBe(true);
    expect(readsAsContext("About the Rhode Island Health Center Association")).toBe(true);
    expect(readsAsContext("Background")).toBe(true);
    expect(readsAsContext("6 Evaluation Criteria")).toBe(true);
    expect(readsAsContext("Reservation of Rights")).toBe(true);
    expect(readsAsContext("Submission Instructions", "9")).toBe(true);
    // The read ran the first sentence on: the heading's own words still lead.
    expect(readsAsContext("Purpose Rhode Island's CHCs have been building their capacity to be successful")).toBe(true);
    expect(readsAsContext("Evaluation Criteria Proposals will be evaluated using the following criteria:")).toBe(true);
    // A section TSI answers that only starts with one of the words.
    expect(readsAsContext("Background Screening")).toBe(false);
    expect(readsAsContext("Evaluation of Staff Performance")).toBe(false);
    expect(readsAsContext("Scope of Services")).toBe(false);
    expect(readsAsContext("About Your Company")).toBe(false);
    expect(readsAsContext("About the Proposer: describe your organization")).toBe(false);
  });

  it("suggests Not included for context headings with no question under them, and the table of contents for the rest", () => {
    const { db, rfp_id, about, scope, evaluation } = setup();
    const p = headingPrints(db, rfp_id);
    expect(p.get(about.requirement_id)).toMatchObject({ value: "hidden", from: "suggested", empty: true });
    expect(p.get(scope.requirement_id)).toMatchObject({ value: "contents", from: "suggested", empty: false });
    // Questions sit under it, so it is a section TSI answers.
    expect(p.get(evaluation.requirement_id)).toMatchObject({ value: "contents", from: "suggested", empty: false });
  });

  it("leaves a heading that doesn't print out of the proposal, its questions under the heading above", () => {
    const { db, rfp_id, evaluation } = setup();
    setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: evaluation.requirement_id, print: "hidden" });
    const body = proposalBody(db, rfp_id, "latest");
    expect(body.filter((b) => b.kind === "heading").map((b) => b.kind === "heading" && b.text)).toEqual(["2 Scope of Services", "Coding audits"]);
    const texts = body.map((b) => (b.kind === "question" ? b.text : b.kind === "heading" ? `# ${b.text}` : ""));
    expect(texts.at(-1)).toBe("Demonstrated experience with CHCs.");
  });

  it("writes a heading inside the response only as a TSI Heading, one under the heading above", () => {
    const { db, rfp_id, sub } = setup();
    expect(setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: sub.requirement_id, print: "inside" }).ok).toBe(true);
    const h = proposalBody(db, rfp_id, "latest").filter((b) => b.kind === "heading");
    expect(h).toMatchObject([
      { kind: "heading", level: 1, text: "2 Scope of Services" },
      { kind: "heading", level: 2, text: "Coding audits", inside: 1 },
      { kind: "heading", level: 1, text: "6 Evaluation Criteria Proposals will be evaluated using the following criteria" }, // D-416: printed without the trailing colon.
    ]);
  });

  it("prints exactly as before when nothing is set and nothing reads as context", () => {
    const db = openDb(":memory:");
    const { rfp_id, row } = rfp(db);
    const a = row("heading", "Company");
    row("question", "Who are you?");
    const b = row("heading", "Staffing", { heading_level: 2 });
    row("question", "How many staff?");
    const rows = inDocumentOrder(db, rfp_id);
    const { levels, inside, paths } = printedOutline(rows, () => "contents");
    expect([levels.get(a.requirement_id), levels.get(b.requirement_id)]).toEqual([1, 2]);
    expect(inside.size).toBe(0);
    expect(paths.get(b.requirement_id)?.map((h) => h.requirement_text)).toEqual(["Company", "Staffing"]);
  });

  it("moves a heading under one that doesn't print up a level", () => {
    const db = openDb(":memory:");
    const { rfp_id, row } = rfp(db);
    const top = row("heading", "Section A");
    const mid = row("heading", "Part one", { heading_level: 2 });
    row("question", "Q?");
    const { levels, paths } = printedOutline(inDocumentOrder(db, rfp_id), (id) => (id === top.requirement_id ? "hidden" : "contents"));
    expect(levels.get(mid.requirement_id)).toBe(1);
    expect(levels.has(top.requirement_id)).toBe(false);
    expect([...paths.values()].every((p) => p.every((h) => h.requirement_id !== top.requirement_id))).toBe(true);
  });

  it("is a person's setting, refused on anything but a heading, and undone in Ask", () => {
    const { db, rfp_id, scope, q1 } = setup();
    expect(setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: q1.requirement_id, print: "hidden" }).ok).toBe(false);
    expect(setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: scope.requirement_id, print: "sideways" }).ok).toBe(false);
    expect(headingPrintPreview(db, { rfp_id, requirement_id: scope.requirement_id, print: "hidden" })).toMatchObject({ shows: { before: null, after: "Not included" } });
    expect(setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: scope.requirement_id, print: "hidden" })).toMatchObject({ ok: true });
    expect(setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: scope.requirement_id, print: "hidden" }).ok).toBe(false);
    const p = headingPrints(db, rfp_id).get(scope.requirement_id)!;
    expect(p).toMatchObject({ value: "hidden", from: "own", suggested: "contents" });
    expect(touchedRequirementIds(db, rfp_id).has(scope.requirement_id)).toBe(true);
    const e = db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.heading_print_set")).get()!;
    expect(HEADING_PRINT_REVERSERS["requirement.heading_print_set"](db, e, { principal: NIKKI, undoes_turn: "t-1" })).toEqual({ ok: true });
    expect(headingPrints(db, rfp_id).get(scope.requirement_id)).toMatchObject({ value: "contents", from: "suggested" });
    expect(HEADING_PRINT_REVERSERS["requirement.heading_print_set"](db, e, { principal: NIKKI, undoes_turn: "t-1" }).ok).toBe(false);
  });

  it("carries a person's setting to the same heading on the next RFP", () => {
    const { db, rfp_id, scope } = setup();
    setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: scope.requirement_id, print: "inside" });
    const next = rfp(db, "Next bid");
    const h = next.row("heading", "Scope of Services", { source_label: "3" });
    next.row("question", "Describe it.");
    expect(headingPrints(db, next.rfp_id).get(h.requirement_id)).toMatchObject({ value: "inside", from: "carried", rfp_name: "RIHCA" });
    // Cleared on the first RFP, it carries nothing.
    setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: scope.requirement_id, print: null });
    expect(headingPrints(db, next.rfp_id).get(h.requirement_id)).toMatchObject({ value: "contents", from: "suggested" });
  });

  it("shows in Draft: a heading that doesn't print says so, and As it prints leaves it out", () => {
    const { db, rfp_id, scope, sub, evaluation } = setup();
    setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: sub.requirement_id, print: "inside" });
    setHeadingPrint(db, NIKKI, { rfp_id, requirement_id: evaluation.requirement_id, print: "hidden" });
    const sections = documentOf(db, rfp_id, []).sections;
    expect(sections.map((s) => [s.title?.slice(0, 20), s.print])).toEqual([
      ["Scope of Services", "contents"],
      ["Evaluation Criteria ", "hidden"],
    ]);
    expect(sections[0].requirement_id).toBe(scope.requirement_id);
    expect(sections[0].blocks.find((b) => b.kind === "heading")).toMatchObject({ text: "Coding audits", print: "inside" });
  });

  it("keeps a section marked ready under the heading that held it before Draft walked every row", () => {
    const { db, rfp_id, about, scope, q1, q2 } = setup();
    // The mark as the old outline made it: on "About RIHCA", which held Scope's questions.
    const mark = (event_type: "section.marked_ready" | "section.reopened", metadata: Record<string, unknown>) =>
      recordEvent(db, { correlation_id: "c", rfp_id, event_type, actor_type: "user", actor_id: "neil.brooks", previous_state: null, new_state: null, related_object_type: "section", related_object_id: about.requirement_id, metadata });
    mark("section.marked_ready", { versions: { [q1.requirement_id]: 1, [q2.requirement_id]: 2 } });
    const ready = readySections(db, rfp_id);
    expect([...ready.keys()]).toEqual([scope.requirement_id]);
    expect(ready.get(scope.requirement_id)?.versions).toEqual({ [q1.requirement_id]: 1, [q2.requirement_id]: 2 });
    mark("section.reopened", {});
    expect(readySections(db, rfp_id).size).toBe(0);
  });
});
