import { beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as latest from "@/lib/domain/latest-version";
import { requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { editResponse, writeResponse } from "./states";
import { recordEvent } from "@/lib/domain/events";

/**
 * Two saves of one answer in the same instant both pass the stale-version
 * check, because each reads the answer before the other writes. The unique index on
 * (requirement_id, version) stops the second. Here the check is made to read the old state,
 * as the losing save would have, so the index is what refuses it.
 */
vi.mock("@/lib/domain/latest-version", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/domain/latest-version")>();
  return { ...actual, currentResponse: vi.fn(actual.currentResponse) };
});
const currentResponse = vi.mocked(latest.currentResponse);

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", line_of_business: "TSI_CANADA" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Describe MFA.", normalized_requirement: "mfa", category: "security", source_label: "4.02" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, requirement_id: req.requirement_id };
}
const rows = (db: Db) => db.select().from(response_items).all();
const events = (db: Db) => db.select().from(workflow_events).all();

beforeEach(() => {
  currentResponse.mockClear();
});

describe("two saves racing for one version number", () => {
  it("the database refuses a second row with the same requirement and version", () => {
    const { db, rfp_id, requirement_id } = seed();
    db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: "One." }).run();
    let error: unknown;
    try {
      db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: "Also one." }).run();
    } catch (e) {
      error = e;
    }
    expect(latest.isDuplicateVersion(error)).toBe(true);
    expect(rows(db)).toHaveLength(1);
  });

  it("an edit that loses the race gets the stale-version refusal, and nothing it wrote stays", () => {
    const { db, rfp_id, requirement_id } = seed();
    const open = db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: "First draft." }).returning().get();
    expect(editResponse(db, { response_item_id: open.response_item_id, response_text: "Dana's edit.", actor_id: "dana" }).ok).toBe(true);

    // Sam's save read the answer before Dana's landed.
    currentResponse.mockImplementationOnce(() => open);
    const sam = editResponse(db, { response_item_id: open.response_item_id, response_text: "Sam's edit.", actor_id: "sam" });
    expect(sam).toMatchObject({ ok: false, error: expect.stringMatching(/^Dana saved version 2 on .+, after version 1 was opened\. Read version 2 first, then try again\.$/), saved_first: { version: 2, by: "Dana" } });
    expect(rows(db).map((r) => [r.version, r.response_text]).sort()).toEqual([
      [1, "First draft."],
      [2, "Dana's edit."],
    ]);
    expect(events(db).map((e) => e.actor_id)).toEqual(["dana"]);
  });

  it("an answer written by hand that loses the race to a draft is refused the same way", () => {
    const { db, rfp_id, requirement_id } = seed();
    db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: "Drafted a moment ago.", edited_by: "draft.draftResponse" }).run();

    currentResponse.mockImplementationOnce(() => undefined);
    const r = writeResponse(db, { rfp_id, requirement_id, response_text: "Written by hand.", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/^Signet drafted version 1 on [^,]+, [^,]+ time\. Read version 1 first, then try again\.$/), saved_first: { version: 1, by: "Signet", drafted: true } });
    expect(rows(db)).toHaveLength(1);
    expect(events(db)).toHaveLength(0);
    expect(db.select().from(requirements).get()?.status).not.toBe("drafted");
  });

  it("writeVersion rolls back everything the write did before the insert failed, and rethrows anything else", () => {
    const { db, rfp_id, requirement_id } = seed();
    db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: "One." }).run();
    const r = latest.writeVersion(db, { requirement_id, open: 0 }, () => {
      recordEvent(db, { correlation_id: "c", rfp_id, event_type: "response_item.drafted", actor_type: "system", actor_id: "test" });
      db.insert(response_items).values({ rfp_id, requirement_id, version: 1, response_text: "Also one." }).run();
    });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/^Signet drafted version 1 on [^,]+, [^,]+ time\. Read version 1 first, then try again\.$/) });
    expect(events(db)).toHaveLength(0);
    expect(rows(db)).toHaveLength(1);

    expect(() =>
      latest.writeVersion(db, { requirement_id }, () => {
        throw new Error("disk full");
      }),
    ).toThrow("disk full");
  });
});
