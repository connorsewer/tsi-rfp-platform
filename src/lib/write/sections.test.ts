import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { runAction } from "@/lib/actions/define";
import { openActs } from "@/lib/today/acts";
import { SECTION_ACTIONS } from "./section-actions";
import { documentOf } from "./document";
import { markReadyPreview, markSectionReady, outlineSections, readySections, reopenPreview, reopenSection } from "./sections";
import { teamViewer, viewerOf } from "@/lib/today/viewer";

// Ask may act here (WO-ask: ASK_ACTS on top of ASK and CSP=enforce); define.test.ts covers it off.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const NEIL = "neil.writer";
const NIKKI = "nikki.parker";

function setup() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", opportunity_owner_id: NIKKI, rfp_lead_id: NIKKI, proposal_writer_ids: [NEIL] })
    .returning()
    .get();
  const row = (ordinal: number, text: string, kind: "question" | "heading", label?: string) =>
    db
      .insert(S.requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind, heading_level: kind === "heading" ? 1 : null, source_label: label ?? null, proposed_domain_owner_id: kind === "question" ? NEIL : null })
      .returning()
      .get();
  row(0, "Describe your firm.", "question");
  const scope = row(1, "Scope of services", "heading", "3.3");
  const a = row(2, "Describe collections.", "question", "3.3.1");
  const b = row(3, "Describe reporting.", "question", "3.3.2");
  const pricing = row(4, "Pricing", "heading", "4");
  const c = row(5, "Give your fees.", "question", "4.1");
  const draft = (requirement_id: string, version = 1, response_text = "TSI has served carriers since 1970.") =>
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id, version, response_text, status: "drafted" }).returning().get();
  return { db, rfp_id: rfp.rfp_id, scope, a, b, pricing, c, draft };
}

describe("section hand-off", () => {
  it("groups questions under their top heading and leaves out those under none", () => {
    const { db, rfp_id, scope, a, b, pricing, c } = setup();
    expect(outlineSections(db, rfp_id)).toEqual([
      { section_id: scope.requirement_id, label: "3.3", title: "Scope of services", question_ids: [a.requirement_id, b.requirement_id] },
      { section_id: pricing.requirement_id, label: "4", title: "Pricing", question_ids: [c.requirement_id] },
    ]);
  });

  it("marks a section ready on the versions drafted, once, and says what is still open", () => {
    const { db, rfp_id, scope, a, draft } = setup();
    expect(markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL })).toEqual({ ok: false, message: "Nothing in 3.3 is drafted yet, so there is nothing to review." });
    draft(a.requirement_id, 1);
    draft(a.requirement_id, 2);
    expect(markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL })).toEqual({ ok: true, message: "Marked 3.3 ready for review, with 1 still to draft." });
    expect(markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL })).toEqual({ ok: false, message: "3.3 is already marked ready." });

    const event = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "section.marked_ready")).get()!;
    expect(event).toMatchObject({ related_object_type: "section", related_object_id: scope.requirement_id, actor_id: NEIL, previous_state: "open", new_state: "ready" });
    expect(event.metadata).toMatchObject({ label: "3.3", versions: { [a.requirement_id]: 2 }, drafted: 1, total: 2 });
    expect([...readySections(db, rfp_id).keys()]).toEqual([scope.requirement_id]);
  });

  it("reopens a ready section, and the writer sees it came back when someone else reopened it", () => {
    const { db, rfp_id, scope, a, draft } = setup();
    expect(reopenSection(db, { rfp_id, section_id: scope.requirement_id, actor_id: NIKKI }).ok).toBe(false);
    draft(a.requirement_id);
    markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL });
    expect(reopenSection(db, { rfp_id, section_id: scope.requirement_id, actor_id: NIKKI, reason: "Cite the 2025 recovery rate." })).toEqual({ ok: true, message: "Reopened 3.3." });
    expect(readySections(db, rfp_id).size).toBe(0);

    const section = documentOf(db, rfp_id, [NEIL]).sections.find((s) => s.requirement_id === scope.requirement_id)!;
    expect(section.review).toMatchObject({ state: "reopened", reason: "Cite the 2025 recovery rate.", returned: true });

    const returned = openActs(db, viewerOf({ actor_id: NEIL })).find((x) => x.kind === "section_returned")!;
    expect(returned.title).toMatch(/ reopened 3\.3 Scope of services$/);
    expect(returned).toMatchObject({ objectLabel: "WR Berkley RFP · Cite the 2025 recovery rate.", mine: true });
    expect(returned.href).toBe(`/rfps/${rfp_id}/drafting/document?show=all#section-${scope.requirement_id}`);

    // Reopening your own section to keep writing sends nothing back to anyone.
    markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL });
    reopenSection(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL });
    expect(openActs(db, viewerOf({ actor_id: NEIL })).some((x) => x.kind === "section_returned")).toBe(false);
  });

  it("gives Today one review per ready section, and keeps those answers out of the RFP-wide review", () => {
    const { db, rfp_id, scope, a, b, c, draft } = setup();
    draft(a.requirement_id);
    draft(b.requirement_id);
    draft(c.requirement_id);
    markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL });

    const acts = openActs(db, teamViewer());
    const review = acts.find((x) => x.kind === "review_section")!;
    expect(review.title).toBe("Review 3.3 Scope of services");
    expect(review.objectLabel).toMatch(/· 2 answers, marked ready by /);
    expect(review.href).toBe(`/rfps/${rfp_id}/review/approve?requirement=${a.requirement_id}`);
    expect(acts.find((x) => x.kind === "review_answers")!.title).toBe("Review 1 answer");

    // An edit after marking shows on the Document; the review still reads the latest words.
    draft(b.requirement_id, 2, "TSI reports monthly.");
    const section = documentOf(db, rfp_id, [NIKKI]).sections.find((s) => s.requirement_id === scope.requirement_id)!;
    expect(section.review).toMatchObject({ state: "ready", edited: 1, returned: false });
  });

  it("runs as one definition: a viewer and a closed RFP are refused, Ask's run is marked on the record", async () => {
    const { db, rfp_id, scope, a, draft } = setup();
    draft(a.requirement_id);
    const principal = (role: "writer" | "viewer", via: "button" | "ask" = "button") => ({ person_id: NEIL, actor_id: NEIL, role, via, correlation_id: "t-1" });
    const input = { rfp_id, section_id: scope.requirement_id };
    expect(await runAction(SECTION_ACTIONS.section_mark_ready, principal("viewer"), input, { db })).toMatchObject({ ok: false, code: "not_allowed" });
    expect(await runAction(SECTION_ACTIONS.section_mark_ready, principal("writer", "ask"), input, { db })).toMatchObject({ ok: true });
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "section.marked_ready")).get()!.metadata).toMatchObject({ via: "ask" });
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(await runAction(SECTION_ACTIONS.section_reopen, principal("writer"), input, { db })).toMatchObject({ ok: false, code: "rfp_closed" });
  });
});

