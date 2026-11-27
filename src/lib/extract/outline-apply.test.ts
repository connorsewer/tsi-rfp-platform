import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { REVERSERS } from "@/lib/actions/reversers";
import { openDb } from "@/lib/domain/db";
import { people, requirement_links, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { outline, rowIds } from "@/lib/response/outline";
import { applyOutlineOps } from "@/lib/response/outline-ops";
import { proposeFromRead } from "./outline-apply";
import type { OutlineDeliverable, OutlineItem } from "./outline-read";

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };
const JOB: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "task", correlation_id: "c-2" };

function setup() {
  const db = openDb(":memory:");
  db.insert(people).values({ person_id: NIKKI.actor_id, name: "Nikki Parker" }).onConflictDoNothing().run();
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
    REVERSERS["outline.changed"]!(db, ev, { principal: NIKKI, undoes_turn: "turn-1" });
    expect(outline(db, rfp_id).deliverables.map((d) => d.items.map((i) => [i.id, i.parent_id]))).toEqual(before.deliverables.map((d) => d.items.map((i) => [i.id, i.parent_id])));
    expect(linkedTo(db, rfp_id, ids.qB)).toEqual([]);
  });

  it("never moves an answer a person set out", () => {
    const { db, rfp_id, ids } = setup();
    const d = outline(db, rfp_id).deliverables[0].id;
    expect(applyOutlineOps(db, NIKKI, { rfp_id, ops: [{ op: "move", item: { id: rowIds.answer(ids.qD) }, parent: { id: rowIds.section(ids.tabA) }, position: 0 }] }).ok).toBe(true);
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
});
