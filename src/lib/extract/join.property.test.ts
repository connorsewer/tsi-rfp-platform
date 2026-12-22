import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { people, requirements, rfp_opportunities } from "@/lib/domain/schema";
import type { Principal } from "@/lib/actions/principal";
import { joinRows, splitRow } from "./edit";
import { inDocumentOrder } from "./outline";
import { unjoinRows } from "./requirement-undo";

/**
 * Join rows and Split, for any rows with no work on them: it always joins, however long the rows are together (D-577);
 * the kept row holds every picked row's words in list order, lines included (D-350); and Undo gives back
 * the rows exactly as they were. Split is never refused at any word of any row, however long (D-538),
 * and its two parts hold the row's words.
 */

const word = fc.constantFrom("Supplier", "shall", "keep", "records", "of", "every", "account", "for", "seven", "years", "$5,000,000", "(a)");
const line = fc.array(word, { minLength: 1, maxLength: 12 }).map((ws) => ws.join(" "));
/** Some rows are long tables of many lines, as a sheet or a schedule can be. */
const text = fc.oneof(
  { weight: 4, arbitrary: fc.array(line, { minLength: 1, maxLength: 3 }).map((ls) => ls.join("\n")) },
  { weight: 1, arbitrary: fc.integer({ min: 50, max: 400 }).map((n) => `Name | What it says | When\n${"Weekly count | Items in and out. | Every Monday\n".repeat(n)}`.trimEnd()) },
);

const case_ = fc
  .array(text, { minLength: 2, maxLength: 7 })
  .chain((rows) => fc.tuple(fc.constant(rows), fc.shuffledSubarray([...rows.keys()], { minLength: 2 })));

const writer: Principal = { person_id: "p-writer", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "c-page" };
const texts = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((r) => r.requirement_text);
const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Each generated case opens its own database; it is closed when the case ends. */
const open: Db[] = [];
const fresh = () => {
  const db = openDb(":memory:");
  open.push(db);
  return db;
};
const closeAll = () => {
  for (const db of open.splice(0)) db.$client.close();
};

describe("Join rows, for any rows", () => {
  it("joins any picked rows whatever their length, keeps every word and line in list order, and Undo restores them", () => {
    fc.assert(
      fc.property(case_, ([rows, picked]) => {
        const db = fresh();
        db.insert(people).values({ person_id: "writer.one", name: "Writer One" }).run();
        const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Invented bid", issuer_name: "Invented County", lifecycle_state: "drafting" }).returning().get();
        const ids = rows.map(
          (t, i) =>
            db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: t, normalized_requirement: t, category: "general", kind: "instruction", mandatory_level: "mandatory", source_label: null, source_reference_ids: [`ref-${i}`] }).returning().get().requirement_id,
        );
        const before = texts(db, rfp.rfp_id);
        const r = joinRows(db, { rfp_id: rfp.rfp_id, requirement_ids: picked.map((i) => ids[i]), actor_id: "writer.one" });
        expect(r.ok, r.message).toBe(true);

        const order = [...picked].sort((a, b) => a - b);
        const after = texts(db, rfp.rfp_id);
        expect(after).toHaveLength(rows.length - picked.length + 1);
        const joined = after[order[0]];
        expect(words(joined)).toEqual(order.flatMap((i) => words(rows[i])));
        // Every line the rows had is still a line of the joined row.
        for (const i of order) for (const l of rows[i].split("\n")) expect(joined).toContain(l);

        expect(unjoinRows(db, writer, { rfp_id: rfp.rfp_id, batch: r.batch! }).ok).toBe(true);
        expect(texts(db, rfp.rfp_id)).toEqual(before);
      }).afterEach(closeAll),
      { numRuns: 60 },
    );
  }, 60_000);

  it("splits any row at any word, however long the row, and the two parts hold the row's words", () => {
    fc.assert(
      fc.property(
        // A row of one word has nowhere to split, so every row here has two words or more.
        text
          .filter((t) => /\S\s+\S/.test(t))
          .chain((t) => fc.tuple(fc.constant(t), fc.constantFrom(...[...t.matchAll(/\s(?=\S)/g)].map((m) => m.index + 1)))),
        fc.constantFrom("instruction", "question", "boilerplate"),
        ([t, at], kind) => {
          const db = fresh();
          db.insert(people).values({ person_id: "writer.one", name: "Writer One" }).run();
          const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Invented bid", issuer_name: "Invented County", lifecycle_state: "drafting" }).returning().get();
          const row = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: t, normalized_requirement: t, category: "general", kind: "instruction", mandatory_level: "mandatory" }).returning().get();
          const r = splitRow(db, { rfp_id: rfp.rfp_id, requirement_id: row.requirement_id, at, first_kind: "instruction", second_kind: kind, actor_id: "writer.one" });
          expect(r.ok, r.message).toBe(true);
          const parts = texts(db, rfp.rfp_id);
          expect(parts).toHaveLength(2);
          expect(parts.flatMap(words)).toEqual(words(t));
        },
      ).afterEach(closeAll),
      { numRuns: 100 },
    );
  }, 60_000);
});