// A section's card, drawn only in a conversation that read outside text while ASK_ACTS_MARKED=cards.
describe("a section's card", () => {
  it("says what marking ready hands over, labels the section's words as the buyer's, and refuses a section with nothing drafted", () => {
    const { db, rfp_id, scope, a, draft } = setup();
    expect(markReadyPreview(db, { rfp_id, section_id: scope.requirement_id })).toMatchObject({ code: "invalid_input", message: "Nothing in 3.3 is drafted yet, so there is nothing to review." });
    draft(a.requirement_id);
    expect(markReadyPreview(db, { rfp_id, section_id: scope.requirement_id })).toMatchObject({ says: "Mark 3.3 ready for review, with 1 still to draft", from: "buyer_file" });
    markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL });
    expect(markReadyPreview(db, { rfp_id, section_id: scope.requirement_id })).toMatchObject({ message: "3.3 is already marked ready." });
  });

  it("says what reopening asks for, and refuses once someone else has reopened it", () => {
    const { db, rfp_id, scope, a, draft } = setup();
    expect(reopenPreview(db, { rfp_id, section_id: scope.requirement_id })).toMatchObject({ message: "3.3 is not marked ready." });
    draft(a.requirement_id);
    markSectionReady(db, { rfp_id, section_id: scope.requirement_id, actor_id: NEIL });
    const drawn = reopenPreview(db, { rfp_id, section_id: scope.requirement_id, reason: "Cite the 2025 recovery rate." });
    expect(drawn).toMatchObject({ says: "Reopen 3.3, asking for: Cite the 2025 recovery rate.", from: "buyer_file" });
    reopenSection(db, { rfp_id, section_id: scope.requirement_id, actor_id: NIKKI });
    expect(reopenPreview(db, { rfp_id, section_id: scope.requirement_id })).toMatchObject({ code: "invalid_input" });
  });
});
