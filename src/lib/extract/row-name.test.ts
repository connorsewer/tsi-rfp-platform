import { eq } from "drizzle-orm";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { requirementsView } from "./requirements-view";
import { REMOVED_STATUS } from "./outline";
import { nameRows, rowName, rowNamer, rowNamesFor } from "./row-name";
import { planMove } from "./move";

type Row = { ordinal: number; kind?: "question" | "heading" | "instruction"; label?: string | null; text?: string; level?: number | null; status?: typeof S.requirements.$inferInsert.status };

function setup(rows: Row[]) {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Test buyer", lifecycle_state: "drafting" }).returning().get();
  const ids = rows.map(
    (r, i) =>
      db
        .insert(S.requirements)
        .values({
          rfp_id: rfp.rfp_id,
          ordinal: r.ordinal,
          source_label: r.label ?? null,
          kind: r.kind ?? "question",
          heading_level: r.kind === "heading" ? (r.level ?? 1) : null,
          status: r.status ?? "unreviewed",
          category: "general",
          requirement_text: r.text ?? `Question ${i}`,
          normalized_requirement: r.text ?? `q${i}`,
        })
        .returning()
        .get().requirement_id,
  );
  return { db, rfp_id: rfp.rfp_id, ids };
}

describe("D-585: one name for a row", () => {
  it("names a question by its restored label, and one with no label by its place, with a letter for a row added beside it", () => {
    const s = setup([
      { ordinal: 0, label: "1.01" },
      { ordinal: 1, label: "1.1" },
      { ordinal: 68 },
      { ordinal: 68 },
      { ordinal: 68 },
    ]);
    const named = rowNamer(s.db, s.rfp_id);
    expect(s.ids.map((id) => named(id))).toEqual(["1.01", "1.10", "#69", "#69a", "#69b"]);
  });

  it("names a heading by its number and words, or its words alone, never by a place", () => {
    const s = setup([
      { ordinal: 0, kind: "heading", label: "2.3", text: "Contractor Duties" },
      { ordinal: 1, kind: "heading", text: "Pricing" },
      { ordinal: 2, kind: "heading", text: "1. Purpose", label: "1" },
    ]);
    const named = rowNamer(s.db, s.rfp_id);
    expect(s.ids.map((id) => named(id))).toEqual(["2.3 Contractor Duties", "Pricing", "1. Purpose"]);
  });

  it("adds a heading's parent when its words repeat in the RFP", () => {
    const s = setup([
      { ordinal: 0, kind: "heading", label: "2.3.1", text: "Placement and Operations", level: 1 },
      { ordinal: 1, kind: "heading", text: "General", level: 2 },
      { ordinal: 2, kind: "heading", label: "2.4", text: "Staffing", level: 1 },
      { ordinal: 3, kind: "heading", text: "General", level: 2 },
      { ordinal: 4, kind: "heading", text: "Background", level: 1 },
    ]);
    const named = rowNamer(s.db, s.rfp_id);
    expect(named(s.ids[1])).toBe("General, under 2.3.1 Placement and Operations");
    expect(named(s.ids[3])).toBe("General, under 2.4 Staffing");
    expect(named(s.ids[4])).toBe("Background");
  });

  it("adds one parent only, even when the parent's words repeat too, so a name never grows", () => {
    const s = setup([
      { ordinal: 0, kind: "heading", text: "Part A", level: 1 },
      { ordinal: 1, kind: "heading", text: "Scope", level: 2 },
      { ordinal: 2, kind: "heading", text: "General", level: 3 },
      { ordinal: 3, kind: "heading", text: "Part B", level: 1 },
      { ordinal: 4, kind: "heading", text: "Scope", level: 2 },
      { ordinal: 5, kind: "heading", text: "General", level: 3 },
    ]);
    const named = rowNamer(s.db, s.rfp_id);
    expect(named(s.ids[1])).toBe("Scope, under Part A");
    expect(named(s.ids[2])).toBe("General, under Scope");
    expect(named(s.ids[5])).toBe("General, under Scope");
  });

  it("clips a heading's words at a word, with an ellipsis, and a whole name to 80 characters", () => {
    const long = "Contractor Duties and Responsibilities for the Operation of Every Toll Facility in the State";
    const s = setup([{ ordinal: 0, kind: "heading", label: "2.3", text: long }]);
    const name = rowNamer(s.db, s.rfp_id)(s.ids[0]);
    expect(name.endsWith("…")).toBe(true);
    expect(name.length).toBeLessThanOrEqual(60);
    expect(long.startsWith(name.slice(4, -1).trimEnd())).toBe(true);
  });

  it("names a removed row with no label by its place, and does not let it take a letter from a live row", () => {
    const s = setup([{ ordinal: 4 }, { ordinal: 4, status: REMOVED_STATUS }, { ordinal: 4 }]);
    const named = rowNamer(s.db, s.rfp_id);
    expect(s.ids.map((id) => named(id))).toEqual(["#5", "#5", "#5a"]);
  });

  it("reads one name through every door: the Requirements page, rowNamer, rowName, rowNamesFor and nameRows", () => {
    const s = setup([
      { ordinal: 0, kind: "heading", label: "1", text: "Scope" },
      { ordinal: 1, label: "1.01" },
      { ordinal: 2, label: "1.1" },
      { ordinal: 68 },
      { ordinal: 68 },
    ]);
    const page = new Map(requirementsView(s.db, s.rfp_id).rows.map((r) => [r.id, r.label] as const));
    const named = rowNamer(s.db, s.rfp_id);
    const all = rowNamesFor(s.db, s.ids);
    const pure = nameRows(s.db.select().from(S.requirements).all());
    for (const id of s.ids.slice(1)) {
      expect(page.get(id)).toBe(named(id));
      expect(rowName(s.db, id)).toBe(named(id));
      expect(all.get(id)).toBe(named(id));
      expect(pure.get(id)).toBe(named(id));
    }
    // The page's number column shows a heading's number; its name carries its words too.
    expect(page.get(s.ids[0])).toBe("1");
    expect(named(s.ids[0])).toBe("1 Scope");
  });

  it("reads the RFP's rows once for a whole list, however many rows it names (Code MUST)", () => {
    const s = setup(Array.from({ length: 77 }, (_, i) => ({ ordinal: i })));
    const reads = countReads(s.db, () => {
      const named = rowNamer(s.db, s.rfp_id);
      for (const id of s.ids) named(id);
    });
    expect(reads).toBe(1);
    // Kept until the outline changes: the next list reads nothing.
    expect(countReads(s.db, () => rowNamer(s.db, s.rfp_id))).toBe(0);
    expect(countReads(s.db, () => rowNamesFor(s.db, s.ids))).toBe(2);
  });

  it("keeps the names after a write that leaves them alone, and names again when a label or a heading's words change", () => {
    const s = setup([{ ordinal: 0, kind: "heading", label: "1", text: "Scope" }, { ordinal: 1, label: "1.1" }, { ordinal: 2 }]);
    const first = rowNamer(s.db, s.rfp_id);
    s.db.update(S.requirements).set({ requirement_text: "Describe the toll system." }).where(eq(S.requirements.requirement_id, s.ids[1])).run();
    expect(rowNamer(s.db, s.rfp_id)(s.ids[1])).toBe(first(s.ids[1]));
    s.db.update(S.requirements).set({ source_label: "1.2" }).where(eq(S.requirements.requirement_id, s.ids[1])).run();
    expect(rowNamer(s.db, s.rfp_id)(s.ids[1])).toBe("1.2");
    s.db.update(S.requirements).set({ requirement_text: "Staffing" }).where(eq(S.requirements.requirement_id, s.ids[0])).run();
    expect(rowNamer(s.db, s.rfp_id)(s.ids[0])).toBe("1 Staffing");
  });

  it("names every heading in a move from the one read of the RFP's rows (D-582)", () => {
    const rfpOf = (n: number) => setup(Array.from({ length: n }, (_, i) => ({ ordinal: i, kind: "heading" as const, text: `Part ${i}` })));
    const readsFor = (n: number) => {
      const s = rfpOf(n);
      return countReads(s.db, () => planMove(s.db, { rfp_id: s.rfp_id, requirement_ids: s.ids.slice(1, -1), under: s.ids[0] }));
    };
    expect(readsFor(40)).toBe(readsFor(4));
  });

  it("gives null for a row that isn't there, and 'That row' from a namer", () => {
    const s = setup([{ ordinal: 0 }]);
    expect(rowName(s.db, "gone")).toBeNull();
    expect(rowNamer(s.db, s.rfp_id)("gone")).toBe("That row");
  });
});

