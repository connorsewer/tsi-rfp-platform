import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { groupedLines, lineSub, linesByView, openWorkMany, rfpOpenWork } from "./open-work-lines";
import { ASSIGN_WRITERS_PLACE, OPEN_WORK_PLACES, placeWords, viewOf, whereDone } from "./open-work-places";
import { LITE_TABS, locateLiteTab, shownStages } from "./stages";
import { sendRowsOpen } from "@/lib/export/submission";

beforeEach(() => {
  vi.stubEnv("FINAL_QA_START", "itself");
  vi.stubEnv("SEND_CHECKS", "at_approval");
});
afterEach(() => vi.unstubAllEnvs());

const NOW = new Date("2026-11-20T00:00:00.000Z");

/**
 * D-481 step 3. PECO as the mockups drew it: 3 questions with no writer, 3 on Neil, 5 on Joana, one
 * gate on Lisa, one To confirm blank on Neil.
 */
function seed(opts: { drafted?: boolean } = {}) {
  const db: Db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "PECO", issuer_name: "PECO", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker" }).returning().get().rfp_id;
  const person = (name: string) => db.insert(S.people).values({ name }).returning().get().person_id;
  const neil = person("Neil Barker");
  const joana = person("Joana Moreira");
  const lisa = person("Lisa Reese");
  let ordinal = 0;
  const question = (owner: string | null, text = "") => {
    const r = db.insert(S.requirements).values({ rfp_id, requirement_text: `Question ${ordinal}`, normalized_requirement: `${ordinal}`, category: "general", source_label: `1.${ordinal}`, ordinal: ordinal++, mandatory_level: "requested", proposed_domain_owner_id: owner }).returning().get();
    if (text) db.insert(S.response_items).values({ rfp_id, requirement_id: r.requirement_id, response_text: text, status: "drafted" }).run();
    return r;
  };
  for (let i = 0; i < 3; i++) question(null);
  question(neil, opts.drafted === false ? "" : "TSI keeps records for [To confirm: how many years] years.");
  for (let i = 0; i < 2; i++) question(neil);
  for (let i = 0; i < 5; i++) question(joana);
  // D-509: the gate's expert is the person a writer chose (Lisa), not the row's writer (Neil).
  const gate = (expert: { expert_person_id?: string; expert_department_id?: string }) => {
    const row = db.insert(S.requirements).values({ rfp_id, requirement_text: "Carry insurance.", normalized_requirement: `g${ordinal}`, category: "insurance", source_label: `2.${ordinal}`, ordinal: ordinal++, mandatory_level: "requested", kind: "instruction", proposed_domain_owner_id: neil, ...expert, expert_set_by: "nikki.parker" }).returning().get();
    db.insert(S.requirement_gates).values({ requirement_id: row.requirement_id, rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "test", confidence: 0.9 }).run();
  };
  gate({ expert_person_id: lisa });
  return { db, rfp_id, neil, joana, lisa, gate, department: (name: string) => db.insert(S.departments).values({ name }).returning().get().department_id };
}

