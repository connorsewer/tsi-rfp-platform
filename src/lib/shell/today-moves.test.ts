import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { nextMove, rfpNames } from "@/lib/ask/next-move";
import { openActs, type Act, type ActKind } from "@/lib/today/acts";
import { shellState } from "./state";
import { teamViewer } from "@/lib/today/viewer";

// Today as home, PR 1: Ask's suggestions on Today come from the person's acts, through the shell.

const NIKKI = { actorId: "nikki.parker", role: "writer" as const };

function setup() {
  const db = openDb(":memory:");
  const denver = db.insert(S.rfp_opportunities).values({ rfp_name: "Denver Health", issuer_name: "Denver Health", lifecycle_state: "drafting", rfp_lead_id: NIKKI.actorId }).returning().get().rfp_id;
  const sgi = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26", lifecycle_state: "decision_pending", submission_deadline: "2026-12-01T00:00:00.000Z" }).returning().get().rfp_id;
  // Someone else's practice RFP (D-132): never on Nikki's Today, so never in her suggestions.
  const practice = db.insert(S.rfp_opportunities).values({ rfp_name: "Practice: Sample RFP", issuer_name: "Sample City", lifecycle_state: "drafting" }).returning().get().rfp_id;
  db.insert(S.practice_rfps).values({ rfp_id: practice, actor_id: "neil.brooks" }).run();
  return { db, denver, sgi, practice };
}

/** An act as much as the suggestions, the rail and its counts read of it. */
const act = (kind: ActKind, rfpId: string) => ({ id: `${kind}:${rfpId}`, kind, rfpId, group: "anytime", mine: false, dueNow: false }) as unknown as Act;

afterEach(() => vi.unstubAllEnvs());

describe("Ask's suggestions on Today, in ShellState", () => {
  it("leaves the ghost's act to the ghost, and fills from the app's own", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const { db } = setup();
    // Two RFPs want an owner and one an attestation: the ghost asks about the first owner, so no chip does, and the always-human act has none.
    const acts = openActs(db, teamViewer());
    expect(nextMove(acts, null, rfpNames(db, acts, NIKKI.actorId))).toBe("Who could own Denver Health?");
    expect(shellState(db, "/today", teamViewer(), undefined, NIKKI).askMoves).toEqual(["What needs me today?", "Which RFPs are due next?", "What is waiting on my review?"]);
  });

  it("names the acts it is handed, so Today's list isn't worked out twice, and never someone else's practice RFP", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const { db, denver, sgi, practice } = setup();
    const acts = [act("assign_owner", denver), act("confirm_fields", practice), act("confirm_fields", sgi), act("confirm_fields", denver), act("draft_assigned", sgi)];
    expect(shellState(db, "/today", teamViewer(), acts, NIKKI).askMoves).toEqual(["Which fields on SGI RFP 26-26 still need confirming?", "Which sections of SGI RFP 26-26 are mine to draft?", "What needs me today?"]);
    // A viewer's third is the panel's own for a viewer.
    expect(shellState(db, "/today", teamViewer(), [], { ...NIKKI, role: "viewer" }).askMoves?.[2]).toBe("How have we answered SOC 2 questions before?");
  });

  it("is null on other pages and while Ask is off", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const { db } = setup();
    expect(shellState(db, "/rfps", teamViewer(), undefined, NIKKI).askMoves).toBeNull();
    expect(shellState(db, "/today/elsewhere", teamViewer(), undefined, NIKKI).askMoves).toBeNull();
    vi.stubEnv("ASK", "");
    expect(shellState(db, "/today", teamViewer(), undefined, NIKKI).askMoves).toBeNull();
  });
});
