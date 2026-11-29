import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import { document_passages, package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { FORMAT_REVERSERS, rfpFormat, setRfpFormat } from "@/lib/response/format";
import { outline, outlineStored } from "@/lib/response/outline";
import { OUTLINE_READ_EVENT, startOutlineRead, writeOutlineRead } from "./outline-step";

function setup() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Toll recovery", issuer_name: "Authority", lifecycle_state: "analysis_in_progress" }).returning().get().rfp_id;
  const file = (name: string, version_status: "current" | "superseded" = "current") =>
    db
      .insert(package_items)
      .values({ rfp_id, source_type: "email_attachment", original_filename: name, normalized_display_name: name, captured_by: "test", storage_reference: name, version_status, document_type: "rfp" })
      .returning()
      .get().package_item_id;
  const rfpFile = file("RFP.pdf");
  const oldFile = file("Old RFP.pdf", "superseded");
  let n = 0;
  const passage = (package_item_id: string, text: string) => {
    const passage_id = `p${++n}`;
    db.insert(document_passages).values({ passage_id, package_item_id, rfp_id, ordinal: n, shape: "paragraph", text, page: 2, locator: `page 2`, anchor: [], style: {}, char_count: text.length }).run();
    return passage_id;
  };
  const p = {
    tabB: passage(rfpFile, "Tab B Technical Response"),
    qB: passage(rfpFile, "B.1 Describe your recovery process."),
    old: passage(oldFile, "This file was replaced."),
  };
  let o = 0;
  const row = (kind: "question" | "heading", text: string, passage_ids: string[]) =>
    db
      .insert(requirements)
      .values({ rfp_id, ordinal: o++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory", passage_ids })
      .returning()
      .get().requirement_id;
  const ids = { tabB: row("heading", "Tab B Technical Response", [p.tabB]), qB: row("question", "Describe your recovery process.", [p.qB]) };
  return { db, rfp_id, ids, p };
}

/** A gateway whose outline read answers with this, by the short ids the model is shown. */
const gatewayOf = (answer: () => Promise<unknown>, seen: string[] = []) =>
  ({
    generate: async (_task: unknown, input: { passages: { text: string } }) => {
      seen.push(input.passages.text);
      return { ai_run_id: "run-1", output: await answer() };
    },
  }) as unknown as Pick<AiGateway, "generate">;

const read = {
  status: "ok",
  failure: null,
  result: {
    deliverables: [
      {
        id: "D1",
        kind: "narrative_word",
        name: "Technical proposal",
        file: null,
        said_in: [],
        items: [
          { id: "I1", kind: "section", words: "Tab B Technical Response", print_words: false, parent: null, order: 0, covers: [], fixed_type: null },
          { id: "I2", kind: "answer", words: "Recovery process", print_words: false, parent: "I1", order: 0, covers: ["P2"], fixed_type: null },
          { id: "I3", kind: "fixed_part", words: "Title page", print_words: false, parent: null, order: 1, covers: [], fixed_type: "title_page" },
        ],
      },
    ],
  },
};

const events = (db: ReturnType<typeof setup>["db"]) => db.select().from(workflow_events).where(eq(workflow_events.event_type, OUTLINE_READ_EVENT)).all();

describe("the outline read at ingestion (D-567 stage 4)", () => {
  it("reads every passage but a superseded file's, and writes the proposal on the rows read from them", async () => {
    const { db, rfp_id, ids } = setup();
    const seen: string[] = [];
    const r = writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => read, seen), rfp_id, "c-1"));
    expect(seen[0]).toBe("<P1|F1 p.2> Tab B Technical Response\n<P2|F1 p.2> B.1 Describe your recovery process.");
    expect(r.status).toBe("written");
    expect(outlineStored(db, rfp_id)).toBe(true);
    const items = outline(db, rfp_id).deliverables[0].items;
    expect(items.find((i) => i.requirement_id === ids.qB)?.parent_id).toBe(items.find((i) => i.kind === "section" && i.words.includes("Technical Response"))?.id);
    expect(items.some((i) => i.kind === "fixed_part" && i.fixed_type === "title_page" && i.by === "signet")).toBe(true);
    const ev = events(db);
    expect(ev.map((e) => [e.actor_id, e.actor_type, (e.metadata as { status: string }).status])).toEqual([["extract.outline", "system", "written"]]);
  });

  it("names a second file of the same name apart, so a deliverable links to the file the read named", async () => {
    const { db, rfp_id } = setup();
    const again = db
      .insert(package_items)
      .values({ rfp_id, source_type: "email_attachment", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "test", storage_reference: "RFP-2.pdf", document_type: "spreadsheet" })
      .returning()
      .get().package_item_id;
    db.insert(document_passages).values({ passage_id: "p9", package_item_id: again, rfp_id, ordinal: 9, shape: "table_row", text: "Price sheet", page: 1, locator: "row 1", anchor: [], style: {}, char_count: 11 }).run();
    const seen: string[] = [];
    const sheet = { ...read, result: { deliverables: [{ id: "D2", kind: "buyer_spreadsheet", name: "Price sheet", file: "F2", said_in: [], items: [] }] } };
    writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => sheet, seen), rfp_id, "c-1"));
    expect(seen[0]).toContain("<P3|F2 p.1> Price sheet");
    expect(outline(db, rfp_id).deliverables.find((d) => d.kind === "buyer_spreadsheet")?.source_package_item_id).toBe(again);
  });

  it("on a second read with nothing new, changes nothing and says so", async () => {
    const { db, rfp_id } = setup();
    writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-1"));
    const again = writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-2"));
    expect(again.status).toBe("unchanged");
  });

  it("never stops the read: a failed call is recorded and the outline stays as the rows give it", async () => {
    const { db, rfp_id } = setup();
    const r = writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => { throw new Error("cap reached"); }), rfp_id, "c-1"));
    expect(r.status).toBe("not_read");
    expect(r.message).toContain("cap reached");
    expect(outlineStored(db, rfp_id)).toBe(false);
    expect(events(db)).toHaveLength(1);
  });

  it("goes on without a read that takes longer than its limit", async () => {
    const { db, rfp_id } = setup();
    const slow = gatewayOf(() => new Promise((resolve) => setTimeout(() => resolve(read), 1_000)));
    const r = writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, slow, rfp_id, "c-1", 20));
    expect(r.status).toBe("not_read");
    expect(outlineStored(db, rfp_id)).toBe(false);
  });

  it("does not call the model when the files have no passages", async () => {
    const { db, rfp_id } = setup();
    db.delete(document_passages).run();
    const seen: string[] = [];
    const r = await startOutlineRead(db, gatewayOf(async () => read, seen), rfp_id, "c-1");
    expect(r.status).toBe("not_read");
    expect(seen).toEqual([]);
  });

  describe("the document format the RFP sets (D-575)", () => {
    /** The read, with a format rule on the narrative, said only in a compliance matrix row. */
    const withRule = (format: Record<string, unknown>) => ({ ...read, result: { deliverables: [{ ...read.result.deliverables[0], format: { font: null, min_size_pt: null, line_spacing: null, margins_in: null, all_text: false, unsure: false, said_in: ["P3"], ...format } }] } });
    const matrixRow = (db: ReturnType<typeof setup>["db"], rfp_id: string) => {
      const file = db.select().from(package_items).where(eq(package_items.original_filename, "RFP.pdf")).get()!.package_item_id;
      db.insert(document_passages).values({ passage_id: "p-matrix", package_item_id: file, rfp_id, ordinal: 3, shape: "table_row", text: "Every page of the narrative shall use Arial at 12 point or larger.", page: 9, locator: "row 4", anchor: [], style: {}, char_count: 67 }).run();
    };

    it("sets the RFP's format as Signet from a rule said only in a matrix row, and Read again keeps a person's choice", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      const rule = withRule({ font: "arial", min_size_pt: 12 });
      expect(writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => rule), rfp_id, "c-1")).status).toBe("written");
      const set = rfpFormat(db, rfp_id);
      expect(set).toMatchObject({ by: "signet", format: { font: "Arial", size_pt: 12, size_scope: "body_text", line_spacing: null, margins_in: null }, said_in: ["p-matrix"] });

      setRfpFormat(db, { actor_id: "nikki.parker", correlation_id: "c-9", via: "button" }, { rfp_id, format: { ...set.format, font: "Times New Roman" }, by: "person" });
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => rule), rfp_id, "c-2"));
      expect(rfpFormat(db, rfp_id)).toMatchObject({ by: "person", format: { font: "Times New Roman" } });
      expect((events(db).at(-1)!.metadata as { format: { status: string } }).format.status).toBe("kept");
    });

    it("drops a value no format takes, sets the rest, and still writes the outline", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      const r = writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => withRule({ font: "Comic Sans", min_size_pt: 40, margins_in: 1 })), rfp_id, "c-1"));
      expect(r.status).toBe("written");
      expect(rfpFormat(db, rfp_id).format).toMatchObject({ font: null, size_pt: null, margins_in: { top: 1, right: 1, bottom: 1, left: 1 } });
      expect((events(db).at(-1)!.metadata as { format: unknown }).format).toEqual({ status: "set", dropped: ["font Comic Sans", "size 40 pt"] });
    });

    it("once a person undoes Signet's format, Read again leaves the template", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      const rule = withRule({ font: "arial", min_size_pt: 12 });
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => rule), rfp_id, "c-1"));
      const set = db.select().from(workflow_events).where(eq(workflow_events.event_type, "response.format_set")).get()!;
      const person = { person_id: "p-1", actor_id: "nikki.parker", role: "writer" as const, via: "ask" as const, correlation_id: "c-9" };
      expect(FORMAT_REVERSERS["response.format_set"](db, set as never, { principal: person, undoes_turn: "t-1" })).toEqual({ ok: true });
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => rule), rfp_id, "c-2"));
      expect(rfpFormat(db, rfp_id).by).toBeNull();
      expect((events(db).at(-1)!.metadata as { format: { status: string } }).format.status).toBe("declined");
    });

    const superseded = (db: ReturnType<typeof setup>["db"], rfp_id: string) => {
      db.update(package_items).set({ version_status: "superseded" }).where(eq(package_items.original_filename, "RFP.pdf")).run();
      const v2 = db.insert(package_items).values({ rfp_id, source_type: "email_attachment", original_filename: "RFP v2.pdf", normalized_display_name: "RFP v2.pdf", captured_by: "test", storage_reference: "RFP v2.pdf", document_type: "rfp" }).returning().get().package_item_id;
      db.insert(document_passages).values({ passage_id: "p-v2", package_item_id: v2, rfp_id, ordinal: 20, shape: "paragraph", text: "B.1 Describe your recovery process.", page: 2, locator: "page 2", anchor: [], style: {}, char_count: 35 }).run();
    };
    const formatEventsOf = (db: ReturnType<typeof setup>["db"]) => db.select().from(workflow_events).where(eq(workflow_events.event_type, "response.format_set")).all();
    const nikki = { person_id: "p-1", actor_id: "nikki.parker", role: "writer" as const, via: "ask" as const, correlation_id: "c-9" };

    it("takes back a rule read from a file since replaced, when the new files state none (PR D)", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => withRule({ font: "arial", min_size_pt: 12 })), rfp_id, "c-1"));
      expect(rfpFormat(db, rfp_id).format.font).toBe("Arial");
      superseded(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-2"));
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: null, size_pt: null }, by: null });
      expect((events(db).at(-1)!.metadata as { format: { status: string } }).format.status).toBe("cleared");
      const cleared = db.select().from(workflow_events).where(eq(workflow_events.event_type, "response.format_set")).all().at(-1)!;
      expect(FORMAT_REVERSERS["response.format_set"](db, cleared as never, { principal: { person_id: "p-1", actor_id: "nikki.parker", role: "writer", via: "ask", correlation_id: "c-9" }, undoes_turn: "t-1" })).toEqual({ ok: true });
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial" }, by: "signet" });
    });

    it("after a person undoes the take-back, Read again leaves Signet's old format and writes nothing (PR D)", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => withRule({ font: "arial", min_size_pt: 12 })), rfp_id, "c-1"));
      superseded(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-2"));
      FORMAT_REVERSERS["response.format_set"](db, formatEventsOf(db).at(-1)! as never, { principal: nikki, undoes_turn: "t-1" });
      const before = formatEventsOf(db).length;
      writeOutlineRead(db, rfp_id, "c-3", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-3"));
      expect(formatEventsOf(db)).toHaveLength(before);
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial" }, by: "signet" });
    });

    it("never takes back a rule whose passages are gone while their file is current (PR D)", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => withRule({ font: "arial", min_size_pt: 12 })), rfp_id, "c-1"));
      db.delete(document_passages).where(eq(document_passages.passage_id, "p-matrix")).run();
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-2"));
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial" }, by: "signet" });
    });

    it("never takes back a Signet format that names no passage (PR D)", async () => {
      const { db, rfp_id } = setup();
      setRfpFormat(db, { actor_id: "extract.outline", correlation_id: "c-0", via: "task" }, { rfp_id, format: { ...rfpFormat(db, rfp_id).format, font: "Arial" }, by: "signet" });
      superseded(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-2"));
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial" }, by: "signet" });
    });

    it("never takes back a person's format, and says it kept it (PR D)", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      setRfpFormat(db, { actor_id: "nikki.parker", correlation_id: "c-0", via: "button" }, { rfp_id, format: { ...rfpFormat(db, rfp_id).format, font: "Calibri" }, by: "person" });
      superseded(db, rfp_id);
      const before = formatEventsOf(db).length;
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => withRule({ font: "arial", min_size_pt: 12 })), rfp_id, "c-2"));
      expect(formatEventsOf(db)).toHaveLength(before);
      expect((events(db).at(-1)!.metadata as { format: { status: string } }).format.status).toBe("kept");
    });

    it("keeps a rule from a file still current when a read misses it (PR D)", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => withRule({ font: "arial", min_size_pt: 12 })), rfp_id, "c-1"));
      writeOutlineRead(db, rfp_id, "c-2", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-2"));
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial", size_pt: 12 }, by: "signet" });
      expect((events(db).at(-1)!.metadata as { format: { status: string } }).format.status).toBe("none");
    });

    it("with several narratives, sets the first one's rule and records the others that differ (PR D)", async () => {
      const { db, rfp_id } = setup();
      matrixRow(db, rfp_id);
      const first = withRule({ font: "arial", min_size_pt: 12 }).result.deliverables[0];
      const second = { ...first, id: "D2", name: "Cost narrative", items: [], format: { ...first.format, font: "Calibri", min_size_pt: 11 } };
      const same = { ...first, id: "D3", name: "Transition plan", items: [] };
      const both = { ...read, result: { deliverables: [first, second, same] } };
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => both), rfp_id, "c-1"));
      expect(rfpFormat(db, rfp_id).format).toMatchObject({ font: "Arial", size_pt: 12 });
      const f = (events(db).at(-1)!.metadata as { format: { status: string; others: { name: string; format: { font: string; size_pt: number } }[] } }).format;
      expect(f.status).toBe("set");
      expect(f.others.map((o) => [o.name, o.format.font, o.format.size_pt])).toEqual([["Cost narrative", "Calibri", 11]]);
    });

    it("leaves the format alone when the RFP sets no rule", async () => {
      const { db, rfp_id } = setup();
      writeOutlineRead(db, rfp_id, "c-1", await startOutlineRead(db, gatewayOf(async () => read), rfp_id, "c-1"));
      expect(rfpFormat(db, rfp_id).by).toBeNull();
      expect((events(db).at(-1)!.metadata as { format: { status: string } }).format.status).toBe("none");
    });
  });
});
