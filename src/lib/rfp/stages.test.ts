import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { APART_VIEWS, currentStage, lensFor, LITE_LANDING, LITE_TABS, liteMoreViews, liteTabViews, locate, locateLiteTab, openWords, viewWhere, RFP_VIEWS, nextStagePath, stageOfState, stageProgress, STAGES, type LiteTabKey, type StageFacts } from "./stages";

const ALL_TABS = ["package", "extraction", "requirements", "qa", "exhibits", "decision", "plan", "drafting", "drafting/document", "drafting/registry", "drafting/library", "drafting/proposal", "drafting/matrix", "review", "review/approve", "review/final-qa", "export", "submission", "submission/debrief", "timeline", "overview", "start"];

const F: StageFacts = { state: "final_qa", triageWaits: false, extracted: true, hasDecision: true, hasTier: true, questions: 83, drafted: 83, done: 1, approved: 1, toApprove: 82, submitted: false, hasOutcome: false, hasOwner: true };
const progress = (key: Parameters<typeof stageProgress>[0], f: StageFacts) => stageProgress(key, f, true);

describe("stages", () => {
  it("maps every existing tab route onto Nikki's stages, the Overview and Activity apart", () => {
    const expected: Record<string, string | null> = {
      package: "triage", extraction: "triage", requirements: "triage", qa: "plan", exhibits: "submit", decision: "triage", plan: "plan",
      drafting: "draft", "drafting/document": "draft", "drafting/registry": "draft", "drafting/library": "draft", "drafting/proposal": "draft", "drafting/matrix": "draft", review: "review", "review/approve": "draft", "review/final-qa": "review",
      export: "submit", submission: "submit", "submission/debrief": "debrief", timeline: null, overview: null, start: null,
    };
    for (const tab of ALL_TABS) expect(locate(tab.split("/")).stage?.key ?? null).toBe(expected[tab]);
  });

  it("picks the longest sub-view; To approve is its own Review view", () => {
    expect(locate(["drafting", "registry"]).sub?.label).toBe("Facts registry");
    expect(locate(["drafting"]).sub?.label).toBe("Answers");
    // A filter on Answers never flips the lit stage; To approve is a route of its own.
    expect(locate(["drafting"], "filter=review&requirement=x").stage?.key).toBe("draft");
    expect(locate(["review", "approve"], "filter=all").sub?.label).toBe("To approve");
    expect(locate(["review", "final-qa"]).sub?.label).toBe("Final QA");
    expect(locate(["review"], "view=packets").sub?.label).toBe("Reviewer packets");
    expect(locate(["requirements"]).stage?.key).toBe("triage");
    expect(locate(["qa"]).stage?.key).toBe("plan");
    expect(locate(["exhibits"]).sub?.label).toBe("Exhibits");
    expect(locate(["drafting"], "filter=mine").stage?.key).toBe("draft");
    expect(locate(["submission", "debrief"]).stage?.key).toBe("debrief");
    expect(locate(["timeline"]).stage).toBeNull();
    expect(locate(["extraction"]).sub?.label).toBe("Fields");
  });

  it("links every sub-view to an existing tab route", () => {
    for (const v of [...STAGES.flatMap((s) => s.sub), ...RFP_VIEWS]) expect(ALL_TABS).toContain(v.path.split("?")[0]);
  });

  it("writes progress from data and lands /rfps/[id] on the stage the lifecycle names", () => {
    expect(currentStage(F)).toBe("review");
    expect(progress("draft", F).done).toBe(true);
    expect(progress("triage", F).done).toBe(true);
    expect(progress("review", F).done).toBe(false);
    expect(progress("review", F).text).toBe(`${F.toApprove} to approve`);
    // One drafted and approved: To approve is empty, so the tab shows no count.
    expect(progress("review", { ...F, drafted: 1, done: 1, approved: 1, toApprove: 0 }).text).toBeNull();
    expect(progress("draft", { ...F, drafted: 10 }).text).toBe("10 of 83");
    expect(progress("debrief", { ...F, state: "won_closed", hasOutcome: true }).done).toBe(true);
    expect(progress("debrief", { ...F, state: "awaiting_outcome" }).done).toBe(false);
    expect(nextStagePath(F)).toBe("review/approve");
    expect(nextStagePath({ ...F, done: 83 })).toBe("review/final-qa");
    // D-151 with D-520: the Triage checks hold the landing on Files until a bid decision only while a pursue waits on them; unread files always do.
    const triage = { ...F, state: "decision_pending" };
    expect(nextStagePath({ ...triage, hasDecision: false })).toBe("decision");
    expect(nextStagePath({ ...triage, triageWaits: true, hasDecision: false })).toBe("package");
    expect(nextStagePath({ ...triage, triageWaits: true })).toBe("decision");
    expect(nextStagePath({ ...triage, extracted: false })).toBe("package");
    expect(nextStagePath({ ...F, state: "no_pursue_closed" })).toBe("decision");
    // A pursue lands on Plan & assign.
    expect(currentStage({ ...F, state: "pursue_approved" })).toBe("plan");
    expect(nextStagePath({ ...F, state: "pursue_approved" })).toBe("plan");
    expect(nextStagePath({ ...F, state: "drafting", drafted: 3 })).toBe("drafting");
    expect(nextStagePath({ ...F, state: "submission_ready" })).toBe("submission");
    expect(nextStagePath({ ...F, state: "awaiting_outcome", submitted: true })).toBe("submission/debrief");
  });

  it("keeps the ring on a stage behind whose own act still waits, and counts it (D-200)", () => {
    const drafting = { ...F, state: "drafting", drafted: 3, hasOwner: false };
    expect(progress("plan", drafting)).toEqual({ done: false, text: "1 open", behind: true });
    expect(progress("triage", drafting).done).toBe(true);
    expect(progress("plan", { ...drafting, hasOwner: true })).toEqual({ done: true, text: null, behind: false });
    // The stage the RFP is in says nothing extra; Today carries the act.
    expect(progress("plan", { ...drafting, state: "planning" })).toEqual({ done: false, text: null, behind: false });
    // A closed RFP's stages are history.
    expect(progress("plan", { ...drafting, state: "won_closed", hasOutcome: true }).done).toBe(true);
  });

  it("names every lifecycle state with one of the six stages", () => {
    expect(stageOfState("package_acquisition")).toBe("triage");
    expect(stageOfState("decision_pending")).toBe("triage");
    expect(stageOfState("pursue_approved")).toBe("plan");
    expect(stageOfState("tier_assigned")).toBe("plan");
    expect(stageOfState("planning")).toBe("plan");
    expect(stageOfState("drafting")).toBe("draft");
    expect(stageOfState("final_qa")).toBe("review");
    expect(stageOfState("submission_ready")).toBe("submit");
    expect(stageOfState("won_closed")).toBe("debrief");
    expect(stageOfState("no_pursue_closed")).toBe("triage");
  });

  it("lands a writer on the Document once there are questions in Draft or Review; everyone else on the stage", () => {
    const f = (state: string, questions = 4) => ({ state, triageWaits: false, extracted: true, hasDecision: true, hasTier: true, questions, drafted: 1, done: 0, approved: 0, toApprove: 1, submitted: false, hasOutcome: false, hasOwner: true });
    expect(lensFor("writer", f("drafting"))).toEqual({ landing: "drafting/document#start", background: ["triage", "plan"] });
    expect(lensFor("writer", f("owner_review")).landing).toBe("drafting/document#start");
    expect(lensFor("writer", f("drafting", 0)).landing).toBeNull();
    expect(lensFor("writer", f("planning")).landing).toBeNull();
    expect(lensFor("writer", f("submission_ready")).landing).toBeNull();
    expect(lensFor("super_admin", f("drafting")).landing).toBeNull();
    expect(lensFor("viewer", f("drafting")).landing).toBeNull();
  });
});

