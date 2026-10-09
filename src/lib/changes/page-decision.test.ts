import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import * as S from "@/lib/domain/schema";

// Oversight M1 on #387: a page's decision reaches `decideProposed` field by field, so nothing else a request carries lands on the record.
const jar = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name in jar.cookies ? { name, value: jar.cookies[name] } : undefined) }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { decideLibraryChange } from "@/app/content/actions";
import { decideRfpChange } from "@/app/rfps/[rfp_id]/drafting/actions";
import { getDb } from "@/lib/domain/db";
import { batch, pageDecision, propose, SEEN_UNKNOWN, type DecisionInput } from "./proposed";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("SIGN_IN", "");
  vi.stubEnv("SITE_PASSWORD", "");
  vi.stubEnv("ADMIN_PASSWORD", "");
});

/** A request as a page could post it, with fields the action's type doesn't name. */
const forged = (change_id: string) => ({ change_id, decision: "rejected", note: "Withdrawn when its turn was undone.", undoes_turn: "turn-x", rfp_id: "other", actor_id: "someone.else", who: { ids: ["x"], role: "super_admin" } }) as unknown as DecisionInput;

function answerChange() {
  const db = getDb();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Decide test", issuer_name: "Issuer", lifecycle_state: "drafting", submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).run();
  const change = batch(db, propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1, proposed_text: "We use role-based access control." }] }))[0];
  return { rfp_id, change };
}

/** The rejection event the decision wrote, on the change's answer or entry. */
const rejection = (target_id: string) =>
  getDb()
    .select()
    .from(S.workflow_events)
    .where(and(eq(S.workflow_events.event_type, "proposed_change.rejected"), eq(S.workflow_events.related_object_id, target_id)))
    .get()!;

describe("a decision from a page", () => {
  it("never carries a stray undoes_turn, note or actor into the record (Draft › Changes)", async () => {
    const { rfp_id, change } = answerChange();
    expect(await decideRfpChange(rfp_id, forged(change.proposed_change_id))).toMatchObject({ ok: true });
    const row = getDb().select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, change.proposed_change_id)).get()!;
    expect(row).toMatchObject({ decision: "rejected", note: null });
    expect(row.decided_by).not.toBe("someone.else");
    const e = rejection(change.target_id);
    expect(e.metadata.undoes_turn).toBeUndefined();
    expect(e.reason).not.toBe("Withdrawn when its turn was undone.");
    expect(e.actor_id).not.toBe("someone.else");
  });

  it("never carries them from the library's changes either", async () => {
    const db = getDb();
    const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Recovery rates", content_text_or_reference: "We recover 31%.", origin: "responsive_export", content_hash: "r" }).returning().get();
    const change = batch(db, propose(db, { rfp_id: null, source: "writer", actor_id: "neil.brooks", proposals: [{ target_type: "content_item", target_id: entry.content_item_id, base_version: 1, base_text: "We recover 31%.", current_version: 1, proposed_text: "We recover 34%." }] }))[0];
    expect(await decideLibraryChange(forged(change.proposed_change_id))).toMatchObject({ ok: true });
    expect(rejection(entry.content_item_id).metadata.undoes_turn).toBeUndefined();
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, change.proposed_change_id)).get()!.note).toBeNull();
  });

  it("refuses a version past the latest with the same sentence a press gets, on Draft › Changes and the library", async () => {
    const { rfp_id, change } = answerChange();
    expect(await decideRfpChange(rfp_id, { change_id: change.proposed_change_id, decision: "accepted", seen_version: 5 })).toEqual({ ok: false, message: SEEN_UNKNOWN("answer") });
    expect(getDb().select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, change.proposed_change_id)).get()!.decision).toBe("pending");
    const db = getDb();
    const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Hours", content_text_or_reference: "We answer 24/7.", origin: "responsive_export", content_hash: "h" }).returning().get();
    const words = batch(db, propose(db, { rfp_id: null, source: "writer", actor_id: "neil.brooks", proposals: [{ target_type: "content_item", target_id: entry.content_item_id, base_version: 1, base_text: "We answer 24/7.", current_version: 1, proposed_text: "We answer around the clock." }] }))[0];
    expect(await decideLibraryChange({ change_id: words.proposed_change_id, decision: "accepted", seen_version: 2 })).toMatchObject({ ok: false, message: SEEN_UNKNOWN("entry") });
    expect(await decideRfpChange(rfp_id, { change_id: change.proposed_change_id, decision: "accepted", seen_version: 1 })).toMatchObject({ ok: true });
  });

  it("refuses what isn't a decision, and drops fields of the wrong kind", async () => {
    const { rfp_id, change } = answerChange();
    expect(await decideRfpChange(rfp_id, { change_id: change.proposed_change_id, decision: "approved" } as unknown as DecisionInput)).toEqual({ ok: false, message: "A change is accepted or rejected." });
    expect(getDb().select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, change.proposed_change_id)).get()!.decision).toBe("pending");
    expect(pageDecision({ change_id: "c", decision: "accepted", edited_text: 7, seen_version: "9" })).toEqual({ change_id: "c", decision: "accepted" });
    expect(pageDecision({ change_id: "c", decision: "accepted", edited_text: "Words", seen_version: 2, undoes_turn: "t" })).toEqual({ change_id: "c", decision: "accepted", edited_text: "Words", seen_version: 2 });
    expect(pageDecision({ change_id: "c", decision: "accepted", seen_version: 1.5 })).toEqual({ change_id: "c", decision: "accepted" });
    expect(pageDecision(null)).toBeNull();
  });
});
