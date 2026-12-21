import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { practice_rfps, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { markGate } from "./gate-mark";
import { GATES_EXPORT_ACTIONS, gatesFilePath } from "./gates-export-actions";

// D-398: Ask's way to the gate download, the same act as the page's Copy text.
const act = GATES_EXPORT_ACTIONS.gates_export as unknown as ActionDef;
const SARAH: Principal = { person_id: "p-sarah", actor_id: "sarah.sanchez", role: "writer", via: "ask", correlation_id: "turn-1", turn_id: "turn-1" };

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

function setup(): { db: Db; rfp_id: string } {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "FAU College of Medicine - Medical Billing, Coding and Accounts Receivable Management", issuer_name: "FAU", lifecycle_state: "package_ready" }).returning().get();
  ["Company shall keep records for three years.", "Company shall hold general liability insurance."].forEach((text, ordinal) => {
    const row = db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, source_label: String(ordinal + 1), category: ordinal === 0 ? "finance" : "insurance", kind: "instruction", mandatory_level: "mandatory", requirement_text: text, normalized_requirement: text })
      .returning()
      .get();
    markGate(db, { rfp_id: rfp.rfp_id, requirement_id: row.requirement_id, actor_id: "nikki.parker" });
  });
  return { db, rfp_id: rfp.rfp_id };
}
const exports = (db: Db, rfp_id: string) => db.select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).all().filter((e) => e.event_type === "export.gates_exported");

describe("gates_export (D-398)", () => {
  it("is always a card, and says what it makes and that nothing is sent", async () => {
    const { db, rfp_id } = setup();
    const card = await mintCard(db, act, SARAH, { rfp_id, format: "xlsx" });
    if (!card.ok) throw new Error("no card");
    expect(card.says).toBe("Download 2 open gates as Excel, to send to experts by email. Nothing is sent.");
    expect(exports(db, rfp_id)).toHaveLength(0);
  });

  it("Excel: the press gives a download row on this RFP's own route and records nothing until the file downloads", async () => {
    const { db, rfp_id } = setup();
    const card = await mintCard(db, act, SARAH, { rfp_id, group: "finance", format: "xlsx" });
    if (!card.ok) throw new Error("no card");
    const r = await press(db, SARAH, { card_id: card.card_id, decision: "accepted" });
    expect(r).toMatchObject({ ok: true, download: { path: `/rfps/${rfp_id}/requirements/gates-export?format=xlsx&group=finance`, name: "Open Finance gates, FAU College of Medicine (Excel)" } });
    expect((r as { result?: Record<string, unknown> }).result).not.toHaveProperty("download");
    expect(exports(db, rfp_id)).toHaveLength(0);
  });

  it("Text: the press records the copy once and gives the words to copy, kept out of the result", async () => {
    const { db, rfp_id } = setup();
    const card = await mintCard(db, act, SARAH, { rfp_id, format: "text" });
    if (!card.ok) throw new Error("no card");
    const r = (await press(db, SARAH, { card_id: card.card_id, decision: "accepted" })) as { ok: boolean; copy?: string; result?: Record<string, unknown> };
    expect(r.ok).toBe(true);
    expect(r.copy).toContain("Company shall keep records for three years.");
    expect(r.result).not.toHaveProperty("copy_text");
    expect(exports(db, rfp_id)).toHaveLength(1);
    expect(exports(db, rfp_id)[0].reason).toBe("Made 2 open gates as text to copy");
  });

  it("refuses no matches in one sentence, makes no file and records nothing", async () => {
    const { db, rfp_id } = setup();
    expect(await mintCard(db, act, SARAH, { rfp_id, group: "it", format: "docx" })).toMatchObject({ ok: false, message: "No open gates in IT. Choose another department or every gate." });
    expect(exports(db, rfp_id)).toHaveLength(0);
  });

  it("refuses a group name that is not one of the five", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(act, SARAH, { rfp_id, group: "legal", format: "text" }, { db })).toMatchObject({ ok: false });
  });

  it("reads another person's practice RFP as missing", async () => {
    const { db, rfp_id } = setup();
    db.insert(practice_rfps).values({ rfp_id, actor_id: "neil.brooks" }).run();
    expect(await mintCard(db, act, SARAH, { rfp_id, format: "xlsx" })).toMatchObject({ ok: false, message: expect.stringMatching(/that RFP cannot be found/i) });
    expect(await runAction(act, SARAH, { rfp_id, format: "text" }, { db })).toMatchObject({ ok: false });
    expect(exports(db, rfp_id)).toHaveLength(0);
  });

  it("builds the file path from the checked choice alone", () => {
    expect(gatesFilePath({ rfp_id: "r 1", format: "docx" }, { group: "hr", open: false, file: "f_9" })).toBe("/rfps/r%201/requirements/gates-export?format=docx&group=hr&gates=every&file=f_9");
  });
});
