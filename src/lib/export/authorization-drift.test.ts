import { describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import { practice_rfps, rfp_opportunities, submission_authorizations, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { authorizationDrift, authorizationStale } from "./authorization-drift";
import * as submission from "./submission";
import { latestAuthorization, packageChecksum } from "./submission";

const AFTER = "2026-11-09T10:00:00.000Z";

function seed() {
  const db = openDb(":memory:");
  const rfp = (name: string, lifecycle_state: string) => db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "X", lifecycle_state: lifecycle_state as never, opportunity_owner_id: "nikki.parker" }).returning().get().rfp_id;
  const auth = (rfp_id: string, authorized_at: string, package_checksum = packageChecksum(db, rfp_id).checksum) =>
    db.insert(submission_authorizations).values({ rfp_id, package_version: "v", package_checksum, submission_method: "email" as never, authorized_by: "nikki.parker", authorized_at }).returning().get();
  const event = (rfp_id: string, event_type: string, actor_id: string, actor_type: string) =>
    db.insert(workflow_events).values({ correlation_id: "c", rfp_id, event_type: event_type as never, actor_type: actor_type as never, actor_id, event_at: "2026-11-09T12:00:00.000Z", metadata: {} }).run();
  return { db, rfp, auth, event };
}

describe("authorizationStale: the one test the dry run and the D-438 guard share", () => {
  it("names why the current authorization no longer covers what would go out, or null", () => {
    const { db, rfp, auth, event } = seed();
    expect(authorizationStale(db, auth(rfp("Oregon", "submission_ready"), "2026-11-08T10:00:00.000Z"))).toBe("before_checksum_change");
    expect(authorizationStale(db, auth(rfp("Files", "submission_ready"), AFTER, "a different package"))).toBe("package_changed");
    const fresh = rfp("Fresh", "submission_ready");
    const a = auth(fresh, AFTER);
    expect(authorizationStale(db, a)).toBeNull();
    // A system id that looks like a name, and an agent, are not a person's change.
    event(fresh, "response_item.written", "library.carry", "system");
    event(fresh, "response_item.edited", "agent.helper", "integration");
    expect(authorizationStale(db, a)).toBeNull();
    // Any person act that changes the answer counts, a pressed "drafted" and a withdrawn draft included.
    event(fresh, "response_item.drafted", "neil.carter", "user");
    expect(authorizationStale(db, a)).toBe("answers_changed");
    const withdrawn = rfp("Withdrawn draft", "submission_ready");
    const w = auth(withdrawn, AFTER);
    event(withdrawn, "response_item.draft_withdrawn", "joanna.lee", "user");
    expect(authorizationStale(db, w)).toBe("answers_changed");
  });
});

describe("D-438 dry run (read only)", () => {
  it("says what the backfill and the download guard would do with each authorization", () => {
    const { db, rfp, auth, event } = seed();
    const replaced = rfp("Replaced", "submission_ready");
    auth(replaced, "2026-11-09T09:00:00.000Z");
    auth(replaced, AFTER);
    const used = rfp("Used", "awaiting_outcome");
    auth(used, AFTER);
    db.insert(submission_receipts).values({ rfp_id: used, submitted_at: "2026-11-09T11:00:00.000Z", submission_method: "email" as never, submitted_by: "nikki.parker", confirmation_type: "email" as never }).run();
    auth(rfp("Closed", "withdrawn_closed"), AFTER);
    auth(rfp("Oregon", "submission_ready"), "2026-11-08T10:00:00.000Z");
    auth(rfp("Files", "submission_ready"), AFTER, "a different package");
    const answers = rfp("Answers", "submission_ready");
    auth(answers, AFTER);
    event(answers, "response_item.edited", "neil.carter", "user");
    event(answers, "response_item.approved", "nikki.parker", "user");
    const carried = rfp("Carried", "submission_ready");
    auth(carried, AFTER);
    event(carried, "response_item.written", "library.carry", "system");
    db.insert(practice_rfps).values({ rfp_id: carried, actor_id: "nikki.parker" }).run();

    const rows = authorizationDrift(db);
    expect(rows.map((r) => [r.name, r.becomes, r.answers_changed])).toEqual([
      ["Answers", "answers_changed", 2],
      ["Carried", "current", 0],
      ["Closed", "revoked_closed", 0],
      ["Files", "package_changed", 0],
      ["Oregon", "before_checksum_change", 0],
      ["Replaced", "revoked_replaced", 0],
      ["Replaced", "current", 0],
      ["Used", "used", 0],
    ]);
    expect(rows.find((r) => r.name === "Carried")!.practice).toBe(true);
  });

  it("calls current the row latestAuthorization picks, when two share a time", () => {
    const { db, rfp, auth } = seed();
    const tie = rfp("Tie", "submission_ready");
    auth(tie, AFTER);
    auth(tie, AFTER);
    const rows = authorizationDrift(db);
    expect(rows.find((r) => r.becomes === "current")!.submission_authorization_id).toBe(latestAuthorization(db, tie)!.submission_authorization_id);
    expect(rows.map((r) => r.becomes).sort()).toEqual(["current", "revoked_replaced"]);
  });

  it("keeps going past an RFP whose package file is missing", () => {
    const { db, rfp, auth } = seed();
    const missing = rfp("Missing", "submission_ready");
    auth(missing, AFTER);
    auth(rfp("Other", "submission_ready"), AFTER);
    const real = submission.packageChecksum;
    const spy = vi.spyOn(submission, "packageChecksum").mockImplementation((d, id) => {
      if (id === missing) throw new Error("ENOENT");
      return real(d, id);
    });
    try {
      expect(authorizationDrift(db).map((r) => [r.name, r.becomes])).toEqual([
        ["Missing", "package_file_missing"],
        ["Other", "current"],
      ]);
    } finally {
      spy.mockRestore();
    }
  });
});
