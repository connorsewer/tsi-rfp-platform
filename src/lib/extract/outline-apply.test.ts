import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { REVERSERS } from "@/lib/actions/reversers";
import { openDb } from "@/lib/domain/db";
import { people, requirement_links, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { outline, rowIds } from "@/lib/response/outline";
import { linkMatrixRow } from "@/lib/export/matrix";
import { applyOutlineOps } from "@/lib/response/outline-ops";
import { outlineOpsFor, proposeFromRead } from "./outline-apply";
import type { OutlineDeliverable, OutlineItem } from "./outline-read";

const WRITER: Principal = { person_id: "p-writer", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "c-1" };
const JOB: Principal = { person_id: "p-writer", actor_id: "writer.one", role: "writer", via: "task", correlation_id: "c-2" };

function setup() {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: WRITER.actor_id, name: "Writer One" }).onConflictDoNothing().run();
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Toll recovery", issuer_name: "Authority", lifecycle_state: "drafting" }).returning().get().rfp_id;
  let n = 0;
  const row = (kind: "question" | "heading" | "instruction", text: string, label: string) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal: n++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory", source_label: label })
      .returning()
      .get().requirement_id;
  const ids = {
    tabA: row("heading", "Tab A Transmittal Letter", "A"),
    qA: row("question", "Provide a transmittal letter.", "A.1"),
    tabB: row("heading", "Tab B Technical Response", "B"),
    qB: row("question", "Describe your recovery process.", "B.1"),
    shallB: row("instruction", "The Contractor shall send monthly reports.", "B.2"),
    qD: row("question", "Anything else?", "D.1"),
    qSheet: row("question", "Fill in the price sheet.", "C.1"),
  };
  return { db, rfp_id, ids };
}

const item = (id: string, over: Partial<OutlineItem>): OutlineItem => ({ id, kind: "answer", words: id, print_words: false, parent: null, order: 0, covers: [], fixed_type: null, ...over });

function readOf(ids: ReturnType<typeof setup>["ids"]): OutlineDeliverable[] {
  return [
    {
      id: "D1",
      kind: "narrative_word",
      name: "Technical Proposal",
      file: null,
      said_in: [],
      items: [
        item("tb", { kind: "section", words: "Tab B Technical Response", order: 0 }),
        // The heading row in covers is not a row an answer takes: it is left out, never refused.
        item("ab", { parent: "tb", words: "Recovery process", covers: [ids.qB, ids.shallB, ids.tabB] }),
        item("tp", { kind: "fixed_part", fixed_type: "title_page", words: "Title page", order: 1 }),
        item("ad", { words: "Anything else", order: 2, covers: [ids.qD] }),
      ],
    },
    { id: "D2", kind: "buyer_spreadsheet", name: "Attachment F Price Sheet", file: "Price.xlsx", said_in: [], items: [item("g", { kind: "grid", words: "Price sheet", covers: [ids.qSheet] })] },
  ];
}

const linkedTo = (db: ReturnType<typeof setup>["db"], rfp_id: string, answer: string) =>
  db
    .select({ id: requirement_links.requirement_id })
    .from(requirement_links)
    .where(and(eq(requirement_links.rfp_id, rfp_id), eq(requirement_links.answered_by_requirement_id, answer), isNull(requirement_links.removed_at)))
    .all()
    .map((l) => l.id);

