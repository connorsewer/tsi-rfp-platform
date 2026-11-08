import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { practice_rfps, rfp_opportunities, submission_authorizations, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { authorizationDrift } from "./authorization-drift";
import { packageChecksum } from "./submission";

describe("D-438 dry run (read only)", () => {
  it("says what the backfill and the download guard would do with each authorization", () => {
    const db = openDb(":memory:");
    const rfp = (name: string, lifecycle_state: string) => db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "X", lifecycle_state: lifecycle_state as never, opportunity_owner_id: "nikki.parker" }).returning().get().rfp_id;
    const auth = (rfp_id: string, authorized_at: string, package_checksum = packageChecksum(db, rfp_id).checksum) =>
      db.insert(submission_authorizations).values({ rfp_id, package_version: "v", package_checksum, submission_method: "email" as never, authorized_by: "nikki.parker", authorized_at }).run();
    const AFTER = "2026-11-09T10:00:00.000Z";
    const replaced = rfp("Replaced", "submission_ready");
    auth(replaced, "2026-11-09T09:00:00.000Z");
    auth(replaced, AFTER);
    const used = rfp("Used", "awaiting_outcome");
    auth(used, AFTER);
    db.insert(submission_receipts).values({ rfp_id: used, submitted_at: "2026-11-09T11:00:00.000Z", submission_method: "email" as never, submitted_by: "nikki.parker", confirmation_type: "email" as never }).run();
    const closed = rfp("Closed", "withdrawn_closed");
    auth(closed, AFTER);
    const before = rfp("Oregon", "submission_ready");
    auth(before, "2026-11-08T10:00:00.000Z");
    const files = rfp("Files", "submission_ready");
    auth(files, AFTER, "a different package");
    const answers = rfp("Answers", "submission_ready");
    auth(answers, AFTER);
    db.insert(workflow_events).values({ correlation_id: "c", rfp_id: answers, event_type: "response_item.edited", actor_type: "user", actor_id: "neil.carter", event_at: "2026-11-09T12:00:00.000Z", metadata: {} }).run();
    // A library carry is not a person's change.
    const carried = rfp("Carried", "submission_ready");
    auth(carried, AFTER);
    db.insert(workflow_events).values({ correlation_id: "c", rfp_id: carried, event_type: "response_item.written", actor_type: "system", actor_id: "library.carry", event_at: "2026-11-09T12:00:00.000Z", metadata: {} }).run();
    db.insert(practice_rfps).values({ rfp_id: carried, actor_id: "nikki.parker" }).run();

    const rows = authorizationDrift(db);
    expect(rows.map((r) => [r.name, r.becomes, r.answers_changed])).toEqual([
      ["Answers", "answers_changed", 1],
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
});
