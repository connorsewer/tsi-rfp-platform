import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, getTableColumns } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { forgetKept } from "@/lib/domain/kept-per-file";
import { OUTLINE_COLUMNS } from "@/lib/domain/revisions";
import { document_passages, package_items, requirement_gates, requirements, response_items, rfp_opportunities, source_references } from "@/lib/domain/schema";
import { complianceMatrix } from "@/lib/export/compliance-matrix";
import { labelFixer, restoredLabelsOf } from "@/lib/rfp/source-label";
import { wholeFileText } from "@/lib/review/section-gate";
import { outlineFor } from "@/lib/write/answers";
import { destinations } from "./destinations";
import { headingPrints } from "./heading-print";
import { fileOfRows } from "./list-confirm";
import { headingPaths, inDocumentOrder } from "./outline";
import { outlineFiles, outlinePaths, outlineRows } from "./rfp-outline";
import { nameRows, rowNamer, rowNames } from "./row-name";

/** Two files, "1.01" and "1.1" in the first (so "1.1" reads "1.10"), headings, and a section's own gate row. */
function setup(file = ":memory:") {
  const db = openDb(file);
  const rfp = () => db.insert(rfp_opportunities).values({ rfp_name: "Harbor Point", issuer_name: "Harbor Point Authority", lifecycle_state: "package_ready" }).returning().get().rfp_id;
  const [rfp_id, other] = [rfp(), rfp()];
  const item = (name: string) => db.insert(package_items).values({ rfp_id, source_type: "portal_download", normalized_display_name: name, original_filename: name, mime_type: "application/pdf", captured_by: "x", storage_reference: name } as never).returning().get().package_item_id;
  const [a, b] = [item("A.pdf"), item("B.pdf")];
  const passage = (passage_id: string, package_item_id: string) =>
    db.insert(document_passages).values({ passage_id, package_item_id, rfp_id, ordinal: 0, shape: "paragraph", text: passage_id, locator: "p1", anchor: [], style: {}, char_count: 1 } as never).run();
  passage("pa", a);
  passage("pb", b);
  let n = 0;
  const row = (kind: "heading" | "question" | "instruction", label: string | null, text: string, passage_id: string, heading_level: number | null = null) =>
    db.insert(requirements).values({ rfp_id, ordinal: n++, kind, heading_level, source_label: label, requirement_text: text, normalized_requirement: text, category: "general", mandatory_level: "mandatory", passage_ids: [passage_id] }).returning().get().requirement_id;
  const h3 = row("heading", "3", "Scope", "pa", 1);
  const h31 = row("heading", "3.1", "Accounts", "pa", 2);
  const q = row("question", "1.01", "Describe the account system.", "pa");
  const q2 = row("question", "1.1", "Describe the reports.", "pa");
  const h4 = row("heading", "4", "Staffing", "pb", 1);
  const gate = row("instruction", null, wholeFileText("4 Staffing"), "pb");
  const under = row("instruction", null, "The vendor must name its staff.", "pb");
  db.insert(requirement_gates).values({ requirement_id: gate, rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "A term.", confidence: 0.9 }).run();
  return { db, rfp_id, other, a, b, passage, h3, h31, q, q2, h4, gate, under };
}

/** Everything kept with the outline, as each page reads it. */
function kept(db: Db, rfp_id: string) {
  const o = outlineFor(db, rfp_id);
  const rows = inDocumentOrder(db, rfp_id);
  return {
    rows: outlineRows(db, rfp_id),
    files: outlineFiles(db, rfp_id),
    paths: outlinePaths(db, rfp_id),
    names: rowNames(db, rfp_id),
    labels: restoredLabelsOf(db, rfp_id),
    sections: rows.map((r) => [r.requirement_id, o.section(r), o.subsection(r), o.place.get(r.requirement_id)]),
    gates: complianceMatrix(db, rfp_id).rows.map((r) => [r.id, r.ref, r.note]),
  };
}
/** The same from an empty memory. */
function fresh(db: Db, rfp_id: string) {
  forgetKept(db);
  return kept(db, rfp_id);
}
/** What is kept now says what a read from an empty memory says. */
const same = (db: Db, rfp_id: string, why?: string) => {
  const now = kept(db, rfp_id);
  expect(now, why).toEqual(fresh(db, rfp_id));
  return now;
};

