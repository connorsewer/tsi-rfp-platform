import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { answerName } from "@/lib/ask/undo";
import { questionName } from "@/lib/extract/row-name-db";
import { answerRows } from "@/lib/write/answers";
import { packetName } from "@/lib/review/review-packet";
import { requirementsView } from "./requirements-view";
import { nameForFind, pickerLabel, rowNameParts, rowNames, SIGNET_NAME } from "./row-name";
import { rowNameOf, rowNamesFor } from "./row-name-db";

type K = "question" | "instruction" | "lead_in" | "boilerplate" | "heading";
const rows = (spec: [K, string | null][]) => spec.map(([kind, source_label], i) => ({ requirement_id: `r${i}`, kind, source_label }));
const names = (spec: [K, string | null][]) => {
  const m = rowNames(rows(spec));
  return spec.map((_, i) => m.get(`r${i}`) ?? "-");
};

describe("rowNames (D-433)", () => {
  it("keeps the buyer's number and names an unnumbered row after the nearest number above it", () => {
    expect(names([["heading", "3.2"], ["question", null]])).toEqual(["3.2", "3.2 · Q1"]);
    expect(names([["question", "4.07"], ["question", null], ["question", null]])).toEqual(["4.07", "4.07 · Q1", "4.07 · Q2"]);
  });

  it("counts each letter on its own: Q, N, P and B", () => {
    expect(names([["heading", "2"], ["question", null], ["instruction", null], ["question", null], ["lead_in", null], ["boilerplate", null], ["instruction", null]])).toEqual(["2", "2 · Q1", "2 · N1", "2 · Q2", "2 · P1", "2 · B1", "2 · N2"]);
  });

  it("restarts the count at each numbered row, a numbered question as much as a heading", () => {
    expect(names([["heading", "1"], ["question", null], ["question", "1.1"], ["question", null], ["heading", "2"], ["question", null]])).toEqual(["1", "1 · Q1", "1.1", "1.1 · Q1", "2", "2 · Q1"]);
  });

  it("skips a heading with no number: no name, no count, not an anchor", () => {
    expect(names([["question", "5"], ["heading", null], ["question", null], ["heading", "H2"], ["question", null]])).toEqual(["5", "-", "5 · Q1", "-", "5 · Q2"]);
  });

  it("uses the letter and count alone with nothing numbered above; never #0", () => {
    expect(names([["heading", null], ["question", null], ["question", null], ["instruction", null]])).toEqual(["-", "Q1", "Q2", "N1"]);
  });

  it("accepts a buyer Q3 followed by an unnumbered question as Q3 · Q1", () => {
    expect(names([["question", "Q3"], ["question", null]])).toEqual(["Q3", "Q3 · Q1"]);
  });

  it("moves a name by one when a row of its kind is added above it after the same number (accepted)", () => {
    expect(names([["heading", "3"], ["question", null], ["question", null]])[2]).toBe("3 · Q2");
    expect(names([["heading", "3"], ["question", null], ["question", null], ["question", null]])[3]).toBe("3 · Q3");
  });

  it("moves the later questions down by one when a Q becomes an N (accepted)", () => {
    expect(names([["heading", "3"], ["question", null], ["question", null], ["question", null]])).toEqual(["3", "3 · Q1", "3 · Q2", "3 · Q3"]);
    expect(names([["heading", "3"], ["instruction", null], ["question", null], ["question", null]])).toEqual(["3", "3 · N1", "3 · Q1", "3 · Q2"]);
  });

  it("gives two rows the same name where sections restart at 1 (names are not unique)", () => {
    const n = names([["heading", "1"], ["question", null], ["heading", "1"], ["question", null]]);
    expect(n[1]).toBe("1 · Q1");
    expect(n[3]).toBe("1 · Q1");
  });

  it("reads the restored label (1.1 read as 1.10)", () => {
    const fix = (l: string | null) => (l === "1.1" ? "1.10" : l);
    expect(rowNames(rows([["question", "1.1"], ["question", null]]), fix).get("r1")).toBe("1.10 · Q1");
  });

  it("splits the parts so a cell can mute Signet's part", () => {
    const p = rowNameParts(rows([["heading", "3.2"], ["question", null]]));
    expect(p.get("r0")).toEqual({ anchor: null, own: "3.2", counted: null });
    expect(p.get("r1")).toEqual({ anchor: "3.2", own: null, counted: "Q1" });
  });

  it("finds 3.2 Q1 typed without the dot, and the buyer-output pattern matches only Signet names", () => {
    expect(nameForFind("3.2 · Q1")).toContain("3.2 q1");
    expect(SIGNET_NAME.test("3.2 · Q1")).toBe(true);
    expect(SIGNET_NAME.test("Tied to 4.07 · N2")).toBe(true);
    expect(SIGNET_NAME.test("3.2 · Service dates")).toBe(false);
    expect(SIGNET_NAME.test("Q14")).toBe(false);
  });
});

