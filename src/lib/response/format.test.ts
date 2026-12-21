import { describe, expect, it } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { TEMPLATE_FORMAT } from "@/lib/export/format/format";
import { FORMAT_REVERSERS, formatFromRfp, formatFromRule, rfpFormat, setRfpFormat, undoFormatSet } from "./format";
import { FORMAT_ACTIONS } from "./format-actions";
import { whatOfChange } from "@/lib/actions/change-words";

const JOANA: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "button", correlation_id: "b-1" };
const SIGNET = { actor_id: "signet.reader", correlation_id: "read-1", via: undefined } as unknown as Principal;
const SET = FORMAT_ACTIONS.set_document_format as unknown as ActionDef;

function setup() {
  const db: Db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-joana", name: "Joana Neal" }).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Debt Collection Services", issuer_name: "Example Toll Authority", line_of_business: "OTHER", lifecycle_state: "drafting" as never }).returning().get().rfp_id;
  return { db, rfp_id };
}

const formatEvents = (db: Db) => db.select().from(S.workflow_events).all().filter((e) => e.event_type === "response.format_set");

describe("the RFP's document format (D-575)", () => {
  it("is the template's until someone sets it", () => {
    const { db, rfp_id } = setup();
    expect(rfpFormat(db, rfp_id)).toEqual({ format: TEMPLATE_FORMAT, by: null, at: null, said_in: [], unsure: false });
  });

  it("keeps what a change leaves out, and says the new format", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(SET, JOANA, { rfp_id, font: "Arial", size_pt: 12 }, { db })).toMatchObject({ ok: true, message: "The response documents use Arial, at least 12 pt." });
    await runAction(SET, JOANA, { rfp_id, line_spacing: 1 }, { db });
    expect(await runAction(SET, JOANA, { rfp_id, reset: true }, { db })).toMatchObject({ ok: true, message: "The response documents use the template font and sizes again." });
    await runAction(SET, JOANA, { rfp_id, font: "Arial", size_pt: 12, line_spacing: 1 }, { db });
    expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial", size_pt: 12, size_scope: "body_text", line_spacing: 1, margins_in: null }, by: "person" });
  });

  it("Undo puts the format before back, and a change made since stays", async () => {
    const { db, rfp_id } = setup();
    await runAction(SET, JOANA, { rfp_id, font: "Arial", size_pt: 12 }, { db });
    await runAction(SET, JOANA, { rfp_id, font: "Times New Roman" }, { db });
    const [first, second] = formatEvents(db);
    const by = { principal: JOANA, undoes_turn: "t-1" };
    expect(FORMAT_REVERSERS["response.format_set"](db, first as never, by)).toMatchObject({ ok: false });
    expect(FORMAT_REVERSERS["response.format_set"](db, second as never, by)).toEqual({ ok: true });
    expect(rfpFormat(db, rfp_id).format.font).toBe("Arial");
    expect(FORMAT_REVERSERS["response.format_set"](db, first as never, by)).toEqual({ ok: true });
    expect(rfpFormat(db, rfp_id).format).toEqual(TEMPLATE_FORMAT);
  });

  it("Signet fills it in only while no person has set it", () => {
    const { db, rfp_id } = setup();
    const arial12 = { ...TEMPLATE_FORMAT, font: "Arial" as const, size_pt: 12 };
    expect(setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet", said_in: ["p-12"] })).toMatchObject({ changed: true });
    expect(rfpFormat(db, rfp_id).by).toBe("signet");
    setRfpFormat(db, JOANA, { rfp_id, format: { ...arial12, font: "Calibri" }, by: "person" });
    expect(setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet" })).toMatchObject({ changed: false });
    expect(rfpFormat(db, rfp_id).format.font).toBe("Calibri");
  });

  it("refuses a font that Word may not have", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(SET, JOANA, { rfp_id, font: "Comic Sans MS" }, { db })).toMatchObject({ ok: false });
    expect(formatEvents(db)).toEqual([]);
  });

  describe("Signet's format, from the RFP (D-575 PR C)", () => {
    const arial12 = { ...TEMPLATE_FORMAT, font: "Arial" as const, size_pt: 12 };
    const passage = (db: Db, rfp_id: string) => {
      const file = db.insert(S.package_items).values({ rfp_id, source_type: "email_attachment", original_filename: "RFP.pdf", normalized_display_name: "RFP.pdf", captured_by: "test", storage_reference: "RFP.pdf", document_type: "rfp" }).returning().get().package_item_id;
      db.insert(S.document_passages).values({ passage_id: "p-12", package_item_id: file, rfp_id, ordinal: 1, shape: "paragraph", text: "Proposals shall use Arial, no smaller than 12 point.", page: 4, locator: "page 4", anchor: [], style: {}, char_count: 52 }).run();
    };

    it("keeps each field a format takes, rounds a size to the half point, and names the rest", () => {
      expect(formatFromRule({ font: "ARIAL ", min_size_pt: 11.25, line_spacing: 1.15, margins_in: 4 })).toEqual({
        format: { font: "Arial", size_pt: 11.5, size_scope: "body_text", line_spacing: 1.15, margins_in: null },
        dropped: ["margins 4 in"],
      });
      expect(formatFromRule({ font: "Comic Sans", min_size_pt: 12, line_spacing: 7, margins_in: 1, all_text: true })).toEqual({
        format: { font: null, size_pt: 12, size_scope: "all_text", line_spacing: null, margins_in: { top: 1, right: 1, bottom: 1, left: 1 } },
        dropped: ["font Comic Sans", "line spacing 7"],
      });
    });

    it("shows the passages it read, whole, while its format stands", () => {
      const { db, rfp_id } = setup();
      passage(db, rfp_id);
      setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet", said_in: ["p-12"], unsure: true });
      expect(formatFromRfp(db, rfp_id)).toEqual({ passages: [{ passage_id: "p-12", text: "Proposals shall use Arial, no smaller than 12 point.", where: "RFP.pdf, page 4" }], unsure: true });
    });

    it("Undo's list says Signet set it from the RFP, and a person's change as before", () => {
      const { db, rfp_id } = setup();
      setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet", said_in: ["p-12"] });
      setRfpFormat(db, JOANA, { rfp_id, format: { ...arial12, font: "Calibri" }, by: "person" });
      const [signet, person] = formatEvents(db);
      expect(whatOfChange([signet as never], String)).toBe("Set the document format from the RFP");
      expect(whatOfChange([person as never], String)).toBe("Set the document format");
      expect(whatOfChange([{ ...signet, metadata: { ...(signet.metadata as object), cleared: true } } as never], String)).toBe("Took back the document format from a replaced file");
    });

    it("once a person undoes Signet's format, Read again leaves the template", () => {
      const { db, rfp_id } = setup();
      setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet", said_in: ["p-12"] });
      const [signet] = formatEvents(db);
      expect(FORMAT_REVERSERS["response.format_set"](db, signet as never, { principal: JOANA, undoes_turn: "t-1" })).toEqual({ ok: true });
      expect(setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet", said_in: ["p-12"] })).toMatchObject({ changed: false });
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: TEMPLATE_FORMAT, by: null });
      expect(formatFromRfp(db, rfp_id)).toBeNull();
    });

    it("Undo on the page of a person's change puts Signet's format and its line back", async () => {
      const { db, rfp_id } = setup();
      passage(db, rfp_id);
      setRfpFormat(db, SIGNET, { rfp_id, format: arial12, by: "signet", said_in: ["p-12"] });
      const r = (await runAction(SET, { ...JOANA, correlation_id: "b-7" }, { rfp_id, font: "Calibri" }, { db })) as { ok: boolean; batch?: string };
      expect(r).toMatchObject({ ok: true, batch: "b-7" });
      expect(formatFromRfp(db, rfp_id)).toBeNull();
      expect(undoFormatSet(db, { ...JOANA, correlation_id: "b-8" }, { rfp_id, batch: "b-7" })).toEqual({ ok: true, message: "The document format is back as it was." });
      expect(rfpFormat(db, rfp_id)).toMatchObject({ format: arial12, by: "signet", said_in: ["p-12"] });
      expect(formatFromRfp(db, rfp_id)?.passages).toHaveLength(1);
      expect(undoFormatSet(db, { ...JOANA, correlation_id: "b-9" }, { rfp_id, batch: "b-7" })).toMatchObject({ ok: false, message: "That change is already undone." });
    });
  });
});
