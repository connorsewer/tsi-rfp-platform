import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { groupedLines, rfpOpenWork } from "./open-work-lines";
import { ASSIGN_WRITERS_PLACE, OPEN_WORK_PLACES, placeWords, viewOf } from "./open-work-places";
import { LITE_TABS, locateLiteTab } from "./stages";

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

  it("groups the lines as the drawer and the Overview show them", () => {
    const { db, rfp_id } = seed();
    const groups = groupedLines(rfpOpenWork(db, rfp_id, { now: NOW }).lines);
    expect(groups.map((g) => g.words)).toEqual(["Before final QA can start", "Before the send"]);
    expect(groups[0].lines.every((l) => l.check === "questions_approved")).toBe(true);
  });

  it("can-start is a fact: Final QA waits while questions are open, and draft-bound checks wait for a draft", () => {
    const { db, rfp_id } = seed({ drafted: false });
    const { lines } = rfpOpenWork(db, rfp_id, { now: NOW });
    const qa = lines.find((l) => l.check === "final_qa")!;
    expect(qa).toMatchObject({ can: false, when: "Starts when every question is approved.", place: { href: `/rfps/${rfp_id}/review/final-qa`, words: expect.any(String) } });
    const waiting = lines.filter((l) => ["compliance_matrix", "addenda_read", "submit_checks"].includes(l.check));
    expect(waiting.map((l) => l.check)).toEqual(["addenda_read", "submit_checks"]);
    for (const l of waiting) expect(l).toMatchObject({ can: false, when: "Starts when a draft answer exists." });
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
