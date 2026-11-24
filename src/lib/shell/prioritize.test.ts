import { describe, expect, it } from "vitest";
import { handoffCard, prioritize, priorityLevel, riskLevel, type HandoffSubject, type Prioritizable } from "./prioritize";

/** Fixed clock: the order and the risk level both depend on "now". */
const NOW = new Date("2026-09-21T12:00:00.000Z");
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

const row = (id: string, over: Partial<Prioritizable> = {}) =>
  ({
    id,
    submission_deadline: null,
    blocker: null,
    lifecycle_state: "drafting",
    open_gate_count: 0,
    at_risk_milestone_count: 0,
    awaiting_sme_count: 0,
    work_started_before_decision: false,
    package_completeness_state: "complete_attested",
    ...over,
  }) as Prioritizable & { id: string };

describe("priorityLevel", () => {
  // One fixture per level of the spec's order (vault 08_UX/04_Command_Center.md).
  const fixtures: Array<[number, Prioritizable & { id: string }]> = [
    [1, row("deadline-risk", { submission_deadline: hoursFromNow(40) })],
    [2, row("overdue-decision", { lifecycle_state: "work_started_decision_pending", work_started_before_decision: true })],
    [3, row("blocked", { blocker: "Portal registration refused" })],
    [4, row("open-gate", { open_gate_count: 2 })],
    [5, row("authorization", { lifecycle_state: "submission_ready" })],
    [6, row("milestone-delay", { at_risk_milestone_count: 1 })],
    [6, row("awaiting-sme", { awaiting_sme_count: 3 })],
    [8, row("informational")],
  ];

  it.each(fixtures)("puts %s at its own level", (level, fixture) => {
    expect(priorityLevel(fixture, NOW)).toBe(level);
  });

  it("orders the eight fixtures by level, most severe first", () => {
    const ordered = prioritize(
      fixtures.map(([, r]) => r),
      NOW,
    );
    expect(ordered.map((r) => r.id)).toEqual([
      "deadline-risk",
      "overdue-decision",
      "blocked",
      "open-gate",
      "authorization",
      "milestone-delay",
      "awaiting-sme",
      "informational",
    ]);
  });

  it("treats an overdue deadline as deadline risk, and a distant one as not", () => {
    expect(priorityLevel(row("overdue", { submission_deadline: hoursFromNow(-5) }), NOW)).toBe(1);
    expect(priorityLevel(row("far", { submission_deadline: hoursFromNow(400) }), NOW)).toBe(8);
  });

  it("reads a blocked package as a blocker even with no blocker text", () => {
    expect(priorityLevel(row("no-access", { package_completeness_state: "blocked_access" }), NOW)).toBe(3);
  });
});

describe("prioritize", () => {
  it("breaks a level tie on the nearest deadline, then on process order", () => {
    const rows = [
      row("later-deadline", { submission_deadline: hoursFromNow(60), lifecycle_state: "drafting" }),
      row("soonest", { submission_deadline: hoursFromNow(4), lifecycle_state: "drafting" }),
      row("same-as-soonest-earlier-state", { submission_deadline: hoursFromNow(4), lifecycle_state: "package_acquisition" }),
    ];
    expect(prioritize(rows, NOW).map((r) => r.id)).toEqual(["same-as-soonest-earlier-state", "soonest", "later-deadline"]);
  });

  it("sorts a row with no deadline after one with a deadline at the same level", () => {
    const rows = [row("none", { open_gate_count: 1 }), row("dated", { open_gate_count: 1, submission_deadline: hoursFromNow(500) })];
    expect(prioritize(rows, NOW).map((r) => r.id)).toEqual(["dated", "none"]);
  });

  it("does not mutate its input", () => {
    const rows = [row("b", { submission_deadline: hoursFromNow(200) }), row("a", { submission_deadline: hoursFromNow(100) })];
    prioritize(rows, NOW);
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("riskLevel", () => {
  it("is red when the deadline is inside 72 hours and drafting has not started", () => {
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(40), lifecycle_state: "analysis_in_progress" }), NOW)).toBe("red");
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(-2), lifecycle_state: "package_acquisition" }), NOW)).toBe("red");
  });

  it("is not red once drafting has started and the deadline is still ahead", () => {
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(4), lifecycle_state: "drafting" }), NOW)).toBe("green");
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(4), lifecycle_state: "final_qa" }), NOW)).toBe("green");
  });

  it("is red once the deadline has passed and the bid isn't in, whatever the stage", () => {
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(-2), lifecycle_state: "drafting" }), NOW)).toBe("red");
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(-30), lifecycle_state: "final_qa" }), NOW)).toBe("red");
  });

  it("is amber on an unresolved gate or a blocker", () => {
    expect(riskLevel(row("x", { open_gate_count: 1 }), NOW)).toBe("amber");
    expect(riskLevel(row("x", { blocker: "No Q&A response" }), NOW)).toBe("amber");
  });

  it("is amber when the next act is overdue or a milestone is at risk, deadline or not", () => {
    // Denver on the fixture: no deadline, and the pursue decision overdue by 18 days.
    const denver = row("denver", { lifecycle_state: "decision_pending", next_action: "Record the pursue decision", next_action_due_at: hoursFromNow(-18 * 24) });
    expect(riskLevel(denver, NOW)).toBe("amber");
    expect(riskLevel({ ...denver, submission_deadline: hoursFromNow(500) }, NOW)).toBe("amber");
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(500), at_risk_milestone_count: 1 }), NOW)).toBe("amber");
  });

  it("reads overdue as the Next action cell does: past the moment, a bare day from its noon", () => {
    const at = (due: string) => riskLevel(row("x", { submission_deadline: hoursFromNow(500), next_action: "Draft the answers", next_action_due_at: due }), NOW);
    expect(at(hoursFromNow(-1))).toBe("amber");
    expect(at(hoursFromNow(1))).toBe("green");
    expect(at("2026-09-20")).toBe("amber");
    expect(at("2026-09-22")).toBe("green");
  });

  it("doesn't call a due date late when there is no next act to be late on", () => {
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(500), next_action: null, next_action_due_at: hoursFromNow(-48) }), NOW)).toBe("green");
  });

  it("is green with a deadline ahead and nothing overdue, at risk, unresolved or blocked", () => {
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(500), lifecycle_state: "planning" }), NOW)).toBe("green");
    // An expert question still inside its time is waiting, not late.
    expect(riskLevel(row("x", { submission_deadline: hoursFromNow(500), awaiting_sme_count: 1 }), NOW)).toBe("green");
  });

  it("says nothing with no deadline and nothing late, never On track", () => {
    expect(riskLevel(row("x", { lifecycle_state: "package_acquisition" }), NOW)).toBeNull();
    expect(riskLevel(row("x", { lifecycle_state: "decision_pending", next_action: "Record the pursue decision", next_action_due_at: hoursFromNow(48) }), NOW)).toBeNull();
  });

  it("says nothing once the bid is sent or closed, whatever is still recorded", () => {
    for (const lifecycle_state of ["submitted", "awaiting_outcome", "won_closed", "lost_closed"])
      expect(riskLevel(row("x", { lifecycle_state, submission_deadline: hoursFromNow(-200), open_gate_count: 2, blocker: "Old blocker" }), NOW)).toBeNull();
  });
});

