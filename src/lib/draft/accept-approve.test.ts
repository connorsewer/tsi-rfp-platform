import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { batch, propose } from "@/lib/changes/proposed";
import { openDb, type Db } from "@/lib/domain/db";
import { currentResponse } from "@/lib/domain/latest-version";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { changeRows } from "@/lib/export/changes-view";
import type { GovernanceFlag } from "@/lib/domain/schema";

// The checks read the new words: here they record that they ran, with the flags a test sets.
const flags: { next: GovernanceFlag[] } = { next: [] };
vi.mock("@/lib/draft/check-answer", async (original) => ({
  ...(await original<typeof import("@/lib/draft/check-answer")>()),
  checkInBackground: vi.fn(),
  checkAnswer: vi.fn(async (db: Db, _g: unknown, response_item_id: string) => {
    db.update(response_items).set({ governance_flags: flags.next }).where(eq(response_items.response_item_id, response_item_id)).run();
    const row = db.select().from(response_items).where(eq(response_items.response_item_id, response_item_id)).get()!;
    db.insert(workflow_events).values({ rfp_id: row.rfp_id, correlation_id: "checks", event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance", related_object_type: "response_item", related_object_id: response_item_id }).run();
    return {};
  }),
}));

const { DRAFTING_ACTIONS } = await import("./drafting-actions");

const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c1" };
const V1 = "TSI answers calls around the clock.";
const V2 = "TSI answers calls around the clock, every day of the year.";

let db: Db;
let rfp_id: string;
let requirement_id: string;

function seed(status: "approved" | "drafted") {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Desk", issuer_name: "Lakeview County", lifecycle_state: "drafting" }).returning().get().rfp_id;
  requirement_id = db.insert(requirements).values({ rfp_id, requirement_text: "Describe the help desk.", normalized_requirement: "x", category: "operations", source_label: "4.1" }).returning().get().requirement_id;
  db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: V1, status }).run();
  propose(db, { rfp_id, source: "word", actor_id: "nikki.parker", batch_id: "b1", now: new Date(), proposals: [{ target_type: "response_item", target_id: requirement_id, base_version: 1, base_text: V1, current_version: 1, proposed_text: V2, authors: [] }] });
}

const change = () => batch(db, "b1")[0];
const press = () => runAction(DRAFTING_ACTIONS.change_accept_approve, nikki, { rfp_id, change_id: change().proposed_change_id, seen_version: 1 }, { db, gateway: {} as never });

describe("Accept and approve (D-250)", () => {
  beforeEach(() => {
    flags.next = [];
  });

  it("is offered only on a change to an approved answer", () => {
    seed("approved");
    expect(changeRows(db, [change()])[0].approved).toBe(true);
    seed("drafted");
    expect(changeRows(db, [change()])[0].approved).toBe(false);
  });

  it("accepts the change and approves the new version under the person's name once the checks have read it", async () => {
    seed("approved");
    const r = await press();
    expect(r).toMatchObject({ ok: true, message: "Accepted and approved version 2." });
    const now = currentResponse(db, requirement_id)!;
    expect(now).toMatchObject({ version: 2, status: "approved", owner_approved_by: "nikki.parker", response_text: V2 });
  });

  it("accepts but leaves the approval to Review when a check flags a claim", async () => {
    seed("approved");
    flags.next = [{ kind: "promise_expansion", verdict: "red", claim_text: "every day of the year", detail: "Not in the contract." }];
    const r = await press();
    expect(r).toMatchObject({ ok: true, message: "Accepted as version 2. A check found a statement in it that may not be correct, so approve it on Review once you have read it." });
    expect(currentResponse(db, requirement_id)!.status).not.toBe("approved");
  });

  it("refuses a change to words still being drafted", async () => {
    seed("drafted");
    expect(await press()).toMatchObject({ ok: false });
    expect(change().decision).toBe("pending");
  });
});