describe("proposeFromRead (D-567 stage 4)", () => {
  it("writes the read into the outline as Signet, reusing the items read from the rows", () => {
    const { db, rfp_id, ids } = setup();
    const r = proposeFromRead(db, JOB, rfp_id, readOf(ids), (f) => (f === "Price.xlsx" ? "pkg-1" : null));
    expect(r.ok).toBe(true);
    const o = outline(db, rfp_id);
    expect(o.deliverables.map((d) => [d.kind, d.source_package_item_id])).toEqual([["narrative_word", null], ["buyer_spreadsheet", "pkg-1"]]);
    const narrative = o.deliverables[0].items;
    const answer = narrative.find((i) => i.requirement_id === ids.qB)!;
    expect(answer.id).toBe(rowIds.answer(ids.qB));
    expect(answer.parent_id).toBe(rowIds.section(ids.tabB));
    expect(linkedTo(db, rfp_id, ids.qB)).toEqual([ids.shallB]);
    expect(narrative.find((i) => i.kind === "fixed_part" && i.fixed_type === "title_page")).toBeTruthy();
    expect(o.deliverables[1].items.map((i) => [i.kind, i.covers])).toEqual([["grid", [ids.qSheet]]]);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "outline.changed")).all().at(-1)!;
    expect(ev.actor_id).toBe("extract.outline");
  });

  it("is taken back whole by one Undo", () => {
    const { db, rfp_id, ids } = setup();
    const before = outline(db, rfp_id);
    proposeFromRead(db, JOB, rfp_id, readOf(ids), () => null);
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "outline.changed")).all().at(-1)!;
    REVERSERS["outline.changed"]!(db, ev, { principal: WRITER, undoes_turn: "turn-1" });
    expect(outline(db, rfp_id).deliverables.map((d) => d.items.map((i) => [i.id, i.parent_id]))).toEqual(before.deliverables.map((d) => d.items.map((i) => [i.id, i.parent_id])));
    expect(linkedTo(db, rfp_id, ids.qB)).toEqual([]);
  });

  it("never moves an answer a person set out", () => {
    const { db, rfp_id, ids } = setup();
    const d = outline(db, rfp_id).deliverables[0].id;
    expect(applyOutlineOps(db, WRITER, { rfp_id, ops: [{ op: "move", item: { id: rowIds.answer(ids.qD) }, parent: { id: rowIds.section(ids.tabA) }, position: 0 }] }).ok).toBe(true);
    const was = outline(db, rfp_id).deliverables[0].items.find((i) => i.id === rowIds.answer(ids.qD))!;
    expect(was.by).toBe("person");
    proposeFromRead(db, JOB, rfp_id, readOf(ids), () => null);
    const now = outline(db, rfp_id).deliverables.find((x) => x.id === d)!.items.find((i) => i.id === rowIds.answer(ids.qD))!;
    expect([now.parent_id, now.position]).toEqual([was.parent_id, was.position]);
  });

  it("on Read again changes nothing the first read placed", () => {
    const { db, rfp_id, ids } = setup();
    expect(proposeFromRead(db, JOB, rfp_id, readOf(ids), () => null).ok).toBe(true);
    const again = proposeFromRead(db, JOB, rfp_id, readOf(ids), () => null);
    expect(again.ok).toBe(false);
    expect(again.message).toMatch(/Nothing changed/);
  });
  it("on a first read sets out the whole read, even when a person linked a row before the outline was stored", () => {
    const { db, rfp_id, ids } = setup();
    expect(linkMatrixRow(db, WRITER, { rfp_id, requirement_id: ids.shallB, answered_by: ids.qB }).ok).toBe(true);
    expect(proposeFromRead(db, JOB, rfp_id, readOf(ids), () => null).ok).toBe(true);
    const narrative = outline(db, rfp_id).deliverables[0].items;
    expect(narrative.some((i) => i.kind === "fixed_part" && i.fixed_type === "title_page")).toBe(true);
  });

  it("matches a fixed part a document can hold more than one of by its words, and never reuses one twice", () => {
    const stored = (id: string, words: string, fixed_type: "form" | "other", position: number) => ({
      id, parent_id: null, position, kind: "fixed_part" as const, words, label: null, print_words: true, fixed_type, requirement_id: null, level: null, inside: null, bullet: false, joined: false, covers: [], by: "rows" as const,
    });
    const current = {
      rfp_id: "r",
      stored: false,
      deliverables: [{ id: "n:r", kind: "narrative_word" as const, name: "Response", source_package_item_id: null, format: null, items: [stored("fa", "Form A", "form", 0), stored("fb", "Form B", "form", 1), stored("po", "Pricing form", "other", 2)] }],
    };
    const read: OutlineDeliverable[] = [
      {
        id: "D1",
        kind: "narrative_word",
        name: "Response",
        file: null,
        said_in: [],
        items: [
          item("x", { kind: "fixed_part", fixed_type: "form", words: "Form A" }),
          item("y", { kind: "fixed_part", fixed_type: "form", words: "Form B", order: 1 }),
          item("z", { kind: "fixed_part", fixed_type: "other", words: "Signature page", order: 2 }),
        ],
      },
    ];
    const plan = outlineOpsFor(read, current, new Map(), () => null);
    expect([plan.reused, plan.added]).toEqual([2, 1]);
    expect(plan.ops.filter((o) => o.op === "move").map((o) => (o.op === "move" && "id" in o.item ? o.item.id : null))).toEqual(["fa", "fb"]);
    expect(plan.ops.find((o) => o.op === "add")).toMatchObject({ words: "Signature page", fixed_type: "other" });
  });
});