describe("handoffCard", () => {
  const subject = (over: Partial<HandoffSubject> = {}): HandoffSubject => ({
    rfp_name: "Saskatchewan Government Insurance RFP 26-26 Collections Services",
    issuer_name: "Saskatchewan Government Insurance",
    owner_name: "Nikki Parker",
    lead_name: "Dana Reyes",
    lifecycle_state: "analysis_in_progress",
    submission_deadline: hoursFromNow(40),
    submission_timezone: "CST",
    next_action: "Confirm the extracted deadline",
    next_action_due_at: hoursFromNow(6),
    blocker: null,
    open_gate_count: 0,
    ...over,
  });

  it("answers where, who, next and blocked in four sentences", () => {
    const card = handoffCard(subject(), NOW);
    expect(card.where).toContain("is at analysis in progress");
    expect(card.where).toContain("about 40 hours away");
    expect(card.where).toContain("Central time");
    expect(card.who).toBe("Nikki Parker owns it, with Dana Reyes as RFP lead.");
    expect(card.next).toContain("Confirm the extracted deadline");
    expect(card.waiting).toBe("Nothing is waiting.");
    expect(card.text.split("\n")).toHaveLength(4);
  });

  it("falls back to the team's clock when the deadline zone is a label it cannot convert", () => {
    const card = handoffCard(subject({ submission_timezone: "Eastern-ish" }), NOW);
    expect(card.where).toMatch(/Central time, given as Eastern-ish/);
  });

  it("reads a buyer's zone label as the zone it names", () => {
    const card = handoffCard(subject({ submission_deadline: "2026-10-15T19:00:00.000Z", submission_timezone: "CST" }), NOW);
    expect(card.where).toContain("Oct 15, 2:00 PM Central time");
  });

  it("names what it is waiting on when there is something", () => {
    const card = handoffCard(subject({ blocker: "Waiting on portal access" }), NOW);
    expect(card.waiting).toBe("Waiting on portal access.");
    expect(handoffCard(subject({ blocker: "Portal access from the buyer." }), NOW).waiting).toBe("Waiting: Portal access from the buyer.");
  });

  it("reports open requirement gates when nothing is waiting", () => {
    expect(handoffCard(subject({ open_gate_count: 1 }), NOW).waiting).toBe("Nothing is waiting. 1 requirement gate is still open.");
    expect(handoffCard(subject({ open_gate_count: 4 }), NOW).waiting).toBe("Nothing is waiting. 4 requirement gates are still open.");
  });

  it("names the next action when nothing is assigned or recorded", () => {
    const card = handoffCard(subject({ owner_name: null, lead_name: null, next_action: null, next_action_due_at: null, submission_deadline: null }), NOW);
    expect(card.who).toContain("Assign one from the RFP header");
    expect(card.next).toContain("Set one on the handoff card");
    expect(card.where).toContain("No submission deadline has been extracted yet");
  });
});
