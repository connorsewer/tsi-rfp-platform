import { describe, expect, it } from "vitest";
import { z } from "zod";
import { openDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { startPractice } from "@/lib/tour/practice";
import { checkAction, defineAction } from "./define";
import type { Principal } from "./principal";
import { REFUSALS, sentence } from "./refusals";

// D-132: an act on someone else's practice RFP is refused exactly as an act on an RFP no row has,
// before it reads anything, whoever asks and however (an ASK_ACTS precondition, #524's review).

const who = (actor_id: string, role: Principal["role"], via: Principal["via"]): Principal => ({ person_id: `p-${actor_id}`, actor_id, role, via, correlation_id: "c" });
const noteDef = defineAction({
  name: "test_practice_note",
  title: "Add a note",
  class: "do",
  who: "writer",
  undo: "none",
  input: z.object({ rfp_id: z.string().min(1) }),
  rfp: (i) => i.rfp_id,
  run: () => ({ ok: true, message: "Noted." }),
});

describe("an act on another person's practice RFP", () => {
  const db = openDb(":memory:");
  const practice = startPractice(db, "wendy.one", new Date("2026-10-09T15:00:00Z"));
  const real = db.insert(rfp_opportunities).values({ rfp_name: "Real RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;

  it("is refused as an RFP that isn't there, for every door and role; its own person and a real RFP pass", () => {
    const missing = sentence(REFUSALS.act_rfp_missing());
    for (const p of [who("will.two", "writer", "button"), who("sam.admin", "super_admin", "button"), who("will.two", "writer", "mcp")]) {
      const hidden = checkAction(noteDef, p, { rfp_id: practice }, db);
      expect(hidden, p.actor_id).toEqual(checkAction(noteDef, p, { rfp_id: "00000000-0000-0000-0000-000000000000" }, db));
      expect(hidden).toMatchObject({ ok: false, message: missing });
      expect(checkAction(noteDef, p, { rfp_id: real }, db)).toMatchObject({ ok: true });
    }
    expect(checkAction(noteDef, who("wendy.one", "writer", "button"), { rfp_id: practice }, db)).toMatchObject({ ok: true });
  });
});
