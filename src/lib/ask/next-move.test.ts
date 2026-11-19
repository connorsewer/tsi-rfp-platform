import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { practice_rfps, rfp_opportunities } from "@/lib/domain/schema";
import { ACT_KINDS } from "@/lib/today/acts";
import { NEXT_MOVE, NO_NEXT_MOVE, appMoves, nextMove, rfpNames, todayMoves } from "./next-move";

const composer = readFileSync("src/components/ask/composer.tsx", "utf8");
const panel = readFileSync("src/components/ask/ask-panel.tsx", "utf8");
const route = readFileSync("src/app/api/ask/next/route.ts", "utf8");
const ghost = readFileSync("src/components/ask/ghost.ts", "utf8");

describe("the ghost next move", () => {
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
    // Tab takes it: composerKey (composer.test.ts) gives Tab to the ghost only while one shows.
    expect(composer).toMatch(/if \(act === "ghost" && shown\) \{\s*e\.preventDefault\(\);\s*onGhost\(shown\);/);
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
    expect(body).toMatch(/const principal: Principal = \{ person_id: me\.personId, actor_id: me\.actorId, role: me\.role/);
    expect(body).toMatch(/const viewer = actsViewer\(principal\);/);
    expect(composer + panel).not.toMatch(/aria-live="(polite|assertive)"[^>]*ghost/i);
  });

  it("on Today, with no RFP in the address, takes the first act across the person's RFPs and names it", () => {
    const names = new Map([["sgi", "SGI RFP 26-26"], ["denver", "Denver Health RFP 1190"]]);
    const acts = [
      { kind: "record_decision" as const, rfpId: "denver" },
      { kind: "classify_intake" as const, rfpId: null },
      { kind: "confirm_fields" as const, rfpId: "hidden" },
      { kind: "draft_assigned" as const, rfpId: "denver" },
      { kind: "confirm_fields" as const, rfpId: "sgi" },
    ];
    expect(nextMove(acts, null, names)).toBe("Which sections of Denver Health RFP 1190 are mine to draft?");
    // Without names it is any other page off an RFP, and says nothing.
    expect(nextMove(acts, null)).toBeNull();
    expect(nextMove([{ kind: "record_decision", rfpId: "denver" }], null, names)).toBeNull();
  });

  it("reads Today's ghost only on Today, from page=today, and the RFP's own on an RFP page", () => {
    expect(ghost).toMatch(/const path = usePathname\(\);\s*const today = path === "\/today";/);
    expect(ghost).toMatch(/rfp_id \? `rfp=\$\{encodeURIComponent\(rfp_id\)\}&on=\$\{encodeURIComponent\(path\)\}` : today \? "page=today" : null/);
    const body = route.slice(route.indexOf("export async function GET"));
    expect(body).toMatch(/const today = !rfp_id && request\.nextUrl\.searchParams\.get\("page"\) === "today";/);
    expect(body).toMatch(/today \? nextMove\(acts, null, rfpNames\(db, acts, me\.actorId\)\) : nextMove\(acts, rfp_id\)/);
    // D3: the page's next act is read on an RFP page only, for the page the person is on.
    expect(body).toMatch(/const on = rfp_id \? \(request\.nextUrl\.searchParams\.get\("on"\)\?\.slice\(0, 300\) \?\? null\) : null;/);
    expect(body).toMatch(/const act = rfp_id && on \? await pageAct\(db, principal, on, rfp_id\) : null;/);
  });

  it("puts the page's next act first among the empty state's suggestions, keeping two questions (D3)", () => {
    expect(panel).toMatch(/const \{ next: ghost, act: nextAct \} = useGhost\(/);
    expect(panel).toMatch(/act=\{nextAct\}/);
    expect(panel).toMatch(/ghost=\{ask\.turns\.length === 0 && nextAct \? null : ghost\}/);
    expect(panel).toMatch(/const moves = act \? \[act, \.\.\.asks\.filter\(\(m\) => m !== act\)\.slice\(0, 2\)\] : asks;/);
  });
});

describe("Ask's suggestions on Today (Today as home, PR 1)", () => {
  const names = new Map([["sgi", "SGI RFP 26-26"], ["denver", "Denver Health RFP 1190"], ["regina", "City of Regina RFP 7"]]);
  const fill = appMoves(false);

  it("asks about the person's acts after the ghost's, in Today's order, each naming its RFP, three at most", () => {
    const acts = [
      { kind: "confirm_fields" as const, rfpId: "sgi" },
      { kind: "draft_assigned" as const, rfpId: "denver" },
      { kind: "assign_owner" as const, rfpId: "regina" },
      { kind: "waiting_buyer" as const, rfpId: "sgi" },
      { kind: "waiting_sme" as const, rfpId: "denver" },
    ];
    expect(nextMove(acts, null, names)).toBe("Which fields on SGI RFP 26-26 still need confirming?");
    expect(todayMoves(acts, names, fill)).toEqual(["Which sections of Denver Health RFP 1190 are mine to draft?", "Who could own City of Regina RFP 7?", "What are we waiting on the buyer for on SGI RFP 26-26?"]);
  });

  it("never says the ghost's sentence again, nor its kind of act (rule 6)", () => {
    const lists = [
      [{ kind: "assign_owner" as const, rfpId: "sgi" }, { kind: "assign_owner" as const, rfpId: "denver" }],
      [{ kind: "record_decision" as const, rfpId: "sgi" }, { kind: "confirm_fields" as const, rfpId: "denver" }, { kind: "waiting_sme" as const, rfpId: "denver" }],
      [{ kind: "draft_assigned" as const, rfpId: "denver" }],
    ];
    const moves: Partial<Record<string, string>> = NEXT_MOVE;
    for (const acts of lists) {
      const ghost = nextMove(acts, null, names)!;
      const kind = acts.find((a) => moves[a.kind])!.kind;
      const shown = todayMoves(acts, names, fill);
      expect(shown).not.toContain(ghost);
      for (const name of names.values()) expect(shown).not.toContain(moves[kind]!.replace("this RFP", name));
    }
    // Two RFPs wanting an owner: the ghost asks about the first, and no chip asks about the second.
    expect(todayMoves(lists[0], names, fill)).toEqual(fill);
  });

  it("names another RFP before naming one again", () => {
    const acts = [
      { kind: "confirm_fields" as const, rfpId: "sgi" },
      { kind: "draft_assigned" as const, rfpId: "sgi" },
      { kind: "waiting_sme" as const, rfpId: "sgi" },
      { kind: "assign_owner" as const, rfpId: "denver" },
    ];
    expect(todayMoves(acts, names, fill)).toEqual(["Who could own Denver Health RFP 1190?", "Which sections of SGI RFP 26-26 are mine to draft?", "Which expert questions on SGI RFP 26-26 are still waiting?"]);
  });

  it("gives one sentence for two acts of one kind, skips always-human and off-RFP acts, and fills from the app's own", () => {
    const acts = [
      { kind: "record_decision" as const, rfpId: "denver" },
      { kind: "confirm_fields" as const, rfpId: "sgi" },
      { kind: "draft_assigned" as const, rfpId: "denver" },
      { kind: "confirm_fields" as const, rfpId: "denver" },
      { kind: "draft_assigned" as const, rfpId: "sgi" },
      { kind: "library_review" as const, rfpId: null },
      { kind: "approve_plan" as const, rfpId: "regina" },
    ];
    expect(todayMoves(acts, names, fill)).toEqual(["Which sections of Denver Health RFP 1190 are mine to draft?", "What needs me today?", "Which RFPs are due next?"]);
    expect(todayMoves([], names, fill)).toEqual(fill);
    expect(todayMoves([], names, appMoves(true))[2]).toBe("How have we answered SOC 2 questions before?");
  });

  it("names no RFP the person can't see: its act gives no sentence, and isn't the ghost", () => {
    const acts = [
      { kind: "confirm_fields" as const, rfpId: "someone-elses-practice" },
      { kind: "draft_assigned" as const, rfpId: "denver" },
      { kind: "waiting_buyer" as const, rfpId: "someone-elses-practice" },
    ];
    expect(nextMove(acts, null, names)).toBe("Which sections of Denver Health RFP 1190 are mine to draft?");
    expect(todayMoves(acts, names, fill)).toEqual(fill);
  });

  it("fills from the same three the panel shows off an RFP", () => {
    const q = JSON.stringify;
    expect(panel).toContain(`: [${q(appMoves(false)[0])}, ${q(appMoves(false)[1])}, viewer ? ${q(appMoves(true)[2])} : ${q(appMoves(false)[2])}];`);
  });

  it("reads names in one go, and a practice RFP only for the person working it (D-132)", () => {
    const db = openDb(":memory:");
    const add = (rfp_name: string, issuer_name: string, solicitation_number: string | null = null) =>
      db.insert(rfp_opportunities).values({ rfp_name, issuer_name, solicitation_number }).returning().get().rfp_id;
    const sgi = add("Collections Services", "Saskatchewan Government Insurance", "26-26");
    const mine = add("Practice: Sample RFP", "Sample City");
    const theirs = add("Practice: Sample RFP", "Sample Town");
    const retired = add("Practice: Old sample", "Sample Village");
    db.insert(practice_rfps)
      .values([
        { rfp_id: mine, actor_id: "nikki.parker" },
        { rfp_id: theirs, actor_id: "neil.brooks" },
        { rfp_id: retired, actor_id: "nikki.parker", retired_at: "2026-10-01T00:00:00.000Z" },
      ])
      .run();
    const acts = [sgi, mine, theirs, retired].map((rfpId) => ({ kind: "confirm_fields" as const, rfpId }));
    const read = rfpNames(db, [...acts, { kind: "record_decision", rfpId: "never-asked" }], "nikki.parker");
    expect(Object.fromEntries(read)).toEqual({ [sgi]: "SGI RFP 26-26", [mine]: "Practice: Sample RFP" });
    expect(rfpNames(db, [{ kind: "record_decision", rfpId: sgi }], "nikki.parker").size).toBe(0);
  });
});

