import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { rowNamer } from "@/lib/extract/row-name";
import { labelFixer } from "@/lib/rfp/source-label";
import { latestResponses, latestStatuses } from "./latest-version";
import { keptUntilWrite } from "./write-mark";

function seed(file = ":memory:") {
  const db = openDb(file);
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Test buyer", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, label: string) =>
    db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, kind: "question", status: "unreviewed", category: "general", requirement_text: `Question ${ordinal}`, normalized_requirement: `q${ordinal}` })
      .returning()
      .get().requirement_id;
  // "1.1" beside "1.01" reads as "1.10" (source-label.ts), so a label change shows in both the name and the fixed label.
  const ids = [row(0, "1.01"), row(1, "1.1")];
  return { db, rfp_id: rfp.rfp_id, ids };
}

describe("keptUntilWrite: read once, until the next write", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("reads once while nothing is written, and again after a write on the same connection", () => {
    const { db, rfp_id } = seed();
    let reads = 0;
    const read = () => keptUntilWrite(db, `test|${rfp_id}`, () => ++reads);
    expect([read(), read(), read()]).toEqual([1, 1, 1]);
    db.update(S.rfp_opportunities).set({ rfp_name: "Renamed" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(read()).toBe(2);
  });

  it("reads again after another connection writes to the same file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "write-mark-"));
    dirs.push(dir);
    const file = path.join(dir, "db.sqlite");
    const { db, rfp_id, ids } = seed(file);
    expect(rowNamer(db, rfp_id)(ids[1])).toBe("1.10");
    const other = openDb(file);
    other.update(S.requirements).set({ source_label: "2.4" }).where(eq(S.requirements.requirement_id, ids[1])).run();
    expect(rowNamer(db, rfp_id)(ids[1])).toBe("2.4");
    expect(labelFixer(db, rfp_id)("1.1")).toBe("1.1");
  });

  it("keeps nothing read inside a transaction, so a rolled-back change never shows after it", () => {
    const { db, rfp_id, ids } = seed();
    expect(rowNamer(db, rfp_id)(ids[1])).toBe("1.10");
    expect(() =>
      db.transaction((tx) => {
        tx.update(S.requirements).set({ source_label: "2.4" }).where(eq(S.requirements.requirement_id, ids[1])).run();
        expect(rowNamer(tx, rfp_id)(ids[1])).toBe("2.4");
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    expect(rowNamer(db, rfp_id)(ids[1])).toBe("1.10");
    expect(labelFixer(db, rfp_id)("1.1")).toBe("1.10");
  });

  it("names a row by its new label right after a person changes it", () => {
    const { db, rfp_id, ids } = seed();
    expect(rowNamer(db, rfp_id)(ids[0])).toBe("1.01");
    expect(labelFixer(db, rfp_id)("1.1")).toBe("1.10");
    db.update(S.requirements).set({ source_label: "3.2" }).where(eq(S.requirements.requirement_id, ids[0])).run();
    expect(rowNamer(db, rfp_id)(ids[0])).toBe("3.2");
    // With no "1.01" left, "1.1" is kept as written.
    expect(labelFixer(db, rfp_id)("1.1")).toBe("1.1");
  });
});

describe("latestResponses: each question's newest version only", () => {
  it("reads the newest version, and with approvedOnly drops a question whose newest version is not approved", () => {
    const { db, rfp_id, ids } = seed();
    const answer = (requirement_id: string, version: number, status: "approved" | "drafted", text: string) =>
      db.insert(S.response_items).values({ rfp_id, requirement_id, version, status, response_text: text }).run();
    // Saved out of order, so the newest version is never simply the last row read.
    answer(ids[0], 1, "approved", "First.");
    answer(ids[0], 3, "drafted", "Third.");
    answer(ids[0], 2, "drafted", "Second.");
    answer(ids[1], 2, "approved", "Approved.");
    answer(ids[1], 1, "drafted", "Only draft.");
    const latest = latestResponses(db, rfp_id);
    expect([...latest].map(([id, a]) => [id, a.version, a.response_text])).toEqual([
      [ids[0], 3, "Third."],
      [ids[1], 2, "Approved."],
    ]);
    expect([...latestResponses(db, rfp_id, { approvedOnly: true }).keys()]).toEqual([ids[1]]);
    expect([...latestStatuses(db, rfp_id)].map(([id, s]) => [id, s.version, s.status])).toEqual([
      [ids[0], 3, "drafted"],
      [ids[1], 2, "approved"],
    ]);
  });
});
