import { describe, expect, it, onTestFinished, vi } from "vitest";
import { requireState, type RfpRow } from "@/lib/decide/context";
import { liteMoreViews, LITE_TABS, locate, shownLiteTabs, shownStageIndex, shownStageOf, shownStages, stageOfState, stageProgress, STAGES, type StageFacts } from "@/lib/rfp/stages";
import { lifecycleWord, rfpIs } from "@/lib/rfp/state-words";
import { RFP_LIFECYCLE_STATE } from "@/lib/domain/enums";
import { NAV_PLACES } from "@/lib/shell/nav";
import { ACT_PAGE, actPagePath } from "@/lib/actions/act-page";
import { goToEntries } from "@/lib/shell/palette-entries";
import { isBidStep, isTeamPlace, isTeamView, shownHref, teamPageInstead, TEAM_RFP_PAGES } from "@/lib/shell/team-features";
import { policy } from "@/config/policy";

const RFP = "/rfps/r1";
/** The team's five steps: upload, mark the structure, draft, export, upload the final. */
const BID_PATH = ["package", "requirements", "extraction", "drafting", "drafting/document", "drafting/library", "drafting/registry", "drafting/proposal", "review/approve", "export", "exhibits"];

function barHrefs(team: boolean): string[] {
  const full = shownStages(team).flatMap((s) => s.sub.map((v) => v.path));
  const lite = [...shownLiteTabs(team).map((t) => t.path), ...liteMoreViews({ matrix: true }, undefined, team).flatMap((g) => g.views.map((v) => v.path))];
  return [...full, ...lite].map((p) => `${RFP}/${p}`);
}

