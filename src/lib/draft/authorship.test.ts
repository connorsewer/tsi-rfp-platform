import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { ai_runs, proposed_changes, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { decideProposed, propose } from "@/lib/changes/proposed";
import { editResponse, restoreVersion, writeResponse } from "@/lib/review/states";
import { isUntouchedAi, untouchedAi } from "./authorship";

const A = "9281c018-9216-40bc-92c6-03d41211f61d";
const AI_WORDS = `TSI enforces MFA for every account. [${A}]`;

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe MFA.", normalized_requirement: "mfa", category: "security", source_label: "4.02" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, requirement_id: req.requirement_id };
}

/** What draft.ts writes: a version with the run's id and no person's name on it. */
function drafted(db: Db, rfp_id: string, requirement_id: string, text = AI_WORDS, version = 1, run = "run-1") {
  return db.insert(response_items).values({ rfp_id, requirement_id, version, response_text: text, status: "drafted", ai_run_id: run }).returning().get();
}

const edit = (db: Db, response_item_id: string, response_text: string) => {
  const r = editResponse(db, { response_item_id, response_text, actor_id: "nikki.parker" });
  if (!r.ok) throw new Error(r.error);
  return r.response_item;
};

describe("untouchedAi (G-28)", () => {
  it("marks a fresh draft", () => {
    const { db, rfp_id, requirement_id } = seed();
    const v1 = drafted(db, rfp_id, requirement_id);
    expect(untouchedAi(db, rfp_id)).toEqual(new Set([v1.response_item_id]));
    expect(isUntouchedAi(db, v1.response_item_id)).toBe(true);
  });

  it("does not mark a person's edit", () => {
    const { db, rfp_id, requirement_id } = seed();
    const v1 = drafted(db, rfp_id, requirement_id);
    const v2 = edit(db, v1.response_item_id, `TSI enforces MFA for all accounts. [${A}]`);
    expect(untouchedAi(db, rfp_id).size).toBe(0);
    expect(isUntouchedAi(db, v2.response_item_id)).toBe(false);
    // The drafter's version is no longer current, so it isn't marked either.
    expect(isUntouchedAi(db, v1.response_item_id)).toBe(false);
  });

  it("marks again when a person types and then puts the drafter's words back", () => {
    const { db, rfp_id, requirement_id } = seed();
    const v1 = drafted(db, rfp_id, requirement_id);
    const v2 = edit(db, v1.response_item_id, "Something else entirely.");
    const v3 = edit(db, v2.response_item_id, AI_WORDS);
    expect(v3.edited_by).toBe("nikki.parker");
    expect(untouchedAi(db, rfp_id)).toEqual(new Set([v3.response_item_id]));
  });

  it("marks a restored AI version, not a restored person's version", () => {
    const { db, rfp_id, requirement_id } = seed();
    const v1 = drafted(db, rfp_id, requirement_id);
    const v2 = edit(db, v1.response_item_id, "A person's words.");
    const back = restoreVersion(db, { response_item_id: v1.response_item_id, actor_id: "connor.laughlin" });
    if (!back.ok) throw new Error(back.error);
    expect(untouchedAi(db, rfp_id)).toEqual(new Set([back.response_item.response_item_id]));

    const again = restoreVersion(db, { response_item_id: v2.response_item_id, actor_id: "connor.laughlin" });
    if (!again.ok) throw new Error(again.error);
    expect(untouchedAi(db, rfp_id).size).toBe(0);
  });

  it("edit and approve: not marked when the words changed, marked when they are the same words", () => {
    const changed = seed();
    const c1 = drafted(changed.db, changed.rfp_id, changed.requirement_id);
    edit(changed.db, c1.response_item_id, `TSI enforces MFA for every user. [${A}]`);
    expect(untouchedAi(changed.db, changed.rfp_id).size).toBe(0);

    // The editor saved the same words: only the spacing and a curled quote differ.
    const same = seed();
    const s1 = drafted(same.db, same.rfp_id, same.requirement_id, "TSI's MFA covers every account.");
    const s2 = edit(same.db, s1.response_item_id, "TSI’s MFA  covers every account.\n");
    expect(untouchedAi(same.db, same.rfp_id)).toEqual(new Set([s2.response_item_id]));
  });

  it("never marks a person-written answer", () => {
    const { db, rfp_id, requirement_id } = seed();
    const w = writeResponse(db, { rfp_id, requirement_id, response_text: AI_WORDS, actor_id: "nikki.parker" });
    if (!w.ok) throw new Error(w.error);
    expect(w.response_item.ai_run_id).toBeNull();
    expect(untouchedAi(db, rfp_id).size).toBe(0);
  });

  it("does not mark a Last-time copy", () => {
    const { db, rfp_id, requirement_id } = seed();
    // last-time.ts: the earlier bid's words, under the person who reused them, with no run.
    db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: AI_WORDS, status: "drafted", edited_by: "nikki.parker", change_history: [{ at: "2026-10-01T00:00:00.000Z", actor_id: "nikki.parker", action: "reused" }] }).run();
    expect(untouchedAi(db, rfp_id).size).toBe(0);
  });

  it("marks an accepted AI proposal left as proposed, not one edited before accepting", () => {
    for (const editedFirst of [false, true]) {
      const { db, rfp_id, requirement_id } = seed();
      const v1 = edit(db, drafted(db, rfp_id, requirement_id).response_item_id, "A person's words.");
      const proposed = "TSI requires MFA on every account, with TOTP or FIDO2.";
      propose(db, {
        rfp_id,
        source: "notes",
        actor_id: "drafting.notes",
        proposals: [{ target_type: "response_item", target_id: requirement_id, base_version: v1.version, base_text: v1.response_text, current_version: v1.version, proposed_text: proposed, ai_run_id: "run-2" }],
      });
      const change = db.select().from(proposed_changes).get()!;
      const r = decideProposed(db, { change_id: change.proposed_change_id, decision: "accepted", actor_id: "nikki.parker", edited_text: editedFirst ? `${proposed} Always.` : null });
      if (!r.ok) throw new Error(r.message);
      expect(untouchedAi(db, rfp_id).size).toBe(editedFirst ? 0 : 1);
    }
  });

  it("does not mark an empty answer or one sent back for a source", () => {
    const empty = seed();
    drafted(empty.db, empty.rfp_id, empty.requirement_id, "   ");
    expect(untouchedAi(empty.db, empty.rfp_id).size).toBe(0);

    const sent = seed();
    const v1 = drafted(sent.db, sent.rfp_id, sent.requirement_id);
    sent.db.update(response_items).set({ status: "needs_source" }).where(eq(response_items.response_item_id, v1.response_item_id)).run();
    expect(untouchedAi(sent.db, sent.rfp_id).size).toBe(0);
  });

  it("still marks when the run and its events are gone (G-11 retention)", () => {
    const { db, rfp_id, requirement_id } = seed();
    db.insert(ai_runs)
      .values({ ai_run_id: "run-gone", correlation_id: "c", task_id: "AI-TASK-009", task_version: "1", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok" })
      .run();
    const v1 = drafted(db, rfp_id, requirement_id, AI_WORDS, 1, "run-gone");
    recordEvent(db, { correlation_id: "c", rfp_id, event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "response_item", related_object_id: v1.response_item_id });
    // The events gone behind the app's back: the append-only trigger (G-10a) has to be dropped for that.
    db.run(sql`drop trigger workflow_events_no_delete`);
    db.delete(workflow_events).run();
    db.delete(ai_runs).run();
    expect(untouchedAi(db, rfp_id)).toEqual(new Set([v1.response_item_id]));
  });
});

