import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACT_KINDS } from "@/lib/today/acts";
import { NEXT_MOVE, NO_NEXT_MOVE, nextMove } from "./next-move";

const composer = readFileSync("src/components/ask/composer.tsx", "utf8");
const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");
const route = readFileSync("src/app/api/ask/next/route.ts", "utf8");

describe("the ghost next move (R5b, oversight's six conditions)", () => {
  it("places every kind of act in one list or the other, never both", () => {
    for (const kind of ACT_KINDS) expect(kind in NEXT_MOVE !== kind in NO_NEXT_MOVE, kind).toBe(true);
  });

  it("never offers an always-human act", () => {
    for (const kind of ["decide_gates", "record_decision", "assign_tier", "approve_plan", "review_section", "review_answers", "approve_dispatch", "attest_package", "sign_off_final_qa", "authorize_submission", "record_receipt", "confirm_sent"] as const) {
      expect(NO_NEXT_MOVE[kind], kind).toMatch(/^always-human/);
    }
  });

  it("says this RFP in the app's own words, as a question for Ask to read", () => {
    for (const sentence of Object.values(NEXT_MOVE)) {
      expect(sentence).toMatch(/\bthis RFP\b.*\?$/);
      expect(sentence.length).toBeLessThanOrEqual(60);
    }
  });

  it("takes the first act on the page's RFP that has one, in Today's order, and nothing elsewhere", () => {
    const acts = [
      { kind: "confirm_fields" as const, rfpId: "other" },
      { kind: "record_decision" as const, rfpId: "here" },
      { kind: "waiting_buyer" as const, rfpId: "here" },
      { kind: "assign_owner" as const, rfpId: "here" },
    ];
    expect(nextMove(acts, "here")).toBe(NEXT_MOVE.waiting_buyer);
    expect(nextMove(acts, "nowhere")).toBeNull();
    expect(nextMove(acts, null)).toBeNull();
    expect(nextMove([{ kind: "record_decision", rfpId: "here" }], "here")).toBeNull();
  });

  it("shows only in an empty box, idle and not editing; Tab takes it; Enter never sends it", () => {
    expect(composer).toMatch(/const shown = ghost && !draft && !running && !editing \? ghost : null;/);
    expect(composer).toMatch(/if \(e\.key === "Tab" && shown\) \{\s*e\.preventDefault\(\);\s*onGhost\(shown\);/);
    // Enter submits the draft, which is empty while the ghost shows: the ghost is never in it.
    expect(composer).not.toMatch(/onSubmit\([^)]*shown/);
    expect(composer).toMatch(/Suggestion: \{shown\}, Tab to use it/);
    expect(composer).toMatch(/aria-describedby=\{shown \? ghostId : undefined\}/);
  });

  it("is chosen from the page's RFP, and a taken ghost is untouched for Esc until changed", () => {
    expect(panel).toMatch(/useGhost\(shell\.rfpId && shell\.rfpId === rfpIn\(shell\.path\) \? shell\.rfpId : null, running\)/);
    expect(panel).toMatch(/onGhost=\{\(text\) => \{\s*setPicked\(text\);\s*setDraft\(text\);/);
  });

  it("answers Ask off before anything is read, and reads only the signed-in person's own acts", () => {
    const body = route.slice(route.indexOf("export async function GET"));
    expect(body.indexOf("askOn()")).toBeGreaterThan(-1);
    expect(body.indexOf("askOn()")).toBeLessThan(body.indexOf("currentMe()"));
    expect(body.indexOf("currentMe()")).toBeLessThan(body.indexOf("getDb()"));
    expect(body).toMatch(/actsViewer\(\{ person_id: me\.personId, actor_id: me\.actorId, role: me\.role/);
    expect(composer + panel).not.toMatch(/aria-live="(polite|assertive)"[^>]*ghost/i);
  });
});