const hidden = (href: string) => teamPageInstead(href.split(/[?#]/)[0], false) !== null;

describe("D-619 team features switch", () => {
  it("is off on live, approved", () => {
    expect(policy.workspace.team_features.value).toBe(false);
    expect(policy.workspace.team_features.status).toBe("approved");
  });

  it("off: no bar, rail or palette link opens a hidden page", () => {
    const inBars = (href: string) => { const view = href.split(`${RFP}/`)[1] ?? ""; return (isTeamView(view) && !isBidStep(view)) || isTeamPlace(href); };
    const links = [...barHrefs(false), ...NAV_PLACES.filter((p) => !isTeamPlace(p.href)).map((p) => p.href), ...goToEntries(`${RFP}/drafting`, false).map((e) => e.href)];
    expect(links.filter((l) => hidden(l) || inBars(l))).toEqual([]);
    expect(goToEntries("/today", false).map((e) => e.href)).not.toContain("/insights");
  });

  it("off: every bid-path page is still on both bars, and none redirects", () => {
    const shown = new Set(barHrefs(false));
    for (const p of BID_PATH) {
      expect(shown.has(`${RFP}/${p}`), p).toBe(true);
      expect(teamPageInstead(`${RFP}/${p}`, false), p).toBeNull();
    }
  });

  it("off: a hidden page opens the Document, Insights opens Today, and a file under a hidden page still serves", () => {
    for (const p of TEAM_RFP_PAGES) if (p !== "plan" && p !== "submission") expect(teamPageInstead(`${RFP}/${p}`, false)).toBe(`${RFP}/drafting/document`);
    expect(teamPageInstead("/insights", false)).toBe("/today");
    expect(teamPageInstead(`${RFP}/submission/matrix`, false)).toBeNull();
    expect(teamPageInstead(`${RFP}/decision/summary/file`, false)).toBeNull();
    expect(teamPageInstead("/insights/export", false)).toBeNull();
  });

  it("off: a bid can still be marked as sent and a form given its file, and no outside link is redirected", () => {
    expect(teamPageInstead(`${RFP}/submission`, false)).toBeNull();
    expect(teamPageInstead(`${RFP}/plan`, false)).toBeNull();
    expect(teamPageInstead("/r/abc123", false)).toBeNull();
    expect(teamPageInstead("/r/abc123/review", false)).toBeNull();
  });

  it("off: the bars drop Plan and assign, Review, Debrief, Sign-off and Go or no-go; hidden stages fold to Draft or Submit", () => {
    const stages = shownStages(false);
    expect(stages.map((s) => s.label)).toEqual(["Triage", "Draft", "Submit"]);
    expect(stages[shownStageIndex(stages, "review")].key).toBe("draft");
    expect(shownLiteTabs(false).map((t) => t.key)).toEqual(["start", "draft", "send"]);
    expect(stages[shownStageIndex(stages, "plan")].key).toBe("draft");
    expect(stages[shownStageIndex(stages, "debrief")].key).toBe("submit");
    expect(stages.flatMap((s) => s.sub).filter((v) => isTeamView(v.path)).map((v) => v.path)).toEqual(["plan", "submission"]);
  });

  it("off: an RFP in review has its dot on Draft, Draft is not done, and Draft carries the count to approve", () => {
    const f: StageFacts = { state: "owner_review", triageWaits: false, extracted: true, hasDecision: true, hasTier: true, questions: 10, drafted: 10, done: 4, approved: 4, toApprove: 6, submitted: false, hasOutcome: false, hasOwner: true };
    expect(shownStageOf(f.state, false)).toBe("draft");
    expect(stageProgress("draft", f, false)).toEqual({ done: false, text: "6 to approve", behind: false });
    expect(stageProgress("triage", f, false).done).toBe(true);
    expect(stageProgress("draft", f, true).done).toBe(true);
    expect(stageProgress("draft", f, true).text).toBeNull();
  });

  it("D-636 off: a bid step sits in one shown stage, and the crumb's stage, the lit step and the lit tab agree", () => {
    const stages = shownStages(false);
    for (const p of [...BID_PATH, "plan", "submission"]) {
      const holders = stages.filter((s) => s.sub.some((v) => v.path === p));
      expect(holders.map((s) => s.key), p).toHaveLength(1);
      const { stage, sub } = locate(p.split("/"), "", false);
      expect(stage?.key, p).toBe(holders[0].key);
      expect(stage?.sub.includes(sub!), p).toBe(true);
    }
    expect(locate(["plan"], "", false).stage?.label).toBe("Draft");
    expect(stages.find((s) => s.key === "submit")!.sub.map((v) => v.label)).toEqual(["Export", "Exhibits", "Checklist"]);
    expect(locate(["plan"], "", true).stage?.label).toBe("Plan & assign");
  });

  it("To approve is reachable from the Full bar or Lite's views, with the switch off and on", () => {
    for (const team of [false, true]) {
      const full = shownStages(team).flatMap((s) => s.sub.map((v) => v.path));
      const lite = liteMoreViews({}, undefined, team).flatMap((g) => g.views.map((v) => v.path));
      expect(full, String(team)).toContain("review/approve");
      expect(full.includes("review/approve") || lite.includes("review/approve")).toBe(true);
    }
  });

  it("on: everything shows, as before", () => {
    expect(shownStages(true)).toBe(STAGES);
    expect(shownLiteTabs(true)).toBe(LITE_TABS);
    expect(barHrefs(true).filter(hidden).length).toBeGreaterThan(0);
    for (const p of TEAM_RFP_PAGES) expect(teamPageInstead(`${RFP}/${p}`, true)).toBeNull();
    expect(teamPageInstead("/insights", true)).toBeNull();
  });
});

describe("D-619 stage words agree with the shorter bar", () => {
  const hidden = STAGES.filter((s) => !shownStages(false).some((t) => t.key === s.key)).map((s) => s.label);

  it("with the switch off, every lifecycle state reads as a shown stage", () => {
    const shown = new Set(shownStages(false).map((s) => s.key));
    for (const s of RFP_LIFECYCLE_STATE) expect(shown, s).toContain(shownStageOf(s, false));
  });

  it("with the switch off, no stage word names a hidden stage", () => {
    expect(hidden.length).toBeGreaterThan(0);
    for (const s of RFP_LIFECYCLE_STATE) {
      const words = [lifecycleWord(s, false), rfpIs(s, false)];
      for (const h of hidden) for (const w of words) expect(w, s).not.toContain(h);
    }
  });

  it("with the switch off, a refusal for the wrong stage names no hidden stage", () => {
    vi.stubEnv("TEAM_FEATURES", "off");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    for (const s of RFP_LIFECYCLE_STATE)
      for (const allowed of RFP_LIFECYCLE_STATE) {
        if (allowed === s) continue;
        let said = "";
        try {
          requireState({ lifecycle_state: s } as RfpRow, [allowed], "This");
        } catch (e) {
          said = (e as Error).message;
        }
        for (const h of hidden) expect(said, `${s} / ${allowed}`).not.toContain(h);
      }
  });

  it("with the switch on, stage words are the lifecycle's own", () => {
    for (const s of RFP_LIFECYCLE_STATE) expect(shownStageOf(s, true)).toBe(stageOfState(s));
  });
});

describe("D-619 no link opens a hidden page", () => {
  it("with the switch off, an act's page is shown or not linked, and bid steps keep theirs", () => {
    const page = (name: string) => shownHref(actPagePath(name, { rfp_id: "r1" }), false);
    for (const name of Object.keys(ACT_PAGE)) {
      const href = page(name);
      if (href) expect(teamPageInstead(href.split(/[?#]/)[0], false), name).toBeNull();
    }
    expect(page("go_no_go_link")).toBeNull();
    expect(page("submission_record_receipt")).toBe("/rfps/r1/submission");
    expect(page("plan_set_tier")).toBe("/rfps/r1/plan");
  });
});
