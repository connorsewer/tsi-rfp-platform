import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";

// D-395: the page's two acts, for the person at the button. Another person's practice RFP reads as missing.
const who = vi.hoisted(() => ({ me: { personId: "p-sarah", actorId: "sarah.sanchez", name: "Sarah Sanchez Anderson", email: null, role: "writer" as const } }));
vi.mock("@/lib/shell/me", () => ({ writer: async () => ({ ok: true, me: who.me }) }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { getDb } from "@/lib/domain/db";
import { practice_rfps, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { markGate } from "@/lib/extract/gate-mark";
import { gatesExportText, recordGatesCopy } from "./actions";

function rfpWithGate(name: string) {
  const db = getDb();
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer", lifecycle_state: "package_ready" }).returning().get();
  const row = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "1", category: "finance", kind: "instruction", mandatory_level: "mandatory", requirement_text: "Company shall keep records for three years.", normalized_requirement: "keep records" })
    .returning()
    .get();
  markGate(db, { rfp_id: rfp.rfp_id, requirement_id: row.requirement_id, actor_id: "nikki.parker" });
  return rfp.rfp_id;
}
const copies = (rfp_id: string) => getDb().select().from(workflow_events).where(eq(workflow_events.rfp_id, rfp_id)).all().filter((e) => e.event_type === "export.gates_exported");
const CHOICE = { group: null, open: true, file: null };

describe("gates export acts (D-395)", () => {
  it("gives the text and records the copy on an RFP the person can see", async () => {
    const rfp_id = rfpWithGate("Open RFP");
    expect(await gatesExportText(rfp_id, CHOICE)).toMatchObject({ ok: true, count: 1 });
    expect(await recordGatesCopy(rfp_id, CHOICE)).toEqual({ ok: true });
    expect(copies(rfp_id)).toHaveLength(1);
  });

  it("refuses a second person's practice RFP as missing, and records nothing", async () => {
    const rfp_id = rfpWithGate("Neil's practice RFP");
    getDb().insert(practice_rfps).values({ rfp_id, actor_id: "neil.brooks" }).run();
    expect(await gatesExportText(rfp_id, CHOICE)).toEqual({ ok: false, message: "That RFP cannot be found." });
    expect(await recordGatesCopy(rfp_id, CHOICE)).toEqual({ ok: false });
    expect(copies(rfp_id)).toHaveLength(0);
  });

  it("refuses an RFP that is not there in the same words", async () => {
    expect(await gatesExportText("nope", CHOICE)).toEqual({ ok: false, message: "That RFP cannot be found." });
    expect(await recordGatesCopy("nope", CHOICE)).toEqual({ ok: false });
  });
});