describe("D-481 step 3: open work's lines", () => {
  it("splits questions by writer and gates by expert, with nobody first, in the words Design read", () => {
    const { db, rfp_id } = seed();
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const words = lines.map((l) => l.words);
    expect(words.slice(0, 3)).toEqual(["Assign someone: 3 questions have no writer.", "Waiting on Joana: 5 questions.", "Waiting on Neil: 3 questions."]);
    expect(words).toContain("Waiting on Lisa: 1 gate to decide.");
    expect(words).toContain("Waiting on Neil: 1 answer has a blank marked To confirm.");
    expect(new Set(lines.map((l) => l.key)).size).toBe(lines.length);
  });

  it("a gate waits on its expert, a person or a department, never on the row's writer", () => {
    const { db, rfp_id, gate, department } = seed();
    gate({ expert_department_id: department("Risk Management") });
    const words = rfpOpenWork(db, rfp_id, { now: NOW }).lines.filter((l) => l.check === "open_gates").map((l) => l.words);
    expect(words).toEqual(["Waiting on Lisa: 1 gate to decide.", "Waiting on Risk Management: 1 gate to decide."]);
  });

  it("says 'you' only for the viewer's own lines, and the next step is theirs when they have one", () => {
    const { db, rfp_id, neil } = seed();
    const everyone = rfpOpenWork(db, rfp_id, { now: NOW });
    const mine = rfpOpenWork(db, rfp_id, { now: NOW, viewer: new Set([neil]) });
    expect(everyone.next?.words).toBe("Assign someone: 3 questions have no writer.");
    expect(mine.next?.words).toBe("Waiting on you: 3 questions.");
    // The list is the same for everyone; only the words for the viewer's own lines change.
    expect(mine.lines.map((l) => l.key)).toEqual(everyone.lines.map((l) => l.key));
  });

  it("sends the no-writer line to Plan and the writers' lines to Draft", () => {
    const { db, rfp_id } = seed();
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    expect(lines.find((l) => l.key === "questions_approved:nobody")?.place).toEqual({ href: `/rfps/${rfp_id}/plan#who-h`, words: "Go to Plan" });
    expect(lines.find((l) => l.key.startsWith("questions_approved:") && l.person)?.place?.words).toBe("Go to Draft");
    expect(lines.find((l) => l.check === "open_gates")?.place?.words).toBe("Go to Requirements");
  });

  it("with the team features hidden, work nobody holds says what is open and goes where it is done, never 'Assign someone'", () => {
    vi.stubEnv("TEAM_FEATURES", "off");
    const { db, rfp_id } = seed();
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const nobody = lines.find((l) => l.key === "questions_approved:nobody");
    expect(nobody?.words).toBe("3 questions are not approved yet.");
    expect(nobody?.place).toEqual({ href: `/rfps/${rfp_id}/review/approve`, words: "Go to Draft" });
    expect(lines.filter((l) => l.words.startsWith("Assign someone"))).toEqual([]);
    expect(lines.find((l) => l.key === "questions_approved:nobody")?.count).toBe(3);
  });

  it("groups the lines as the drawer and the Overview show them", () => {
    const { db, rfp_id } = seed();
    const groups = groupedLines(rfpOpenWork(db, rfp_id, { now: NOW }).lines);
    expect(groups.map((g) => g.words)).toEqual(["Usually before final QA", "Before the send"]);
    expect(groups[0].lines.every((l) => l.check === "questions_approved")).toBe(true);
  });

  it("can-start is a fact that orders and words a line, and never takes its press away (checks are records, not gates)", () => {
    const { db, rfp_id } = seed({ drafted: false });
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const qa = lines.find((l) => l.check === "final_qa")!;
    expect(qa).toMatchObject({ can: false, when: "Usually done after every question is approved.", place: { href: `/rfps/${rfp_id}/review/final-qa`, words: expect.any(String) } });
    const waiting = lines.filter((l) => ["compliance_matrix", "addenda_read", "submit_checks"].includes(l.check));
    expect(waiting.map((l) => l.check)).toEqual(["addenda_read", "submit_checks"]);
    for (const l of waiting) expect(l).toMatchObject({ can: false, when: "Usually done once a draft answer exists." });
    // No line, whatever it waits on, is without its press.
    for (const l of lines) expect(l.place, l.key).not.toBeNull();
  });
});

