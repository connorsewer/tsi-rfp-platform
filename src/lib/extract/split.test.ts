import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { addRequirement, editRequirement, splitRow } from "./edit";
import { splitPreview } from "./requirement-previews";
import { inDocumentOrder } from "./outline";
import { touchedRequirementIds } from "./reread";
import { unsplitRow } from "./requirement-undo";
import type { Principal } from "@/lib/actions/principal";

/** D-262 on RIHCA's rows as the reader joined them before D-260. Undo this turn is held in `ask/undo.test.ts`. */
function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "RIHCA", issuer_name: "RIHCA", lifecycle_state: "drafting" }).returning().get();
  const row = (ordinal: number, text: string, kind: string, label: string | null) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "general", kind: kind as "question", mandatory_level: "mandatory", source_label: label, proposed_domain_owner_id: kind === "question" ? "p-aa" : null }).returning().get();
  const lead = row(0, "Proposal Requirements Interested vendors must submit the following:", "heading", "5");
  const overview = row(1, "Organizational Overview Description of the organization, including mission, years in operation, and relevant service lines.", "question", "A");
  const summary = row(2, "Summary of experience providing coding, documentation, and audit services to CHCs.", "question", null);
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: overview.requirement_id, response_text: "TSI has served CHCs since 2009." }).run();
  return { db, rfp_id: rfp.rfp_id, lead, overview, summary };
}

const order = (db: Db, rfp_id: string) => inDocumentOrder(db, rfp_id).map((r) => [r.source_label, r.kind, r.heading_level, r.requirement_text.slice(0, 40)]);

describe("splitRow", () => {
  it("splits a heading off a question with a draft: the question keeps its row, draft and owner, the heading goes above with the buyer's number", () => {
    const { db, rfp_id, overview } = setup();
    db.update(requirements).set({ passage_ids: ["p-overview"] }).where(eq(requirements.requirement_id, overview.requirement_id)).run();
    const r = splitRow(db, { rfp_id, requirement_id: overview.requirement_id, second_starts: "Description of", first_kind: "heading", first_level: 2, second_kind: "question", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, requirement_id: overview.requirement_id });
    expect(order(db, rfp_id)).toEqual([
      ["5", "heading", null, "Proposal Requirements Interested vendors"],
      ["A", "heading", 2, "Organizational Overview"],
      [null, "question", null, "Description of the organization, includi"],
      [null, "question", null, "Summary of experience providing coding, "],
    ]);
    const kept = db.select().from(requirements).all().find((x) => x.requirement_id === overview.requirement_id)!;
    expect(kept).toMatchObject({ kind: "question", proposed_domain_owner_id: "p-aa", source_label: null });
    expect([inDocumentOrder(db, rfp_id)[1].passage_ids, kept.passage_ids]).toEqual([["p-overview"], ["p-overview"]]);
    expect(db.select().from(response_items).all()[0].requirement_id).toBe(overview.requirement_id);
    // Both rows are a person's, so Read again keeps them.
    const touched = touchedRequirementIds(db, rfp_id);
    for (const x of inDocumentOrder(db, rfp_id).slice(1, 3)) expect(touched.has(x.requirement_id)).toBe(true);
  });

  it("splits a heading's paragraph off below it, after a row someone added under it, and the heading keeps how it prints", () => {
    const { db, rfp_id, lead } = setup();
    db.update(requirements).set({ heading_print: "inside" }).where(eq(requirements.requirement_id, lead.requirement_id)).run();
    addRequirement(db, { rfp_id, actor_id: "nikki.parker", text: "A row added below.", mandatory_level: "informational", kind: "boilerplate", after: lead.requirement_id });
    const r = splitRow(db, { rfp_id, requirement_id: lead.requirement_id, at: "Proposal Requirements ".length, first_kind: "heading", first_level: 1, second_kind: "instruction", actor_id: "nikki.parker" });
    expect(r.ok).toBe(true);
    expect(order(db, rfp_id).slice(0, 4)).toEqual([
      ["5", "heading", 1, "Proposal Requirements"],
      [null, "instruction", null, "Interested vendors must submit the follo"],
      [null, "boilerplate", null, "A row added below."],
      ["A", "question", null, "Organizational Overview Description of t"],
    ]);
    const rows = inDocumentOrder(db, rfp_id);
    expect([rows[0].heading_print, rows[1].heading_print]).toEqual(["inside", null]);
  });

  it("refuses a split that would leave a drafted question with no question part, or no words, or an unclear place", () => {
    const { db, rfp_id, overview, summary } = setup();
    const at = (input: Partial<Parameters<typeof splitRow>[1]>) => splitRow(db, { rfp_id, requirement_id: overview.requirement_id, first_kind: "heading", first_level: 2, second_kind: "boilerplate", actor_id: "nikki.parker", ...input }).message;
    expect(at({ second_starts: "Description of" })).toBe("It has a draft answer, so one part has to stay a question.");
    expect(at({ second_starts: "Organizational" })).toBe('"Organizational" does not start a word in this row, past its first.');
    expect(at({ second_starts: "o", second_kind: "question" })).toBe('"o" appears 3 times in this row. Quote more of the words the second row starts with.');
    expect(at({ at: 3, second_kind: "question" })).toBe("Choose the word the second row starts with.");
    expect(splitRow(db, { rfp_id, requirement_id: summary.requirement_id, second_starts: "Summary", first_kind: "heading", first_level: 1, second_kind: "question", actor_id: "x" }).ok).toBe(false);
    expect(db.select().from(workflow_events).all()).toHaveLength(0);
  });

  it("is taken back from the page's toast: one row again, in its place, until someone works on the new row", () => {
    const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };
    const { db, rfp_id, overview } = setup();
    db.update(requirements).set({ second_read_kind: "instruction" }).where(eq(requirements.requirement_id, overview.requirement_id)).run();
    const before = order(db, rfp_id);
    const r = splitRow(db, { rfp_id, requirement_id: overview.requirement_id, second_starts: "Description of", first_kind: "heading", first_level: 2, second_kind: "question", actor_id: "nikki.parker" });
    expect(r.message).toBe("A split in two: a Heading 2, then a question. 1 other row now has a new # name.");
    expect(unsplitRow(db, nikki, { rfp_id, batch: r.batch! })).toEqual({ ok: true, message: "A is one row again. 1 row has its # name back." });
    expect(order(db, rfp_id)).toEqual(before);
    expect(db.select().from(requirements).where(eq(requirements.requirement_id, overview.requirement_id)).get()?.second_read_kind).toBe("instruction");
    expect(unsplitRow(db, nikki, { rfp_id, batch: r.batch! }).message).toBe("That split is already undone.");

    const again = splitRow(db, { rfp_id, requirement_id: overview.requirement_id, second_starts: "Description of", first_kind: "heading", first_level: 2, second_kind: "question", actor_id: "nikki.parker" });
    const heading = inDocumentOrder(db, rfp_id)[1];
    db.update(requirements).set({ requirement_text: "Organizational Overview." }).where(eq(requirements.requirement_id, heading.requirement_id)).run();
    expect(unsplitRow(db, nikki, { rfp_id, batch: again.batch! })).toEqual({ ok: false, message: "A Organizational Overview. has changed since, so it stays as it is now." });
    expect(inDocumentOrder(db, rfp_id)).toHaveLength(4);
  });
});

