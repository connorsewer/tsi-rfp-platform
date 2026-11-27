import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { OPEN_WORK_KINDS, type OpenWorkKind } from "@/lib/rfp/open-work";
import { rfpOpenWork, type OpenLine } from "@/lib/rfp/open-work-lines";
import { questionStates } from "@/lib/review/question-done";
import { rfpActs, type Act } from "./acts";
import { peopleViewer, teamViewer } from "./viewer";

beforeEach(() => {
  vi.stubEnv("FINAL_QA_START", "itself");
  vi.stubEnv("SEND_CHECKS", "at_approval");
});
afterEach(() => vi.unstubAllEnvs());

const NOW = new Date("2026-11-20T00:00:00.000Z");
const NIKKI = "nikki.parker";

/** PECO as the mockups drew it: 3 questions with no writer, 3 on Neil (one drafted with a To confirm blank), 5 on Joana, one gate on Lisa. */
function seed() {
  const db: Db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "PECO", issuer_name: "PECO", lifecycle_state: "drafting", opportunity_owner_id: NIKKI }).returning().get().rfp_id;
  const person = (name: string) => db.insert(S.people).values({ name }).returning().get().person_id;
  const neil = person("Neil Barker");
  const joana = person("Joana Moreira");
  const lisa = person("Lisa Reese");
  let ordinal = 0;
  const question = (owner: string | null, text = "") => {
    const r = db.insert(S.requirements).values({ rfp_id, requirement_text: `Question ${ordinal}`, normalized_requirement: `${ordinal}`, category: "general", source_label: `1.${ordinal}`, ordinal: ordinal++, mandatory_level: "requested", proposed_domain_owner_id: owner }).returning().get();
    if (text) db.insert(S.response_items).values({ rfp_id, requirement_id: r.requirement_id, response_text: text, status: "drafted" }).run();
  };
  for (let i = 0; i < 3; i++) question(null);
  question(neil, "TSI keeps records for [To confirm: how many years] years.");
  for (let i = 0; i < 2; i++) question(neil);
  for (let i = 0; i < 5; i++) question(joana);
  const row = db.insert(S.requirements).values({ rfp_id, requirement_text: "Carry insurance.", normalized_requirement: "g", category: "insurance", source_label: "2.1", ordinal: ordinal++, mandatory_level: "requested", kind: "instruction", proposed_domain_owner_id: neil, expert_person_id: lisa, expert_set_by: NIKKI }).returning().get();
  db.insert(S.requirement_gates).values({ requirement_id: row.requirement_id, rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "test", confidence: 0.9 }).run();
  return { db, rfp_id, neil, joana, lisa };
}

type Seed = ReturnType<typeof seed>;
// The deal owner here is the team queue (keeper); anyone else reads only their own acts.
const today = (s: Seed, who: string) => rfpActs(s.db, who === NIKKI ? teamViewer() : peopleViewer([who]), s.rfp_id, NOW);
const count = (title: string) => Number(/(\d+)/.exec(title)?.[1] ?? 0);
/** The rows on one Today that carry a line, by the line keys each row names. */
const rowsFor = (acts: Act[], key: string) => acts.filter((a) => a.lines?.includes(key));
const team = (s: Seed, acts: Act[]) => acts.find((a) => a.id === `open_line:${s.rfp_id}:team`);

/**
 * D-481 step 3 (plan rev 26, Code's held-equal test; Design 18 Nov): for every open-work kind, where its lines reach
 * Today and what each row must count. A new kind with no entry here fails, so no line can be left off Today or doubled.
 * Every line nobody holds is in the RFP's one team row; a kept act carries the rest, or the line is its holder's own row.
 */
