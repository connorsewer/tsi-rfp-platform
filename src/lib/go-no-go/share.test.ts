import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { policy } from "@/config/policy";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { content_items, package_items, people, review_requests, rfp_opportunities, triage_decision_packages, workflow_events } from "@/lib/domain/schema";
import { teamInsights } from "@/lib/insights/team";
import { hashToken, recordReview, resolveReviewLink, reviewRequestsFor } from "@/lib/review/review-links";
import { GO_NO_GO_ACTIONS } from "./actions";
import { goNoGoLinks, shareGoNoGo, unshareGoNoGo } from "./share";
import { makeGoNoGo, MADE } from "./store";

const NOW = new Date("2026-10-09T12:00:00.000Z");
const BARB = "1b6c7e2a-3f4d-4a5b-8c9d-0e1f2a3b4c5d";
const JOEL = "2c7d8f3b-4a5e-4b6c-9d0e-1f2a3b4c5d6e";

function setup(state: "decision_pending" | "no_pursue_closed" = "decision_pending") {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Patient billing", issuer_name: "Unity Health", line_of_business: "HCRCM", lifecycle_state: state }).returning().get();
  const item = db.insert(package_items).values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Solicitation.pdf", normalized_display_name: "Solicitation", captured_by: "test", storage_reference: "x" }).returning().get();
  db.insert(triage_decision_packages)
    .values({
      rfp_id: rfp.rfp_id,
      version: 1,
      package_completeness_summary: "Complete.",
      executive_summary: "Uncited.",
      gate_summary: { classification: "pass_candidate", blockers: [], conditions: [] },
      attractiveness_summary: { level: "high", positive_factors: [{ text: "Core healthcare work.", citations: [{ source_object_type: "package_item", source_object_id: item.package_item_id, locator_value: "page 14" }] }], concerns: [] },
      delivery_feasibility_summary: { level: "moderate", factors: [], days_remaining: 10 },
      risk_summary: { level: "low", risks: [] },
      missing_information: [],
      recommended_decision: "pursue",
      recommended_support_tier: "standard",
      recommendation_confidence: 0.85,
      material_assumptions: [],
      required_decision_owner_id: "nikki.parker",
      decision_due_at: "2026-10-10T12:00:00.000Z",
      generated_at: "2026-10-08T12:00:00.000Z",
    })
    .run();
  db.insert(people).values([{ person_id: BARB, name: "Barb Lewis" }, { person_id: JOEL, name: "Joel Petersen" }]).run();
  const made = makeGoNoGo(db, { rfp_id: rfp.rfp_id, actor_id: "neil.brooks", now: NOW });
  if (!made.ok) throw new Error("not made");
  return { db, rfp_id: rfp.rfp_id, sequence: made.version.sequence };
}

const tokenOf = (path: string) => path.replace("/r/", "");
const writer: Principal = { person_id: "neil.brooks", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "c1" };
const viewer: Principal = { ...writer, person_id: BARB, actor_id: BARB, role: "viewer" };

