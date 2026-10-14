import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { shellState } from "./state";

// Today as home, PR 1: Ask's suggestions on Today come from the person's acts, through the shell.

const NIKKI = { actorId: "nikki.parker", role: "writer" as const };

function setup() {
  const db = openDb(":memory:");
  db.insert(S.rfp_opportunities).values({ rfp_name: "Denver Health", issuer_name: "Denver Health", lifecycle_state: "drafting", rfp_lead_id: NIKKI.actorId }).run();
  db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26", lifecycle_state: "decision_pending", submission_deadline: "2026-12-01T00:00:00.000Z" }).run();
  // Someone else's practice RFP (D-132): never on Nikki's Today, so never in her suggestions.
  const practice = db.insert(S.rfp_opportunities).values({ rfp_name: "Practice: Sample RFP", issuer_name: "Sample City", lifecycle_state: "drafting" }).returning().get();
  db.insert(S.practice_rfps).values({ rfp_id: practice.rfp_id, actor_id: "neil.brooks" }).run();
  return db;
}

afterEach(() => vi.unstubAllEnvs());

describe("Ask's suggestions on Today, in ShellState", () => {
  it("asks about the person's acts, naming each RFP, one per kind, and fills from the app's own", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const db = setup();
    // Two RFPs want an owner and one an attestation: one sentence for the first, none for the always-human act.
    expect(shellState(db, "/today", NIKKI.actorId, undefined, NIKKI).askMoves).toEqual(["Who could own Denver Health?", "What needs me today?", "Which RFPs are due next?"]);
  });

  it("reads the acts it is handed, so Today's list isn't worked out twice", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const db = setup();
    expect(shellState(db, "/today", NIKKI.actorId, [], NIKKI).askMoves).toEqual(["What needs me today?", "Which RFPs are due next?", "What's waiting on my review?"]);
    // A viewer's third is the panel's own for a viewer.
    expect(shellState(db, "/today", NIKKI.actorId, [], { ...NIKKI, role: "viewer" }).askMoves?.[2]).toBe("How have we answered SOC 2 questions before?");
  });

  it("is null on other pages and while Ask is off", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const db = setup();
    expect(shellState(db, "/rfps", NIKKI.actorId, undefined, NIKKI).askMoves).toBeNull();
    expect(shellState(db, "/today/elsewhere", NIKKI.actorId, undefined, NIKKI).askMoves).toBeNull();
    vi.stubEnv("ASK", "");
    expect(shellState(db, "/today", NIKKI.actorId, undefined, NIKKI).askMoves).toBeNull();
  });
});