/** Joana's #377 (11-17): the reader keeps a buyer's long clause whole, so a row can hold more than a person may write. */
describe("a row longer than a person may write", () => {
  const clause = (n: number) => Array.from({ length: n }, (_, i) => `Clause ${i} binds the Receiving Party.`).join(" ");
  function long() {
    const { db, rfp_id } = setup();
    const text = `${clause(400)} The Parties acknowledge a breach. ${clause(400)}`;
    const row = db.insert(requirements).values({ rfp_id, ordinal: 3, requirement_text: text, normalized_requirement: text, category: "general", kind: "instruction", mandatory_level: "informational" }).returning().get();
    return { db, rfp_id, row };
  }

  it("splits, though each part is still longer than a person may write, because a part is never longer than the row", () => {
    const { db, rfp_id, row } = long();
    expect(row.requirement_text.length).toBeGreaterThan(2 * 8000);
    const input = { rfp_id, requirement_id: row.requirement_id, second_starts: "The Parties acknowledge", first_kind: "instruction", second_kind: "instruction" };
    expect(splitPreview(db, input)).toHaveProperty("says");
    expect(splitRow(db, { ...input, actor_id: "joana" }).ok).toBe(true);
    const parts = inDocumentOrder(db, rfp_id).slice(3).map((r) => r.requirement_text);
    expect(parts.map((t) => t.length > 8000)).toEqual([true, true]);
    expect(parts.join(" ")).toBe(row.requirement_text);
  });

  it("takes a correction that does not make it longer, and refuses one that does", () => {
    const { db, rfp_id, row } = long();
    const edit = (text: string) => editRequirement(db, { rfp_id, requirement_id: row.requirement_id, actor_id: "joana", text, kind: "boilerplate", mandatory_level: "informational" });
    expect(edit(row.requirement_text).ok).toBe(true);
    expect(edit(`${row.requirement_text} More words.`).message).toBe("That is too long for one question. Split it into parts.");
    // The page's form sends line breaks as \r\n: the same words are not longer.
    const lines = row.requirement_text.replace(/\. /g, ".\n");
    db.update(requirements).set({ requirement_text: lines }).where(eq(requirements.requirement_id, row.requirement_id)).run();
    expect(edit(lines.replace(/\n/g, "\r\n")).ok).toBe(true);
  });
});