const ROWS: Record<OpenWorkKind, (s: Seed, l: OpenLine) => void> = {
  // A writer's line: their draft_assigned plus their answers waiting for approval. The deal owner's Waiting row counts
  // only the questions with no draft, since review_answers on that Today carries the drafted ones (Code, 18 Nov).
  // The no-writer line: the team row.
  questions_not_done: (s, l) => {
    if (l.person === null) return void expect(team(s, today(s, NIKKI))!.lines).toContain(l.key);
    const writer = l.person as string;
    const notDrafted = today(s, writer).filter((a) => a.kind === "draft_assigned").map((a) => count(a.title))[0] ?? 0;
    const states = questionStates(s.db, s.rfp_id).filter((q) => q.owner === writer);
    const toApprove = states.filter((q) => q.drafted && !q.done).length;
    expect(notDrafted + toApprove, l.key).toBe(l.count);
    expect(rowsFor(today(s, writer), l.key), l.key).toHaveLength(0);
    const waiting = rowsFor(today(s, NIKKI), l.key);
    const undrafted = states.filter((q) => !q.drafted).length;
    if (!undrafted) return void expect(waiting, l.key).toHaveLength(0);
    expect(waiting[0], l.key).toMatchObject({ group: "waiting" });
    expect(count(waiting[0].title), l.key).toBe(undrafted);
  },
  // Before a pursue, decide_gates carries every gate line: its count is their sum.
  gates_not_decided: (s, l) => {
    const decide = today(s, NIKKI).find((a) => a.kind === "decide_gates")!;
    const all = rfpOpenWork(s.db, s.rfp_id, { now: NOW }).lines.filter((x) => x.kind === "gates_not_decided");
    expect(count(decide.title)).toBe(all.reduce((n, x) => n + x.count, 0));
    expect(rowsFor(today(s, NIKKI), l.key)).toHaveLength(0);
  },
  // The writer's own row, and a Waiting row for the deal owner.
  to_confirm: (s, l) => {
    const own = rfpOpenWork(s.db, s.rfp_id, { now: NOW, viewer: new Set([l.person as string]) }).lines.find((x) => x.key === l.key)!;
    expect(rowsFor(today(s, l.person as string), l.key)[0]).toMatchObject({ mine: true, title: own.words });
    expect(rowsFor(today(s, NIKKI), l.key)[0]).toMatchObject({ group: "waiting" });
  },
  // Design MUST 3: a portal check is in the team row, never a row of its own.
  portal_checks: (s, l) => expect(team(s, today(s, NIKKI))!.lines).toContain(l.key),
  // Start or sign off while one shows (never hidden by another line); before that, the team row.
  final_qa_not_signed_off: (s, l) => {
    const qa = today(s, NIKKI).filter((a) => a.kind === "start_final_qa" || a.kind === "sign_off_final_qa");
    const inTeam = !!team(s, today(s, NIKKI))?.lines?.includes(l.key);
    expect(qa.length + (inTeam ? 1 : 0)).toBe(1);
  },
  // Every other kind nobody holds: the team row, with its words in the row's detail.
  answers_not_checked: (s, l) => expect(team(s, today(s, NIKKI))!.evidenceSummary).toContain(l.words),
  buyer_forms: (s, l) => expect(team(s, today(s, NIKKI))!.evidenceSummary).toContain(l.words),
  mandatory_open: (s, l) => expect(team(s, today(s, NIKKI))!.evidenceSummary).toContain(l.words),
};

/** The lines a kept act carries on the deal owner's Today: gates before a pursue, Final QA while its act shows. */
const keptFor = (acts: Act[], l: OpenLine) =>
  (l.check === "open_gates" && acts.some((a) => a.kind === "decide_gates")) || (l.check === "final_qa" && acts.some((a) => a.kind === "start_final_qa" || a.kind === "sign_off_final_qa"));