describe("an RFP's outline, kept until it changes (D-656)", () => {
  it("is right after a change to any one column of a row, so a rule that reads a new column needs it in the trigger", () => {
    const { db, rfp_id, other, h31, q2, gate } = setup();
    const values: Record<string, unknown> = {
      ordinal: 40, kind: "heading", heading_level: 1, heading_level_by: "a.person", source_label: "9.9", requirement_text: "Other words", passage_ids: '["pb"]', source_reference_ids: '["none"]', status: "not_applicable", rfp_id: other,
    };
    expect(Object.keys(values).sort()).toEqual([...OUTLINE_COLUMNS].sort());
    db.$client.pragma("foreign_keys = OFF");
    db.$client.pragma("ignore_check_constraints = ON");
    for (const id of [h31, q2, gate])
      for (const [column, { dataType }] of Object.entries(getTableColumns(requirements)).filter(([c]) => c !== "requirement_id")) {
        const before = db.$client.prepare(`SELECT "${column}" AS v FROM requirements WHERE requirement_id = ?`).get(id) as { v: unknown };
        const set = (v: unknown) => db.$client.prepare(`UPDATE requirements SET "${column}" = ? WHERE requirement_id = ?`).run(v, id);
        kept(db, rfp_id);
        kept(db, other);
        set(values[column] ?? (typeof before.v === "number" ? before.v + 1 : dataType.includes("json") ? "[]" : `${before.v ?? ""}x`));
        same(db, rfp_id, column);
        same(db, other, column);
        set(before.v);
        same(db, rfp_id, `${column} back`);
      }
  });

  it("is not worked out again after an answer, its approval, a gate's decision or a writer", () => {
    const { db, rfp_id, q, gate } = setup();
    const parts = () => [outlineRows(db, rfp_id), outlineFiles(db, rfp_id), outlinePaths(db, rfp_id), rowNames(db, rfp_id), restoredLabelsOf(db, rfp_id), outlineFor(db, rfp_id).place];
    const first = parts();
    db.insert(response_items).values({ rfp_id, requirement_id: q, version: 1, status: "approved", response_text: "TSI does." }).run();
    db.update(requirements).set({ status: "drafted" }).where(eq(requirements.requirement_id, q)).run();
    db.update(requirements).set({ status: "reviewed", proposed_domain_owner_id: "a.person" }).where(eq(requirements.requirement_id, q)).run();
    db.update(requirement_gates).set({ final_disposition: "pass" }).where(eq(requirement_gates.requirement_id, gate)).run();
    parts().forEach((p, i) => expect(p).toBe(first[i]));
  });

  it("shows a decision on a section's gate at once on the rows under it", () => {
    const { db, rfp_id, gate, under } = setup();
    const state = () => complianceMatrix(db, rfp_id).rows.find((r) => r.id === under)!.state;
    expect(state()).toBe("open");
    db.update(requirement_gates).set({ final_disposition: "pass" }).where(eq(requirement_gates.requirement_id, gate)).run();
    expect(state()).toBe("met");
  });

  it("finds a row's file again after its passages are written or purged, whatever the read times say", () => {
    const { db, rfp_id, b, passage, q } = setup();
    const file = () => outlineFiles(db, rfp_id).get(q);
    const first = file();
    // Read again: the file's passages are replaced, and nothing else about the row changes.
    db.delete(document_passages).where(eq(document_passages.passage_id, "pa")).run();
    expect(file()).toBeNull();
    passage("pa", b);
    expect(file()).toBe(b);
    expect(file()).not.toBe(first);
    same(db, rfp_id);
    db.delete(document_passages).where(eq(document_passages.rfp_id, rfp_id)).run();
    expect(same(db, rfp_id).files.get(q)).toBeNull();
  });

  it("keeps nothing worked out inside a change that is rolled back", () => {
    const { db, rfp_id, q2 } = setup();
    outlineRows(db, rfp_id);
    expect(() =>
      db.transaction((tx) => {
        tx.delete(document_passages).run();
        expect(outlineFiles(tx, rfp_id).get(q2)).toBeNull();
        tx.update(requirements).set({ source_label: "2.4" }).where(eq(requirements.requirement_id, q2)).run();
        expect(rowNamer(tx, rfp_id)(q2)).toBe("2.4");
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    expect(rowNamer(db, rfp_id)(q2)).toBe("1.10");
    expect(labelFixer(db, rfp_id)("1.1")).toBe("1.10");
    same(db, rfp_id);
  });

  it("serves another connection to the same file, also after the one that made it is closed", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "outline-")), "t.sqlite");
    const { db, rfp_id, q, q2, a } = setup(file);
    const rows = outlineRows(db, rfp_id);
    const routes = openDb(file);
    db.$client.close();
    expect(outlineRows(routes, rfp_id)).toBe(rows);
    expect(outlineFiles(routes, rfp_id).get(q)).toBe(a);
    routes.update(requirements).set({ source_label: "2.4" }).where(eq(requirements.requirement_id, q2)).run();
    expect(rowNamer(routes, rfp_id)(q2)).toBe("2.4");
  });

  it("says what the rules say, after any run of edits", () => {
    const { db, rfp_id } = setup();
    let seed = 7;
    const next = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let step = 0; step < 40; step++) {
      const rows = inDocumentOrder(db, rfp_id);
      const r = rows[next(rows.length)]!;
      const edits = [
        { ordinal: next(20) },
        { kind: r.kind === "heading" ? "question" : "heading", heading_level: r.kind === "heading" ? null : 1 + next(3) },
        { requirement_text: `Words ${step}` },
        { source_label: `${next(9)}.${next(9)}` },
      ] as const;
      db.update(requirements).set(edits[next(edits.length)] as never).where(eq(requirements.requirement_id, r.requirement_id)).run();
      const now = inDocumentOrder(db, rfp_id);
      expect(new Map([...outlinePaths(db, rfp_id)].map(([id, p]) => [id, [...p]]))).toEqual(new Map([...headingPaths(now)].map(([id, p]) => [id, p.map((h) => h.requirement_id)])));
      expect(rowNames(db, rfp_id)).toEqual(nameRows(now, fileOfRows(db, rfp_id, now)));
    }
  });

  it("gives places and prints the same answer as their own reads", () => {
    const { db, rfp_id } = setup();
    const rows = inDocumentOrder(db, rfp_id);
    const byId = new Map(rows.map((r) => [r.requirement_id, r] as const));
    const paths = new Map(rows.map((r) => [r.requirement_id, outlinePaths(db, rfp_id).get(r.requirement_id)!.map((h) => byId.get(h)!)] as const));
    expect(destinations(db, rfp_id, undefined, { rows, fileOf: outlineFiles(db, rfp_id), labels: restoredLabelsOf(db, rfp_id), paths })).toEqual(destinations(db, rfp_id));
    expect(headingPrints(db, rfp_id, { rows, paths })).toEqual(headingPrints(db, rfp_id));
  });

  it("reads only tables whose changes the outline's number counts, and citations", () => {
    const { db, rfp_id, q } = setup();
    const ref = db.insert(source_references).values({ source_object_type: "package_item", source_object_id: "f", source_version: "1", locator_type: "page", locator_value: "1", captured_by: "x" } as never).returning().get().source_reference_id;
    db.update(requirements).set({ passage_ids: [], source_reference_ids: [ref] }).where(eq(requirements.requirement_id, q)).run();
    const client = db.$client;
    const at = new Map((client.prepare("SELECT rootpage, tbl_name FROM sqlite_master WHERE rootpage > 0").all() as { rootpage: number; tbl_name: string }[]).map((r) => [r.rootpage, r.tbl_name]));
    const sent = vi.spyOn(client, "prepare");
    // The parts alone: the matrix around the section gates reads much more, and is not kept by this number.
    outlineRows(db, rfp_id);
    outlineFiles(db, rfp_id);
    outlinePaths(db, rfp_id);
    rowNames(db, rfp_id);
    restoredLabelsOf(db, rfp_id);
    outlineFor(db, rfp_id);
    const statements = [...new Set(sent.mock.calls.map(([s]) => s))].filter((s) => /^\s*select/i.test(s));
    sent.mockRestore();
    const read = new Set<string>();
    for (const s of statements)
      for (const op of client.prepare(`EXPLAIN ${s}`).all(...Array(s.split("?").length - 1).fill("x")) as { opcode: string; p2: number }[]) if (op.opcode === "OpenRead" && at.has(op.p2)) read.add(at.get(op.p2)!);
    read.delete("record_revisions");
    expect([...read].sort()).toEqual(["document_passages", "requirements", "source_references"]);
  });
});
