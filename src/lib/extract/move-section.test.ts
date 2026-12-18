import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { rowOutline } from "@/lib/response/outline";
import { movePreview as previewOf } from "./requirement-previews";
import { moveRequirements, planMove, type MoveInput } from "./move";
import { inDocumentOrder, REMOVED_STATUS } from "./outline";

/**
 * D-582. A section whose rows were moved apart one by one, shaped like a live list after many single-row moves:
 * the section's heading sits under another top heading with nothing after it, its first sub-section reads after
 * its last one, and a row of its first sub-section reads under the section before it. The response leaves the
 * heading out (D-250). Six moves put it back, each bringing its section; the last puts it after the section
 * before it, at that section's level. Invented agency and words.
 */
function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Toll Debt Services", issuer_name: "Riverbend Toll Agency", lifecycle_state: "decision_pending" }).returning().get();
  let n = 0;
  const row = (label: string | null, text: string, kind: "heading" | "question" | "instruction", level: number | null = null) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "general", kind, heading_level: level, mandatory_level: "mandatory", source_label: label, source_reference_ids: [`ref-${n}`] }).returning().get();
  const r = {
    tab: row(null, "Tab F Technical Response", "heading", 1),
    s21: row("2.1", "Summary", "heading", 2),
    q21: row(null, "Summarize the service.", "question"),
    s22: row("2.2", "Background", "heading", 2),
    s221: row("2.2.1", "Agency Background", "heading", 3),
    q221: row(null, "Describe the agency.", "question"),
    s226: row("2.2.6", "Other Agency Duties", "heading", 3),
    q226: row("B", "Agency audits and site visits.", "question"),
    a2311: row("A", "The contractor serves all placed toll accounts.", "instruction"),
    s2312: row("2.3.1.2", "Software", "heading", 4),
    q2312: row("A", "The software accepts placements.", "question"),
    s2313: row("2.3.1.3", "Placement", "heading", 4),
    q2313: row("A", "Each placed account is at least a set amount.", "question"),
    s232: row("2.3.2", "Collection Methods", "heading", 3),
    q232: row(null, "Describe your collection methods.", "question"),
    s233: row("2.3.3", "Address Search", "heading", 3),
    q233: row("A", "The contractor finds current addresses.", "question"),
    s2312b: row("2.3.12", "Payment to the Agency", "heading", 3),
    q2312b: row(null, "Describe reconciliation.", "question"),
    gone: row(null, "A row someone removed.", "question"),
    q2312c: row(null, "Describe billing error fixes.", "question"),
    s231: row("2.3.1", "Placement and Operations", "heading", 3),
    s2311: row("2.3.1.1", "General", "heading", 4),
    q2311: row(null, "Describe project management.", "question"),
    s24: row("2.4", "Information Technology", "heading", 2),
    q24: row(null, "Describe hosting.", "question"),
    tabG: row(null, "Tab G Staffing", "heading", 1),
    s23: row("2.3", "Contractor Duties", "heading", 2),
    tabH: row(null, "Tab H Pricing", "heading", 1),
    qH: row(null, "Give the price.", "question"),
  };
  db.update(requirements).set({ status: REMOVED_STATUS }).where(eq(requirements.requirement_id, r.gone.requirement_id)).run();
  return { db, rfp_id: rfp.rfp_id, r };
}

type Row = { requirement_id: string };
const order = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((q) => q.source_label ?? q.requirement_text);
/** The response as it prints: each section by its words, each answer by its question. */
const response = (db: Db, rfp_id: string) => rowOutline(db, rfp_id, null).map((i) => (i.kind === "section" ? `${i.words} (${i.level})` : i.words));
/** The preview's words, or its refusal. */
const movePreview = (db: Db, i: MoveInput) => {
  const p = previewOf(db, i);
  return { says: "says" in p ? p.says : p.message };
};
const level = (db: Db, h: Row) => db.select().from(requirements).where(eq(requirements.requirement_id, h.requirement_id)).get()?.heading_level;