describe("D-481 step 3: open work on Today, one row per line per viewer", () => {
  it("every kind has its row, and every line reaches Today once, with the count it must hold", () => {
    const s = seed();
    expect(Object.keys(ROWS).sort()).toEqual([...OPEN_WORK_KINDS].sort());
    const { lines } = rfpOpenWork(s.db, s.rfp_id, { now: NOW });
    expect(new Set(lines.map((l) => l.kind)).size).toBeGreaterThanOrEqual(5);
    for (const l of lines) ROWS[l.kind](s, l);
  });

  it("never carries one line on two rows of one person's Today, and on the deal owner's every line is on a row or a kept act (Design MUST 2)", () => {
    const s = seed();
    const { lines } = rfpOpenWork(s.db, s.rfp_id, { now: NOW });
    for (const who of [NIKKI, s.neil, s.joana, s.lisa]) {
      const acts = today(s, who);
      const keys = acts.flatMap((a) => a.lines ?? []);
      expect(keys.length, who).toBe(new Set(keys).size);
      for (const k of keys) expect(lines.map((l) => l.key), who).toContain(k);
      // Only open_line rows carry lines, and the team row is one per RFP.
      expect(acts.filter((a) => a.lines).every((a) => a.kind === "open_line")).toBe(true);
      expect(acts.filter((a) => a.id.endsWith(":team"))).toHaveLength(who === NIKKI ? 1 : acts.some((a) => a.id.endsWith(":team")) ? 1 : 0);
    }
    const nikki = today(s, NIKKI);
    const onRows = new Set(nikki.flatMap((a) => a.lines ?? []));
    // The writers' lines are their own Today's; the deal owner sees a Waiting row only for what has no draft.
    for (const l of lines) {
      const writersOwn = l.kind === "questions_not_done" && typeof l.person === "string" && !questionStates(s.db, s.rfp_id).some((q) => q.owner === l.person && !q.drafted);
      expect(onRows.has(l.key) || keptFor(nikki, l) || writersOwn, l.key).toBe(true);
    }
  });

  it("the deal owner's Waiting row for a writer counts only their questions with no draft (Code, 18 Nov)", () => {
    const s = seed();
    // Neil drafts every one of his questions: review_answers carries them, so no Waiting row for Neil.
    const neils = s.db.select().from(S.requirements).all().filter((r) => r.kind === "question" && r.proposed_domain_owner_id === s.neil);
    for (const r of neils) s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id: r.requirement_id, response_text: "Drafted.", status: "drafted", version: 2 }).run();
    const nikki = today(s, NIKKI);
    expect(nikki.filter((a) => a.group === "waiting" && a.waitingOn?.name === "Neil")).toEqual([]);
    expect(nikki.some((a) => a.kind === "review_answers")).toBe(true);
    // Joana's five have no draft: her Waiting row counts five.
    expect(nikki.find((a) => a.waitingOn?.name === "Joana")!.title).toBe("Waiting on Joana: 5 questions with no draft.");
  });

  it("a recheck row carries the not-checked line for the answers it names (Code, 18 Nov)", () => {
    const s = seed();
    const q = s.db.select().from(S.requirements).all().find((r) => r.kind === "question" && r.proposed_domain_owner_id === s.joana)!;
    const item = s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id: q.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI, version: 2 }).returning().get();
    const line = () => rfpOpenWork(s.db, s.rfp_id, { now: NOW }).lines.find((l) => l.check === "answers_checked");
    expect(line()).toBeDefined();
    expect(team(s, today(s, NIKKI))!.lines).toContain("answers_checked");
    // Approved over a flag: the recheck row names the answer, so the team row no longer carries the line.
    s.db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: s.rfp_id, event_type: "response_item.approved", actor_type: "user", actor_id: NIKKI, event_at: NOW.toISOString(), related_object_type: "response_item", related_object_id: item.response_item_id, metadata: { overridden_flags: ["a flag"] } }).run();
    const acts = today(s, NIKKI);
    expect(acts.some((a) => a.kind === "recheck_override")).toBe(true);
    expect(line()).toBeDefined();
    expect(team(s, acts)?.lines ?? []).not.toContain("answers_checked");
  });

  it("reads facts, not the stored stage: every question approved gives the same acts whichever drafting state the record holds", () => {
    // Final QA's own state (ready, in QA, signed off) is final-qa.ts's rule; Today reads it from open work's facts.
    const s = seed();
    const ids = s.db.select().from(S.requirements).all().filter((r) => r.kind === "question").map((r) => r.requirement_id);
    s.db.update(S.requirements).set({ proposed_domain_owner_id: NIKKI }).run();
    for (const requirement_id of ids) s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI, version: 9 }).run();
    const acts = () => today(s, NIKKI).map((a) => a.id).sort();
    const drafting = acts();
    expect(drafting.some((id) => id.startsWith("draft_assigned:"))).toBe(false);
    for (const state of ["owner_review", "domain_review"] as const) {
      s.db.update(S.rfp_opportunities).set({ lifecycle_state: state }).run();
      expect(acts(), state).toEqual(drafting);
    }
  });
});