/** Every page under /rfps/[id]/, read from disk, so a new page with no Lite tab fails here. A dynamic segment reads as "x". */
function rfpPages(dir = join(process.cwd(), "src/app/rfps/[rfp_id]"), at: string[] = []): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? rfpPages(join(dir, e.name), [...at, e.name.startsWith("[") ? "x" : e.name]) : e.name === "page.tsx" ? [at.join("/")] : [],
  );
}

describe("Lite tabs (D-516)", () => {
  it("lights exactly the expected Lite tab for every RFP page on disk", () => {
    const expected: Record<string, LiteTabKey> = {
      "": "start", start: "start", overview: "start", timeline: "start",
      package: "start", requirements: "start", extraction: "start", plan: "start", qa: "start",
      drafting: "draft", "drafting/document": "draft", "drafting/registry": "draft", "drafting/library": "draft", "drafting/proposal": "draft", "drafting/matrix": "draft", "drafting/changes": "draft", "review/approve": "draft",
      review: "signoff",
      export: "send", "export/changes/x": "send", exhibits: "send", submission: "send", "review/final-qa": "send", "submission/debrief": "send",
      decision: "decide", "decision/summary": "decide",
    };
    const pages = rfpPages();
    expect(pages.length).toBeGreaterThan(20);
    for (const page of pages) expect(locateLiteTab(page ? page.split("/") : []).tab?.key, page).toBe(expected[page]);
    expect(locateLiteTab(["review"], "view=packets").tab?.key).toBe("signoff");
  });

  it("opens each Lite tab on a view that lights that same tab, and lists that view first or among its views", () => {
    for (const tab of LITE_TABS) {
      const [path, search = ""] = tab.path.split("?");
      const { tab: lit, sub } = locateLiteTab(path.split("/"), search);
      expect(lit?.key, tab.key).toBe(tab.key);
      expect(liteTabViews(tab.key)).toContain(sub);
    }
  });

  it("puts every view except a tab's own page in More views, under the tab it lights, so each is two presses away", () => {
    const listed = liteMoreViews({ matrix: true }).flatMap((g) => g.views.map((v) => ({ tab: g.tab.key, v })));
    const all = [...APART_VIEWS, ...STAGES.flatMap((s) => s.sub)];
    for (const v of all) {
      const own = LITE_TABS.some((t) => t.path === v.path);
      const hits = listed.filter((l) => l.v === v);
      expect(hits.length, v.path).toBe(own ? 0 : 1);
      if (!own) expect(hits[0].tab, v.path).toBe(v.lite);
    }
    expect(liteMoreViews().flatMap((g) => g.views).some((v) => v.only === "matrix")).toBe(false);
    // The tab on screen leads the menu; no item repeats its tab's name.
    expect(liteMoreViews({}, "send")[0].tab.key).toBe("send");
    for (const g of liteMoreViews({ matrix: true })) for (const v of g.views) expect(v.liteLabel ?? v.label, v.path).not.toBe(g.tab.label);
  });

  it("gives every Full view a Lite tab, so the two bars cannot drift", () => {
    for (const v of STAGES.flatMap((s) => s.sub)) expect(LITE_TABS.map((p) => p.key)).toContain(v.lite);
    expect(LITE_LANDING).toBe(LITE_TABS[0].path);
  });
});

describe("D-650 (X-60): one name for the press that opens a next step", () => {
  it("names the view the link lands on, with the stages shown", () => {
    expect(openWords(viewWhere("r", "/rfps/r/submission#s-receipt", false), "/rfps/r/submission#s-receipt")).toBe("Open Checklist");
    expect(openWords(viewWhere("r", "/rfps/r/plan", false), "/rfps/r/plan")).toBe("Open Plan");
    expect(openWords(viewWhere("r", "/today?act=x", false), "/today?act=x")).toBe("Open on Today");
    expect(viewWhere("r", "/rfps/other/plan", false)).toBeNull();
    expect(viewWhere("r", "/rfps/r2/plan", false)).toBeNull();
  });
  it("names the Overview and the RFP itself, never a bare Open it", () => {
    expect(openWords(viewWhere("r", "/rfps/r/overview#ov-open", false), "/rfps/r/overview#ov-open")).toBe("Open Overview");
    expect(openWords(viewWhere("r", "/rfps/r?assign=1", true), "/rfps/r?assign=1")).toBe("Open the RFP");
    expect(openWords(viewWhere("r", "/rfps/r#crm-match", true), "/rfps/r#crm-match")).toBe("Open the RFP");
  });
});