describe("putting a section back together (D-582)", () => {
  it("takes six moves, each bringing its section, and the response prints the section right after the one before it", () => {
    const { db, rfp_id, r } = setup();
    // The section's heading has no question after it, so the response leaves it out.
    expect(response(db, rfp_id)).not.toContain("2.3 Contractor Duties (2)");
    const move = (rows: Row[], under: Row, place: MoveInput["place"] = "under") => moveRequirements(db, { rfp_id, requirement_ids: rows.map((x) => x.requirement_id), under: under.requirement_id, place, actor_id: "joana.writer" });

    // 1. 2.3.1 brings 2.3.1.1 and its question; 2.3 has nothing under it, so they land right after it.
    expect(move([r.s231], r.s23)).toMatchObject({ ok: true, message: "Moved 2.3.1 Placement and Operations and its 2 rows, under 2.3 Contractor Duties. 1 other row now has a new # name." });
    expect(order(db, rfp_id).slice(-6)).toEqual(["2.3", "2.3.1", "2.3.1.1", "Describe project management.", "Tab H Pricing", "Give the price."]);
    // 2 and 3. Its row A, then its question, so A reads first, as in the RFP.
    expect(move([r.a2311], r.s2311).ok).toBe(true);
    expect(move([r.q2311], r.s2311).ok).toBe(true);
    // 4. The rest of 2.3.1, each heading with its rows.
    expect(move([r.s2312, r.s2313], r.s231).message).toBe("4 rows moved under 2.3.1 Placement and Operations. 1 other row now has a new # name.");
    // 5. 2.3.2 to 2.3.12 under 2.3; 2.3.12 brings its removed row in its place.
    expect(move([r.s232, r.s233, r.s2312b], r.s23).ok).toBe(true);
    expect(order(db, rfp_id).slice(order(db, rfp_id).indexOf("2.3"))).toEqual(["2.3", "2.3.1", "2.3.1.1", "A", "Describe project management.", "2.3.1.2", "A", "2.3.1.3", "A", "2.3.2", "Describe your collection methods.", "2.3.3", "A", "2.3.12", "Describe reconciliation.", "Describe billing error fixes.", "Tab H Pricing", "Give the price."]);
    const removed = inDocumentOrder(db, rfp_id, { removed: true }).map((q) => q.requirement_text);
    expect(removed.indexOf("A row someone removed.")).toBe(removed.indexOf("Describe reconciliation.") + 1);

    // 6. 2.3, now whole, after 2.2: past 2.2.6's last row, before 2.4, at 2.2's level.
    const preview = movePreview(db, { rfp_id, requirement_ids: [r.s23.requirement_id], under: r.s22.requirement_id, place: "after" });
    expect(preview.says).toBe(
      "Move 2.3 Contractor Duties and its 15 rows after 2.2 Background and its rows, before 2.4 Information Technology. 2.3 Contractor Duties brings 15 rows: 2.3.1 Placement and Operations, 2.3.1.1 General, A and 12 more. 2.3 Contractor Duties stays a level 2 heading, like 2.2 Background. They keep their words, page links and gates.",
    );
    expect(move([r.s23], r.s22, "after").message).toBe("Moved 2.3 Contractor Duties and its 15 rows, after 2.2 Background and its rows, before 2.4 Information Technology.");

    expect(response(db, rfp_id)).toEqual([
      "Tab F Technical Response (1)",
      "2.1 Summary (2)",
      "Summarize the service.",
      "2.2 Background (2)",
      "2.2.1 Agency Background (3)",
      "Describe the agency.",
      "2.2.6 Other Agency Duties (3)",
      "Agency audits and site visits.",
      "2.3 Contractor Duties (2)",
      "2.3.1 Placement and Operations (3)",
      "2.3.1.1 General (4)",
      "Describe project management.",
      "2.3.1.2 Software (4)",
      "The software accepts placements.",
      "2.3.1.3 Placement (4)",
      "Each placed account is at least a set amount.",
      "2.3.2 Collection Methods (3)",
      "Describe your collection methods.",
      "2.3.3 Address Search (3)",
      "The contractor finds current addresses.",
      "2.3.12 Payment to the Agency (3)",
      "Describe reconciliation.",
      "Describe billing error fixes.",
      "2.4 Information Technology (2)",
      "Describe hosting.",
      "Tab H Pricing (1)",
      "Give the price.",
    ]);
  });

  it("puts 2.3 back after 2.2 from the end of the top heading, its level 4 headings staying at level 4", () => {
    const { db, rfp_id, r } = setup();
    const move = (rows: Row[], under: Row, place: MoveInput["place"] = "under") => moveRequirements(db, { rfp_id, requirement_ids: rows.map((x) => x.requirement_id), under: under.requirement_id, place, actor_id: "joana.writer" });
    // As on 11-30: 2.3 moved under the top heading lands at its end, after 2.4, and 2.3.1 follows it there.
    expect(move([r.s23], r.tab).ok).toBe(true);
    expect(move([r.s231], r.s23).ok).toBe(true);
    expect(order(db, rfp_id).slice(order(db, rfp_id).indexOf("2.4"), order(db, rfp_id).indexOf("2.4") + 6)).toEqual(["2.4", "Describe hosting.", "2.3", "2.3.1", "2.3.1.1", "Describe project management."]);
    expect(move([r.s2312, r.s2313], r.s231).ok).toBe(true);
    expect(move([r.s232, r.s233, r.s2312b], r.s23).ok).toBe(true);
    expect(move([r.s23], r.s22, "after").ok).toBe(true);
    expect([r.s23, r.s231, r.s2311, r.s2312, r.s232].map((h) => level(db, h))).toEqual([2, 3, 4, 4, 3]);
    const printed = response(db, rfp_id);
    expect(printed.indexOf("2.3 Contractor Duties (2)")).toBe(printed.indexOf("2.2.6 Other Agency Duties (3)") + 2);
    expect(printed.indexOf("2.4 Information Technology (2)")).toBeGreaterThan(printed.indexOf("2.3.12 Payment to the Agency (3)"));
  });

  it("moves sections set at different levels side by side, so one heading set a level too high does not sink the rest", () => {
    for (const place of ["under", "after"] as const) {
      const db = openDb(":memory:");
      const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Toll Debt Services", issuer_name: "Riverbend Toll Agency", lifecycle_state: "decision_pending" }).returning().get();
      let n = 0;
      const row = (label: string | null, text: string, level: number | null = null) =>
        db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: n++, requirement_text: text, normalized_requirement: text, category: "general", kind: level ? "heading" : "question", heading_level: level, mandatory_level: "mandatory", source_label: label, source_reference_ids: [`ref-${n}`] }).returning().get();
      const tabF = row(null, "Tab F Technical Response", 1);
      row("2.1", "Summary", 2);
      row(null, "Summarize the service.");
      const s23 = row("2.3", "Contractor Duties", 2);
      row(null, "Describe your duties.");
      row(null, "Tab G Staffing", 1);
      const s24 = row("2.4", "Information Technology", 2);
      const s241 = row("2.4.1", "Hosting", 3);
      const s2411 = row("2.4.1.1", "Detail", 4);
      row(null, "Describe the detail.");
      const s25 = row("2.5", "Experience", 2);
      row(null, "Describe your experience.");
      // Set one level too high, as a heading read from a file can be.
      const s26 = row("2.6", "Insurance", 1);
      row(null, "Give your insurance.");
      const input = { rfp_id: rfp.rfp_id, requirement_ids: [s24, s25, s26].map((h) => h.requirement_id), under: (place === "under" ? tabF : s23).requirement_id, place };
      // The preview names the heading set at the wrong level, and where it lands.
      expect(movePreview(db, input).says).toContain(place === "under" ? "2.6 Insurance becomes level 2, so it sits under Tab F Technical Response." : "2.4 Information Technology stays a level 2 heading, like 2.3 Contractor Duties. 2.6 Insurance becomes level 2.");
      const said = moveRequirements(db, { ...input, actor_id: "joana.writer" });
      expect(said.ok, said.message).toBe(true);
      expect([s24, s241, s2411, s25, s26].map((h) => level(db, h))).toEqual([2, 3, 4, 2, 2]);
      expect(order(db, rfp.rfp_id).slice(3, 13)).toEqual(["2.3", "Describe your duties.", "2.4", "2.4.1", "2.4.1.1", "Describe the detail.", "2.5", "Describe your experience.", "2.6", "Give your insurance."]);
    }
  });

  it("puts a section after another at that heading's level, its sub-headings keeping their nesting", () => {
    const { db, rfp_id, r } = setup();
    // 2.3.1 (level 3) after 2.2.1 (level 3): its level 4 heading stays one under it.
    expect(moveRequirements(db, { rfp_id, requirement_ids: [r.s231.requirement_id], under: r.s221.requirement_id, place: "after", actor_id: "joana.writer" }).ok).toBe(true);
    expect(order(db, rfp_id).slice(4, 10)).toEqual(["2.2.1", "Describe the agency.", "2.3.1", "2.3.1.1", "Describe project management.", "2.2.6"]);
    expect([level(db, r.s231), level(db, r.s2311)]).toEqual([3, 4]);
    // After a level 1 heading, a level 3 section rises to level 1 and its level 4 heading to level 2.
    expect(moveRequirements(db, { rfp_id, requirement_ids: [r.s231.requirement_id], under: r.tab.requirement_id, place: "after", actor_id: "joana.writer" }).ok).toBe(true);
    expect([level(db, r.s231), level(db, r.s2311)]).toEqual([1, 2]);
  });

  it("names, before anything moves, the rows a heading set at the wrong level would sweep up", () => {
    const { db, rfp_id, r } = setup();
    // An unnumbered heading set a level too deep reads as part of the section above it, so moving that section takes it too.
    db.update(requirements).set({ heading_level: 4, source_label: null }).where(eq(requirements.requirement_id, r.s233.requirement_id)).run();
    expect(movePreview(db, { rfp_id, requirement_ids: [r.s232.requirement_id], under: r.s21.requirement_id, place: "after" }).says).toContain("2.3.2 Collection Methods brings 3 rows: #15, Address Search, A.");
  });

  it("moves a heading alone when asked, says so for a heading with no rows, and refuses plain rows after a section", () => {
    const { db, rfp_id, r } = setup();
    const said = (i: Omit<MoveInput, "rfp_id">) => movePreview(db, { rfp_id, ...i }).says;
    expect(said({ requirement_ids: [r.s23.requirement_id], under: r.s22.requirement_id, place: "after" })).toContain("2.3 Contractor Duties has no rows. Only the heading moves.");
    expect(said({ requirement_ids: [r.s231.requirement_id], under: r.s23.requirement_id, with_rows: false })).toContain("Only the heading moves. The rows under it stay where they are.");
    expect(moveRequirements(db, { rfp_id, requirement_ids: [r.s231.requirement_id], under: r.s23.requirement_id, with_rows: false, actor_id: "joana.writer" }).message).toBe("2.3.1 Placement and Operations moved under 2.3 Contractor Duties.");
    expect(order(db, rfp_id).slice(-4)).toEqual(["2.3", "2.3.1", "Tab H Pricing", "Give the price."]);
    expect(planMove(db, { rfp_id, requirement_ids: [r.q24.requirement_id], under: r.s22.requirement_id, place: "after" })).toBe('Only a section goes after a section, and #26 is not a heading. To move these rows, choose "Under the heading".');
  });

  it("counts a section's rows toward the most one move takes", () => {
    const { db, rfp_id, r } = setup();
    const extra = Array.from({ length: 300 }, (_, i) => ({ rfp_id, ordinal: 23, requirement_text: `Row ${i}.`, normalized_requirement: `Row ${i}.`, category: "general", kind: "instruction" as const, mandatory_level: "mandatory", source_reference_ids: [] }));
    db.insert(requirements).values(extra as Array<typeof requirements.$inferInsert>).run();
    expect(planMove(db, { rfp_id, requirement_ids: [r.s2311.requirement_id], under: r.s23.requirement_id })).toBe("2.3.1.1 General brings 301 rows with its section. Move up to 300 rows at a time: move part of it.");
  });
});
