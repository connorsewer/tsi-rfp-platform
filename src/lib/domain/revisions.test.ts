import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ASK_FIXTURE_NOW, seedAskFixture } from "@/lib/ask/eval/fixture";
import { entryRows } from "@/lib/library/load";
import { questionStates } from "@/lib/review/question-done";
import { openWork } from "@/lib/rfp/open-work";
import { answerRecord } from "@/lib/today/acts";
import { sourceChanges } from "@/lib/library/source-changes";
import { addedWordsByQuestion } from "@/lib/write/added-words";
import { answerRows } from "@/lib/write/answers";
import { changedQuestionAnswers } from "@/lib/write/question-changed";
import { destinations } from "@/lib/extract/destinations";
import { factUsage } from "@/lib/governance/registry";
import { reviewRanks } from "@/lib/review/triage";
import { cleanAnswerIds } from "@/lib/write/clean-approve";
import { leadInOf } from "@/lib/write/lead-in";
import { openDb, type Db } from "./db";
import { latestResponses } from "./latest-version";
import { keptAtRevision, REVISED_BY_RFP, REVISED_BY_TEAM, revisionOf } from "./revisions";
import * as E from "./enums";
import * as S from "./schema";

const NOW = ASK_FIXTURE_NOW;
let seeded: Buffer;
let rfps: string[];

beforeAll(() => {
  const db = openDb(":memory:");
  seedAskFixture(db, NOW);
  everyBranch(db);
  rfps = (db.$client.prepare("SELECT rfp_id FROM rfp_opportunities").all() as { rfp_id: string }[]).map((r) => r.rfp_id);
  seeded = db.$client.serialize();
});
afterEach(() => vi.unstubAllEnvs());

