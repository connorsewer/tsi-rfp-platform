import { describe, expect, it } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { TEMPLATE_FORMAT } from "@/lib/export/format/format";
import { FORMAT_REVERSERS, rfpFormat, setRfpFormat } from "./format";
import { FORMAT_ACTIONS } from "./format-actions";

const JOANA: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "button", correlation_id: "b-1" };
const SIGNET = { actor_id: "signet.reader", correlation_id: "read-1", via: undefined } as unknown as Principal;
const SET = FORMAT_ACTIONS.set_document_format as unknown as ActionDef;

function setup() {
  const db: Db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-joana", name: "Joana Neal" }).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Debt Collection Services", issuer_name: "Maryland Transportation Authority", line_of_business: "OTHER", lifecycle_state: "drafting" as never }).returning().get().rfp_id;
  return { db, rfp_id };
}

const formatEvents = (db: Db) => db.select().from(S.workflow_events).all().filter((e) => e.event_type === "response.format_set");

describe("the RFP's document format (D-575)", () => {
  it("is the template's until someone sets it", () => {
    const { db, rfp_id } = setup();
    expect(rfpFormat(db, rfp_id)).toEqual({ format: TEMPLATE_FORMAT, by: null, at: null });
  });

  it("keeps what a change leaves out, and says the new format", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(SET, JOANA, { rfp_id, font: "Arial", size_pt: 12 }, { db })).toMatchObject({ ok: true, message: "The response documents print in Arial, at least 12 pt." });
    await runAction(SET, JOANA, { rfp_id, line_spacing: 1 }, { db });
    expect(await runAction(SET, JOANA, { rfp_id, reset: true }, { db })).toMatchObject({ ok: true, message: "The response documents use the template font and sizes again." });
    await runAction(SET, JOANA, { rfp_id, font: "Arial", size_pt: 12, line_spacing: 1 }, { db });
    expect(rfpFormat(db, rfp_id)).toMatchObject({ format: { font: "Arial", size_pt: 12, size_scope: "all_text", line_spacing: 1, margins_in: null }, by: "person" });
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
    const maryland = { ...TEMPLATE_FORMAT, font: "Arial" as const, size_pt: 12 };
    expect(setRfpFormat(db, SIGNET, { rfp_id, format: maryland, by: "signet", said_in: ["p-12"] })).toMatchObject({ changed: true });
    expect(rfpFormat(db, rfp_id).by).toBe("signet");
    setRfpFormat(db, JOANA, { rfp_id, format: { ...maryland, font: "Calibri" }, by: "person" });
    expect(setRfpFormat(db, SIGNET, { rfp_id, format: maryland, by: "signet" })).toMatchObject({ changed: false });
    expect(rfpFormat(db, rfp_id).format.font).toBe("Calibri");
  });

  it("refuses a font that Word may not have", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(SET, JOANA, { rfp_id, font: "Comic Sans MS" }, { db })).toMatchObject({ ok: false });
    expect(formatEvents(db)).toEqual([]);
  });
});