describe("rowNamesFor and rowNameOf on a database", () => {
  it("names rows in document order, splits and adds-below included, skipping removed rows; a removed row keeps a name", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "Issuer" }).returning().get();
    const add = (ordinal: number, kind: K, source_label: string | null, status?: string) =>
      db
        .insert(requirements)
        .values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `t${ordinal}`, normalized_requirement: `t${ordinal}`, category: "experience", kind, source_label, ...(status ? { status: status as "not_applicable" } : {}) })
        .returning()
        .get().requirement_id;
    const a = add(0, "question", "4.07");
    const gone = add(0, "question", null, "not_applicable");
    const b = add(0, "question", null); // added below 4.07: shares its ordinal ("#1a" before D-433)
    const c = add(1, "question", "4.08");
    const m = rowNamesFor(db, rfp.rfp_id);
    expect(m.get(a)).toBe("4.07");
    expect(m.get(b)).toBe("4.07 · Q1");
    expect(m.get(c)).toBe("4.08");
    expect(m.has(gone)).toBe(false);
    expect(rowNameOf(db, gone)).toBe("4.07 · Q1");
    expect(rowNameOf(db, "nope")).toBeNull();
  });
});

describe("one row, one name on every page (D-433)", () => {
  it("Requirements, Draft, a save toast and Ask's Undo name a row alike; pickers key on the id and show first words", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Corvallis", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
    let ordinal = 0;
    const add = (kind: K, source_label: string | null, text: string) =>
      db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text, category: "experience", kind, heading_level: kind === "heading" ? 1 : null, source_label }).returning().get().requirement_id;
    add("heading", "1", "Service availability");
    const a = add("question", null, "Is there a required timeframe for service availability?");
    add("heading", "1", "Scope of work");
    const b = add("question", null, "What are the service dates?");
    const view = new Map(requirementsView(db, rfp.rfp_id).rows.map((r) => [r.id, r.label] as const));
    const draft = new Map(answerRows(db, rfp.rfp_id, []).map((r) => [r.requirement_id, r.label] as const));
    for (const id of [a, b]) {
      expect(view.get(id)).toBe("1 · Q1");
      expect(draft.get(id)).toBe("1 · Q1");
      expect(questionName(db, id)).toBe("1 · Q1");
      expect(answerName(db, id)).toBe("1 · Q1");
    }
    // Two rows share a name, so a picker's value is the id and its line shows the first words.
    const options = [a, b].map((id) => ({ value: id, label: pickerLabel(view.get(id)!, db.select().from(requirements).all().find((r) => r.requirement_id === id)!.requirement_text, 30) }));
    expect(new Set(options.map((o) => o.value)).size).toBe(2);
    expect(options.map((o) => o.label)).toEqual(["1 · Q1: Is there a required timeframe…", "1 · Q1: What are the service dates?"]);
  });
});

describe("one order on an RFP with no headings (D-433)", () => {
  it("Requirements and Draft list the questions alike: an unnumbered one right after the number it is named after, one with nothing above first", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
    const add = (ordinal: number, source_label: string | null) =>
      db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `t${ordinal}`, normalized_requirement: `t${ordinal}`, category: "experience", kind: "question", source_label }).returning().get().requirement_id;
    const first = add(0, null); // nothing numbered above: "Q1"
    const a = add(1, "1.02");
    const split = add(1, null); // added below 1.02: "1.02 · Q1"
    const b = add(2, "1.10");
    const c = add(3, "1.05"); // numbered out of document order: sorts before 1.10
    const after = add(3, null); // "1.05 · Q1"
    const want = [first, a, split, c, after, b];
    expect(requirementsView(db, rfp.rfp_id).rows.map((r) => r.id)).toEqual(want);
    expect(answerRows(db, rfp.rfp_id, []).map((r) => r.requirement_id)).toEqual(want);
    // The Word response follows document order (D-429 owns that), so there 1.10 still comes before 1.05.
  });
});

describe("expert page names (D-433)", () => {
  const setup = () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "Issuer" }).returning().get();
    let ordinal = 0;
    const add = (source_label: string | null) =>
      db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: ordinal++, requirement_text: "t", normalized_requirement: "t", category: "experience", kind: "question", source_label }).returning().get();
    return { db, add };
  };

  it("a numbered 1.02 and an unnumbered row after it read 1.02 and after 1.02, never two 1.02", () => {
    const { db, add } = setup();
    const numbered = add("1.02");
    const after = add(null);
    expect(packetName(db, numbered)).toEqual({ label: "1.02", signet_named: false });
    expect(packetName(db, after)).toEqual({ label: "after 1.02", signet_named: true });
  });

  it("two unnumbered rows after the same number both read after 1.02 (accepted); with nothing numbered above, no number", () => {
    const { db, add } = setup();
    const first = add(null);
    add("1.02");
    const a = add(null);
    const b = add(null);
    expect(packetName(db, a).label).toBe("after 1.02");
    expect(packetName(db, b).label).toBe("after 1.02");
    expect(packetName(db, first)).toEqual({ label: null, signet_named: true });
  });
});