/** What the fixture's drafting bid lacks for open work to take each of its branches: the matrix, its notes and links, a department's gate, a resume form. */
function everyBranch(db: Db) {
  const rfp_id = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.lifecycle_state, "drafting")).all()[0].rfp_id;
  db.update(S.rfp_opportunities).set({ matrix_on: true }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
  const person = db.select().from(S.domain_owners).all()[0].person_id;
  const department_id = db.insert(S.departments).values({ name: "Legal" }).returning().get().department_id;
  const row = (n: number, expert: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db.insert(S.requirements).values({ rfp_id, ordinal: 900 + n, kind: "instruction", mandatory_level: "mandatory", category: "information_security", requirement_text: `The bidder must meet term ${n}.`, normalized_requirement: `term ${n}`, matrix_print: true, ...expert }).returning().get().requirement_id;
  const chosen = { expert_set_by: "a.person", expert_set_at: NOW.toISOString() };
  const [suggested, theirs, legal] = [row(1), row(2, { ...chosen, expert_person_id: person }), row(3, { ...chosen, expert_department_id: department_id })];
  for (const requirement_id of [suggested, theirs, legal])
    db.insert(S.requirement_gates).values({ requirement_id, rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "A term.", confidence: 0.9 }).run();
  db.insert(S.matrix_notes).values({ rfp_id, requirement_id: suggested, note_text: "TSI meets it." }).run();
  db.insert(S.requirement_links).values({ rfp_id, requirement_id: theirs, answered_by_requirement_id: suggested, confirmed_by: "a.person" }).run();
  db.insert(S.required_artifacts).values({ rfp_id, name: "Resumes of key personnel" }).run();
  const { content_item_id } = db.select().from(S.content_items).all()[0];
  db.insert(S.content_item_versions).values({ content_item_id, version: 1, title: "An entry", body: "Words.", content_hash: "h", actor_id: "a.person", via: E.CONTENT_VERSION_VIA[0] }).run();
  const { exhibit_id } = db.insert(S.rfp_exhibits).values({ rfp_id, version_id: "v1", added_by: "a.person" }).returning().get();
  db.insert(S.exhibit_ties).values({ rfp_id, exhibit_id, requirement_id: legal, tied_by: "a.person" }).run();
}

/** Every table the statements `run` sends read, from the pages SQLite opens for them. */
function tablesRead(db: Db, run: () => unknown): Set<string> {
  const client = db.$client;
  const at = new Map((client.prepare("SELECT rootpage, tbl_name FROM sqlite_master WHERE rootpage > 0").all() as { rootpage: number; tbl_name: string }[]).map((r) => [r.rootpage, r.tbl_name]));
  const sent = vi.spyOn(client, "prepare");
  run();
  const statements = [...new Set(sent.mock.calls.map(([s]) => s))].filter((s) => /^\s*(select|with)/i.test(s));
  sent.mockRestore();
  const read = new Set<string>();
  for (const s of statements)
    for (const op of client.prepare(`EXPLAIN ${s}`).all(...Array(s.split("?").length - 1).fill("x")) as { opcode: string; p2: number }[])
      if (op.opcode === "OpenRead" && at.has(op.p2)) read.add(at.get(op.p2)!);
  return read;
}

describe("the record's revisions (D-655)", () => {
  it("covers every table open work reads", () => {
    const read = new Set<string>();
    for (const start of ["itself", "press"])
      for (const checks of ["at_approval", "all"]) {
        vi.stubEnv("FINAL_QA_START", start);
        vi.stubEnv("SEND_CHECKS", checks);
        const db = openDb(":memory:", seeded);
        for (const id of rfps) for (const t of tablesRead(db, () => openWork(db, id, NOW))) read.add(t);
      }
    read.delete("record_revisions");
    expect([...read].sort()).toEqual([...REVISED_BY_RFP, ...REVISED_BY_TEAM].sort());
  });

  it("covers every table an RFP's kept answers and questions read", () => {
    const db = openDb(":memory:", seeded);
    const covered: readonly string[] = [...REVISED_BY_RFP, ...REVISED_BY_TEAM, "record_revisions"];
    for (const id of rfps) {
      expect([...tablesRead(db, () => answerRecord(db, id))].filter((t) => !covered.includes(t))).toEqual([]);
      expect([...tablesRead(db, () => questionStates(db, id))].filter((t) => !covered.includes(t))).toEqual([]);
    }
  });

  it("covers every table the Draft page's kept reads read", () => {
    const db = openDb(":memory:", seeded);
    const covered: readonly string[] = [...REVISED_BY_RFP, ...REVISED_BY_TEAM, "record_revisions"];
    const reads: Array<(id: string) => unknown> = [(id) => answerRows(db, id, []), (id) => sourceChanges(db, { rfp_id: id }), (id) => addedWordsByQuestion(db, id), (id) => changedQuestionAnswers(db, id), (id) => latestResponses(db, id), (id) => destinations(db, id), (id) => leadInOf(db, id, "")];
    for (const id of rfps) for (const read of reads) expect([...tablesRead(db, () => read(id))].filter((t) => !covered.includes(t))).toEqual([]);
  });

  it("reads the words of a bid's answers once for every reader of the Draft page, and again after a save", () => {
    const db = openDb(":memory:", seeded);
    const { rfp_id, response_item_id } = db.select().from(S.response_items).all()[0];
    const page = () => {
      const sent = vi.spyOn(db.$client, "prepare");
      for (const read of [reviewRanks, cleanAnswerIds, factUsage, latestResponses]) read(db, rfp_id);
      const whole = sent.mock.calls.filter(([s]) => /select[^]*"response_text"[^]*from "response_items"/i.test(s)).length;
      sent.mockRestore();
      return whole;
    };
    expect(page()).toBe(1);
    expect(page()).toBe(0);
    db.update(S.response_items).set({ response_text: "Saved words." }).where(eq(S.response_items.response_item_id, response_item_id)).run();
    expect(page()).toBe(1);
    const newest = db.select().from(S.response_items).where(eq(S.response_items.rfp_id, rfp_id)).all();
    for (const r of latestResponses(db, rfp_id).values()) expect(r).toEqual(newest.filter((n) => n.requirement_id === r.requirement_id).sort((a, b) => b.version - a.version)[0]);
  });

  it("covers every table the Library list's kept entries read", () => {
    const db = openDb(":memory:", seeded);
    const read = tablesRead(db, () => entryRows(db));
    read.delete("record_revisions");
    expect([...read]).toEqual(["content_items"]);
  });

  it("moves the right revision for every row added, changed, deleted or moved, with no event", () => {
    const db = openDb(":memory:", seeded);
    const client = db.$client;
    client.pragma("foreign_keys = OFF");
    // Events refuse a change or a delete outside a declared change (drizzle/0040).
    db.insert(S.declared_change).values({ reason: "revision_test" }).run();
    const elsewhere = "another-rfp";
    for (const table of [...REVISED_BY_RFP, ...REVISED_BY_TEAM]) {
      const byRfp = (REVISED_BY_RFP as readonly string[]).includes(table);
      const row = client.prepare(`SELECT rowid AS _at, * FROM "${table}"${byRfp ? " WHERE rfp_id IS NOT NULL" : ""} LIMIT 1`).get() as Record<string, unknown>;
      expect(row, `the fixture has no row in ${table}`).toBeDefined();
      const { _at, ...values } = row;
      const cols = Object.keys(values);
      const mine = byRfp ? String(values.rfp_id) : "a-third-rfp";
      const moved = (act: () => unknown) => {
        const [a, b] = [revisionOf(db, mine), revisionOf(db, elsewhere)];
        act();
        return [revisionOf(db, mine) !== a, revisionOf(db, elsewhere) !== b];
      };
      const others = !byRfp;
      expect(moved(() => client.prepare(`DELETE FROM "${table}" WHERE rowid = ?`).run(_at)), `${table} delete`).toEqual([true, others]);
      expect(moved(() => client.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`)}) VALUES (${cols.map(() => "?")})`).run(...cols.map((c) => values[c]))), `${table} insert`).toEqual([true, others]);
      const at = (client.prepare("SELECT last_insert_rowid() AS r").get() as { r: number }).r;
      expect(moved(() => client.prepare(`UPDATE "${table}" SET "${cols[1]}" = "${cols[1]}" WHERE rowid = ?`).run(at)), `${table} change`).toEqual([true, others]);
      if (byRfp) expect(moved(() => client.prepare(`UPDATE "${table}" SET rfp_id = ? WHERE rowid = ?`).run(elsewhere, at)), `${table} move`).toEqual([true, true]);
    }
  });

  it("counts an event that names no RFP as the team's", () => {
    const db = openDb(":memory:", seeded);
    const before = revisionOf(db, rfps[0]);
    db.insert(S.workflow_events).values({ sequence: 1_000_000, event_type: "rfp.deleted", actor_type: "user", actor_id: "a.person", correlation_id: "c" }).run();
    expect(revisionOf(db, rfps[0])).not.toBe(before);
    expect((db.$client.prepare("SELECT count(*) AS n FROM record_revisions WHERE scope IS NULL").get() as { n: number }).n).toBe(0);
  });

  it("keeps nothing a rolled-back change was read with, even when a later change reaches the same number", () => {
    const db = openDb(":memory:", seeded);
    const id = rfps[0];
    const name = () => keptAtRevision(db, "name", id, "", () => db.select({ n: S.rfp_opportunities.rfp_name }).from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, id)).get()!.n);
    const rename = (to: string) => db.update(S.rfp_opportunities).set({ rfp_name: to }).where(eq(S.rfp_opportunities.rfp_id, id)).run();
    const first = name();
    expect(() =>
      db.transaction(() => {
        rename("Never saved");
        expect(name()).toBe("Never saved");
        throw new Error("roll back");
      }),
    ).toThrow("roll back");
    expect(name()).toBe(first);
    rename("Saved");
    expect(name()).toBe("Saved");
  });
});
