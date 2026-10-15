import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_ACTS } from "@/lib/actions/page-acts";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { actWay } from "./acts";
import { PAGE_ACT, pageAct } from "./page-act";

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal" };

/** An RFP in drafting with three questions under one heading: no owner, no draft, no buyer question suggested yet. */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-joanna", name: "Joanna Neal" }]).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", line_of_business: "TSI_CANADA" }).returning().get().rfp_id;
  const row = (ordinal: number, text: string, kind: "question" | "heading") =>
    db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security", kind, heading_level: kind === "heading" ? 1 : null, source_label: `1.0${ordinal}` }).returning().get();
  row(0, "Security", "heading");
  const questions = ["Describe your multi-factor authentication.", "Describe your role-based access control.", "Describe your encryption at rest."].map((q, i) => row(i + 1, q, "question"));
  return { db, rfp_id, questions };
}

describe("the page's own next act among the empty state's suggestions (D3)", () => {
  it("is an act the page's own button takes, which Ask takes for the person rather than a person's always-human call", () => {
    for (const [route, { act }] of Object.entries(PAGE_ACT)) {
      expect(PAGE_ACTS[route], route).toContain(act);
      const def = (REGISTRY as Record<string, Parameters<typeof actWay>[0]>)[act];
      expect(def, act).toBeDefined();
      expect(actWay(def), act).not.toBe("confirm");
    }
  });

  it("says how many the act would take, in the act's own terms, on Plan, Draft and Q&A", async () => {
    const { db, rfp_id } = setup();
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/plan`, rfp_id)).toBe("Assign the 3 questions with no writer by subject area");
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/drafting?q=1#a`, rfp_id)).toBe("Draft the 3 questions that have no draft yet");
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/qa`, rfp_id)).toBe("Suggest questions to ask the buyer");
  });

  it("says one question as one, and nothing once the act has nothing left to take", async () => {
    const { db, rfp_id, questions } = setup();
    db.update(S.requirements).set({ proposed_domain_owner_id: "p-joanna" }).where(eq(S.requirements.requirement_id, questions[0].requirement_id)).run();
    db.update(S.requirements).set({ proposed_domain_owner_id: "p-joanna" }).where(eq(S.requirements.requirement_id, questions[1].requirement_id)).run();
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/plan`, rfp_id)).toBe("Assign the question with no writer by subject area");
    db.update(S.requirements).set({ proposed_domain_owner_id: "p-joanna" }).where(eq(S.requirements.requirement_id, questions[2].requirement_id)).run();
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/plan`, rfp_id)).toBeNull();
  });

  it("groups a long count, as the pages do", () => {
    expect(PAGE_ACT["/rfps/[rfp_id]/plan"].says({ questions: 1240 })).toBe("Assign the 1,240 questions with no writer by subject area");
    expect(PAGE_ACT["/rfps/[rfp_id]/drafting"].says({ answers: 1240 })).toBe("Draft the 1,240 questions that have no draft yet");
  });

  it("gives nothing on a page without one, on another RFP's page, or where Ask can't act for the person", async () => {
    const { db, rfp_id } = setup();
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/requirements`, rfp_id)).toBeNull();
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}`, rfp_id)).toBeNull();
    expect(await pageAct(db, JOANNA, `/rfps/another/plan`, rfp_id)).toBeNull();
    expect(await pageAct(db, { ...JOANNA, role: "viewer" }, `/rfps/${rfp_id}/plan`, rfp_id)).toBeNull();
    vi.stubEnv("ASK_ACTS", "off");
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/plan`, rfp_id)).toBeNull();
  });

  it("gives nothing on a closed RFP, or on someone else's practice RFP (D-132)", async () => {
    const { db, rfp_id } = setup();
    db.insert(S.practice_rfps).values({ rfp_id, actor_id: "nikki.parker" }).run();
    expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/drafting`, rfp_id)).toBeNull();
    db.delete(S.practice_rfps).run();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    for (const page of ["plan", "drafting", "qa"]) expect(await pageAct(db, JOANNA, `/rfps/${rfp_id}/${page}`, rfp_id), page).toBeNull();
  });
});
