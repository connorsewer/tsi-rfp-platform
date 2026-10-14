import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { batch, propose } from "@/lib/changes/proposed";
import { openDb, type Db } from "@/lib/domain/db";
import { answer_comments, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { DRAFTING_ACTIONS } from "@/lib/draft/drafting-actions";
import { changeRows } from "@/lib/export/changes-view";
import { addComment } from "./comments";

vi.mock("@/lib/draft/check-answer", async (original) => ({ ...(await original<typeof import("@/lib/draft/check-answer")>()), checkInBackground: vi.fn() }));

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c1" };
const V1 = "TSI retains account data for the term. It destroys it within 30 days of written instruction.";
const V2 = "TSI retains account data for the term. It destroys it within 15 days of written instruction.";

let db: Db;
let rfp_id: string;
let requirement_id: string;
let onWords: string;
let elsewhere: string;
let whole: string;

beforeEach(() => {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Retention", issuer_name: "Lakeview County", line_of_business: "ARM", lifecycle_state: "drafting" }).returning().get().rfp_id;
  requirement_id = db.insert(requirements).values({ rfp_id, requirement_text: "Describe data retention.", normalized_requirement: "x", category: "security", source_label: "3.3.1" }).returning().get().requirement_id;
  db.insert(people).values({ person_id: "p-nikki", name: "Nikki Parker" }).run();
  const item = db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: V1, status: "drafted" }).returning().get().response_item_id;
  const say = (quote: string | null, body: string) => {
    const r = addComment(db, nikki, { rfp_id, requirement_id, response_item_id: quote ? item : undefined, quote, body });
    if (!r.ok) throw new Error(r.message);
    return r.comment_id!;
  };
  onWords = say("within 30 days", "Ryan, is 30 days still right?");
  elsewhere = say("for the term", "Which term?");
  whole = say(null, "Lead with the 24/7 desk.");
  propose(db, { rfp_id, source: "word", actor_id: "nikki.parker", batch_id: "b1", now: new Date(), proposals: [{ target_type: "response_item", target_id: requirement_id, base_version: 1, base_text: V1, current_version: 1, proposed_text: V2, authors: [] }] });
});

const state = (id: string) => db.select().from(answer_comments).where(eq(answer_comments.comment_id, id)).get()!.state;
const change = () => batch(db, "b1")[0];

describe("Accept and resolve", () => {
  it("counts only the open threads on the words the change rewrites", () => {
    expect(changeRows(db, [change()])[0].threads).toBe(1);
  });

  it("accepts the change and resolves those threads in one press, each with its own event", async () => {
    const r = await runAction(DRAFTING_ACTIONS.change_decide, nikki, { rfp_id, change_id: change().proposed_change_id, decision: "accepted", seen_version: 1, resolve: true }, { db });
    expect(r).toMatchObject({ ok: true });
    expect((r as { message: string }).message).toMatch(/Resolved the comment on its words\.$/);
    expect([state(onWords), state(elsewhere), state(whole)]).toEqual(["resolved", "open", "open"]);
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "comment.resolved")).all()).toHaveLength(1);
    expect(changeRows(db, [change()])[0].threads).toBe(0);
  });

  it("leaves every thread to a person on a plain Accept", async () => {
    await runAction(DRAFTING_ACTIONS.change_decide, nikki, { rfp_id, change_id: change().proposed_change_id, decision: "accepted", seen_version: 1 }, { db });
    expect(state(onWords)).toBe("open");
  });

  it("resolves nothing when the accept is refused", async () => {
    db.update(rfp_opportunities).set({ lifecycle_state: "no_pursue_closed" }).where(eq(rfp_opportunities.rfp_id, rfp_id)).run();
    await runAction(DRAFTING_ACTIONS.change_decide, nikki, { rfp_id, change_id: change().proposed_change_id, decision: "accepted", seen_version: 1, resolve: true }, { db });
    expect(state(onWords)).toBe("open");
  });
});