/** How many reads the work runs on this connection; the outline's number a kept read checks (revisions.ts) is not one. */
function countReads(db: Db, work: () => void): number {
  const sqlite = (db as unknown as { $client: { prepare: (sql: string) => unknown } }).$client;
  const prepare = sqlite.prepare.bind(sqlite);
  let n = 0;
  sqlite.prepare = (sql: string) => {
    if (/^\s*select/i.test(sql) && !/record_revisions/.test(sql)) n++;
    return prepare(sql);
  };
  try {
    work();
  } finally {
    sqlite.prepare = prepare;
  }
  return n;
}

/**
 * D-585 scan: no file outside row-name.ts builds a row's name from its place ("#12", "Requirement 12", "Row 12",
 * "Question 12"). Allowed, by name:
 * - src/lib/ask/eval/run.ts: the eval fixture's "RFP#12" key stays on the place, so a key that points at a heading still works.
 * - src/lib/retrieve/embeddings.ts: "<id>#<n>" is a passage's id, not a name.
 * Numbers that are not names (a line in a file, a sort key, a locator) do not match the forms below.
 * The Word and matrix files print a labelled row through printedLabels ("5." keeps its dot); that reads the label, never the place.
 */
describe("D-585 scan", () => {
  const ALLOWED = new Set(["src/lib/extract/row-name.ts", "src/lib/ask/eval/run.ts", "src/lib/retrieve/embeddings.ts"]);
  const FORMS = /(?:#|\b(?:requirement|row|question) )\$\{[^`]*\bordinal\b/i;

  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) return files(p);
      return /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
    });
  }

  it("finds no other place that builds a row's name from its place", () => {
    const found = files("src").flatMap((p) =>
      ALLOWED.has(p)
        ? []
        : readFileSync(p, "utf8")
            .split("\n")
            .flatMap((line, i) => (FORMS.test(line) ? [`${p}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