describe("D-481 step 3: the pages that read many RFPs or count by view", () => {
  it("the many-RFP read gives each RFP the lines its own read gives", () => {
    const a = seed();
    const other = a.db.insert(S.rfp_opportunities).values({ rfp_name: "NJNG", issuer_name: "NJNG", lifecycle_state: "drafting" }).returning().get().rfp_id;
    const many = openWorkMany(a.db, [a.rfp_id, other, a.rfp_id], { now: NOW, viewer: new Set([a.neil]) });
    expect([...many.keys()]).toEqual([a.rfp_id, other]);
    for (const id of [a.rfp_id, other]) {
      const one = rfpOpenWork(a.db, id, { now: NOW, viewer: new Set([a.neil]) });
      expect(many.get(id)!.lines).toEqual(one.lines);
      expect(many.get(id)!.next).toEqual(one.next);
    }
  });

  it("every line counts on one stage, where its work is done, even before it can start", () => {
    const { db, rfp_id } = seed({ drafted: false });
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const { stages } = linesByView(lines, true);
    const sum = (r: Record<string, number | undefined>) => Object.values(r).reduce((a: number, b) => a + (b ?? 0), 0);
    expect(sum(stages)).toBe(lines.length);
    // The no-writer line is on Plan; Final QA, though it usually waits, counts on Review.
    expect(stages.plan).toBe(1);
    expect(lines.find((l) => l.check === "final_qa")!.can).toBe(false);
    expect(stages.review).toBeGreaterThanOrEqual(1);
  });
});

describe("D-636: open work names no hidden stage with the switch off", () => {
  it("the final QA group and its line say the draft instead", () => {
    vi.stubEnv("TEAM_FEATURES", "off");
    const { db, rfp_id } = seed({ drafted: false });
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const words = [...groupedLines(lines).map((g) => g.words), ...lines.map(lineSub)];
    expect(words.filter((w) => /final QA/i.test(w))).toEqual([]);
    expect(groupedLines(lines).map((g) => g.words)).toContain("Before the draft is done");
  });
});

describe("D-636: one count of open work", () => {
  it("with the switch off, the header's count is the sum of the shown stages' chips and the Checklist's count", () => {
    vi.stubEnv("TEAM_FEATURES", "off");
    const { db, rfp_id } = seed({ drafted: false });
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const { stages } = linesByView(lines, false);
    const shown = shownStages(false).map((s) => s.key);
    expect(Object.keys(stages).filter((k) => !shown.includes(k as never))).toEqual([]);
    expect(Object.values(stages).reduce((a, b) => a + (b ?? 0), 0)).toBe(lines.length);
    const addenda = lines.find((l) => l.check === "addenda_read")!;
    expect(addenda.place?.href).toBe(`/rfps/${rfp_id}/package`);
    expect(whereDone("addenda_read", null, false)).toBe("triage");
    expect(sendRowsOpen(db, rfp_id, undefined, NOW).map((r) => r.key).sort()).toEqual(lines.map((l) => l.check).filter((c, i, all) => all.indexOf(c) === i).sort());
  });
});

describe("D-481 step 3: link words (Design's rule)", () => {
  const views = Object.entries({ ...OPEN_WORK_PLACES, assign_writers: ASSIGN_WRITERS_PLACE });

  it("every place opens a view in both lenses", () => {
    for (const [check, place] of views) {
      const [route, query = ""] = place.path.split("#")[0].split("?");
      expect(viewOf(place.path), check).not.toBeNull();
      expect(locateLiteTab(route.split("/"), query).tab, check).not.toBeNull();
    }
  });

  it("a default press says 'Go to' the view it opens, the same words in both lenses (Design, 18 Nov)", () => {
    for (const [check, place] of views.filter(([, p]) => !("words" in p))) expect(placeWords(place), check).toBe(`Go to ${viewOf(place.path)!.label}`);
  });

  it("each named press lands where its words say", () => {
    const lands: Record<string, (label: string, lite: string) => boolean> = {
      "Go to Draft": (_, lite) => lite === "Draft",
      "Fill it": (label) => label === "Answers",
      "Mark it on Files and checks": (label) => label === "Files and checks",
      "Open the list": (label) => label === "Checklist",
      "Open the matrix": (label) => label === "Compliance matrix",
    };
    for (const [check, place] of views.filter(([, p]) => "words" in p)) {
      const words = (place as { words: string }).words;
      const [route, query = ""] = place.path.split("#")[0].split("?");
      const lite = LITE_TABS.find((t) => t.key === locateLiteTab(route.split("/"), query).tab?.key)!.label;
      expect(lands[words]?.(viewOf(place.path)!.label, lite), `${check}: ${words}`).toBe(true);
    }
  });
});