describe("sharing the go/no-go summary", () => {
  it("makes a read-only link to one version, keeps only the token's hash, and expires on the policy's day", () => {
    const { db, rfp_id, sequence } = setup();
    const r = shareGoNoGo(db, { rfp_id, person_id: BARB, requested_by: "neil.brooks", now: NOW });
    if (!r.ok) throw new Error(r.message);
    const row = db.select().from(review_requests).where(eq(review_requests.review_id, r.review_id)).get()!;
    expect(row).toMatchObject({ target_type: "go_no_go_summary", target_id: rfp_id, rfp_id, version: sequence, reviewer_person_id: BARB, token_hash: hashToken(tokenOf(r.path)) });
    expect(JSON.stringify(row)).not.toContain(tokenOf(r.path));
    expect(JSON.stringify(db.select().from(workflow_events).all())).not.toContain(tokenOf(r.path));
    expect(new Date(row.expires_at).getTime() - NOW.getTime()).toBe(policy.sme.review_link_expiry_days.value * 86_400_000);
  });

  it("reaches only someone on the People list, and only a version that exists", () => {
    const { db, rfp_id } = setup();
    expect(shareGoNoGo(db, { rfp_id, person_id: "someone-not-listed", requested_by: "neil.brooks" })).toMatchObject({ ok: false });
    expect(shareGoNoGo(db, { rfp_id, person_id: BARB, sequence: 999_999, requested_by: "neil.brooks" })).toMatchObject({ ok: false });
  });

  it("withdraws the person's earlier link when a new one is made, and leaves other people's alone", () => {
    const { db, rfp_id } = setup();
    // A second apart each, so newest-first is one order however fast the test runs.
    const at = (s: number) => new Date(NOW.getTime() + s * 1000);
    const first = shareGoNoGo(db, { rfp_id, person_id: BARB, requested_by: "neil.brooks", now: at(0) });
    const joel = shareGoNoGo(db, { rfp_id, person_id: JOEL, requested_by: "neil.brooks", now: at(1) });
    const second = shareGoNoGo(db, { rfp_id, person_id: BARB, requested_by: "neil.brooks", now: at(2) });
    if (!first.ok || !joel.ok || !second.ok) throw new Error("not shared");
    expect(resolveReviewLink(db, tokenOf(first.path), at(3)).state).toBe("revoked");
    expect(resolveReviewLink(db, tokenOf(second.path), at(3)).state).toBe("open");
    expect(resolveReviewLink(db, tokenOf(joel.path), at(3)).state).toBe("open");
    expect(goNoGoLinks(db, rfp_id, at(3)).map((l) => [l.person, l.state])).toEqual([
      ["Barb Lewis", "open"],
      ["Joel Petersen", "open"],
      ["Barb Lewis", "revoked"],
    ]);
  });

  it("resolves through its own branch: a newer version marks it superseded but keeps it open, and a library entry's version never counts", () => {
    const { db, rfp_id, sequence } = setup();
    // A library entry whose id happens to be the RFP's, at a far higher version, would read as "changed" through the content branch.
    db.insert(content_items).values({ content_item_id: rfp_id, title: "Decoy", content_type: "atomic_answer", content_text_or_reference: "x", content_hash: "decoy", origin: "responsive_export", version: 50 }).run();
    const r = shareGoNoGo(db, { rfp_id, person_id: BARB, requested_by: "neil.brooks" });
    if (!r.ok) throw new Error(r.message);
    expect(resolveReviewLink(db, tokenOf(r.path))).toMatchObject({ state: "open", superseded: null });
    const newer = makeGoNoGo(db, { rfp_id, actor_id: "neil.brooks" });
    if (!newer.ok) throw new Error("not made");
    const link = resolveReviewLink(db, tokenOf(r.path));
    expect(link).toMatchObject({ state: "open", superseded: { latest_version: newer.version.sequence } });
    expect(link.state !== "unknown" && link.request.version).toBe(sequence);
  });

  it("records nothing through the link and stays out of review lists and workload", () => {
    const { db, rfp_id } = setup();
    const r = shareGoNoGo(db, { rfp_id, person_id: BARB, requested_by: "neil.brooks" });
    if (!r.ok) throw new Error(r.message);
    expect(recordReview(db, { token: tokenOf(r.path), action: "approve_accurate" })).toMatchObject({ ok: false });
    expect(reviewRequestsFor(db, rfp_id)).toEqual([]);
    expect(JSON.stringify(teamInsights(db))).not.toContain("Barb Lewis");
  });

  it("withdraws only a link to this RFP's summary", () => {
    const { db, rfp_id } = setup();
    const other = setup();
    const r = shareGoNoGo(db, { rfp_id, person_id: BARB, requested_by: "neil.brooks" });
    if (!r.ok) throw new Error(r.message);
    expect(unshareGoNoGo(db, { rfp_id: other.rfp_id, review_id: r.review_id, actor_id: "neil.brooks" })).toMatchObject({ ok: false });
    expect(unshareGoNoGo(db, { rfp_id, review_id: r.review_id, actor_id: "neil.brooks" })).toMatchObject({ ok: true });
    expect(resolveReviewLink(db, tokenOf(r.path)).state).toBe("revoked");
  });
});

describe("the share acts", () => {
  it("are a writer's, work once a no pursue closed the RFP, and hand the link back once", async () => {
    const { db, rfp_id } = setup("no_pursue_closed");
    const link = GO_NO_GO_ACTIONS.go_no_go_link;
    expect(link.class).toBe("confirm");
    expect(await runAction(link, viewer, { rfp_id, person_id: BARB }, { db })).toMatchObject({ ok: false, code: "not_allowed" });
    const made = (await runAction(link, writer, { rfp_id, person_id: BARB }, { db })) as { ok: boolean; path?: string; message: string };
    expect(made).toMatchObject({ ok: true, message: "Link made for Barb Lewis. Nothing was sent." });
    expect(made.path).toMatch(/^\/r\/[\w-]{40,}$/);
    const [row] = goNoGoLinks(db, rfp_id);
    expect(await runAction(GO_NO_GO_ACTIONS.go_no_go_unlink, writer, { rfp_id, review_id: row!.review_id }, { db })).toMatchObject({ ok: true });
  });

  it("previews who it reaches, and refuses before a summary exists", async () => {
    const { db, rfp_id } = setup();
    const preview = await GO_NO_GO_ACTIONS.go_no_go_link.preview!({ rfp_id, person_id: BARB }, { db, principal: writer });
    expect(preview).toMatchObject({ says: "Share the go/no-go summary with Barb Lewis by a read-only link" });
    // No summary made: the append-only trigger (G-10a) has to be dropped to take it out again.
    db.run(sql`drop trigger workflow_events_no_delete`);
    db.delete(workflow_events).where(eq(workflow_events.event_type, MADE)).run();
    expect(await GO_NO_GO_ACTIONS.go_no_go_link.preview!({ rfp_id, person_id: BARB }, { db, principal: writer })).toMatchObject({ code: "invalid_input" });
  });
});
