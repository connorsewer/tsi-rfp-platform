import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { drain } from "@/lib/chain/queue";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { startConsistency } from "./consistency";
import { applyDraftingNotes } from "./notes";

// D-182: Apply the drafting notes and Make answers agree are work a person starts, charged to them.

const offline = { generate: async () => { throw new Error("offline"); }, judge: async () => { throw new Error("offline"); } } as unknown as AiGateway;

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting", drafting_notes: "Say 24/7 support everywhere." }).returning().get();
  for (const i of [0, 1]) {
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.0${i}`, category: "security", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: `Answer ${i}.`, status: "drafted" }).run();
  }
  return { db, rfp };
}

describe("runs a person starts and pays for", () => {
  it("charges Make answers agree to the person who pressed it", async () => {
    const { db, rfp } = seed();
    expect(startConsistency(db, offline, { rfp_id: rfp.rfp_id, actor_id: "joanna.neal" })).toMatchObject({ ok: true });
    await drain(db);
    expect(db.select().from(S.jobs).get()?.payload).toMatchObject({ actor_id: "joanna.neal", spend_owner: "joanna.neal", via: "button" });
  });

  it("charges Apply the drafting notes to the person who pressed it", async () => {
    const { db, rfp } = seed();
    expect(applyDraftingNotes(db, offline, { rfp_id: rfp.rfp_id, actor_id: "joanna.neal" })).toMatchObject({ ok: true });
    await drain(db);
    expect(db.select().from(S.jobs).get()?.payload).toMatchObject({ spend_owner: "joanna.neal", via: "button" });
  });
});
