import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions } from "@/lib/ai-gateway/contracts";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_file_reads, jobs, people, requirement_gates, requirements, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import { addExpertFile, readExpertFile } from "./expert-files";
import { smeView } from "./sme-view";
import { addWriterFile, filesForRecord, writerFailure, linesForBox, markRecorded, removeWriterFile, WRITER_LIMIT_WORDS, writerFiles } from "./writer-files";

const T0 = new Date("2026-10-30T16:00:00.000Z");
const days = (n: number) => new Date(T0.getTime() + n * 24 * 60 * 60 * 1000);
const POLICY = Buffer.from("Recordings are kept for 36 months and then deleted.\n\nOnly quality staff may listen to a recording.");
const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };
const RECORD = REGISTRY.sme_answer_record as unknown as ActionDef;

let roots: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  roots = [];
});
/** Files land under the working folder, as on the server: a test keeps them in its own. */
const inTmp = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "writer-files-"));
  roots.push(r);
  process.chdir(r);
  return r;
};

/** A stand-in reader: Signet finds the keep question's line in the file, and nothing for the others. */
function reader(keepId: string) {
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, _opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id !== "AI-TASK-042") throw new Error("not in this test");
      const ids = (input as unknown as { question_ids: string[] }).question_ids;
      const questions = ids.map((id) => (id === keepId ? { sme_question_id: id, answered: true, answer: "36 months.", quotes: [{ passage_id: "f1", text: "Recordings are kept for 36 months and then deleted." }] } : { sme_question_id: id, answered: false, answer: null, quotes: [] }));
      return {
        ai_run_id: "run-1",
        output: { status: "ok", failure: null, result: { questions } } as TOutput,
        provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: T0.toISOString(), human_confirmed: false },
        usage: { input_tokens: 10, output_tokens: 10, cost_usd: 0.01, latency_ms: 1 },
      };
    },
    async judge() {
      throw new Error("not in this test");
    },
  } as AiGateway;
}

/** Never called: the reading is queued, not run. */
const queued = {
  async generate() {
    throw new Error("not in this test");
  },
  async judge() {
    throw new Error("not in this test");
  },
} as unknown as AiGateway;

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI", submission_deadline: days(10).toISOString() }).returning().get();
  const other = db.insert(rfp_opportunities).values({ rfp_name: "Other", issuer_name: "Other", submission_deadline: days(10).toISOString() }).returning().get();
  const jen = db.insert(people).values({ name: "Jen Ortiz", department: "Operations" }).returning().get();
  const sam = db.insert(people).values({ name: "Sam Lee", department: "Finance" }).returning().get();
  const ask = (subject: string, label: string, person = jen.person_id, rfp_id = rfp.rfp_id) => {
    const req = db.insert(requirements).values({ rfp_id, requirement_text: "Text", normalized_requirement: "text", category: "operations", source_label: label }).returning().get();
    return db
      .insert(sme_questions)
      .values({ rfp_id, requirement_id: req.requirement_id, domain: "operations", sme_person_id: person, subject, body: subject, status: "awaiting_response", dispatch_approved_by: "nikki.parker", dispatch_approved_at: T0.toISOString(), due_at: days(3).toISOString() })
      .returning()
      .get();
  };
  const keep = ask("How long we keep recordings", "#40");
  const who = ask("Who may listen", "#41");
  const pay = ask("Overtime pay rate", "#42", sam.person_id);
  const elsewhere = ask("Recording rule", "#9", jen.person_id, other.rfp_id);
  return { db, rfp, other, jen, sam, keep, who, pay, elsewhere, ask };
}

const add = (db: Db, rfp_id: string, sme_question_id: string, gateway: AiGateway = queued, name = "policy.txt") =>
  addWriterFile(db, gateway, { rfp_id, sme_question_id, file_name: name, buffer: POLICY, actor_id: "nikki.parker", now: T0 });
const eventsOf = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all();

describe("A writer adds a file the expert sent (D-337b2)", () => {
  it("keeps it as the writer's, queues the reading of the expert's open questions charged to the writer, and records nothing", () => {
    const { db, rfp, keep, who } = seed();
    inTmp();
    const r = add(db, rfp.rfp_id, keep.sme_question_id);
    if (!r.ok) throw new Error(r.message);
    expect(r.row).toMatchObject({ uploaded_via: "writer", uploaded_by: "nikki.parker", status: "reading", sent_at: null });
    const job = db.select().from(jobs).get()!;
    expect(job.payload).toMatchObject({ expert_file_read_id: r.row.expert_file_read_id, spend_owner: "nikki.parker", via: "button" });
    expect((job.payload as { sme_question_ids: string[] }).sme_question_ids.sort()).toEqual([keep.sme_question_id, who.sme_question_id].sort());
    expect(eventsOf(db, "sme_question.answered")).toHaveLength(0);
  });

  it("on a gate question keeps the file for that question and never reads it", () => {
    const { db, rfp, keep, who } = seed();
    inTmp();
    db.insert(requirement_gates).values({ requirement_id: who.requirement_id!, rfp_id: rfp.rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "r", confidence: 0.9 }).run();
    const r = add(db, rfp.rfp_id, who.sme_question_id);
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({ gate: true, row: { status: "kept", results: [{ sme_question_id: who.sme_question_id }] } });
    expect(db.select().from(jobs).all()).toHaveLength(0);
    expect(writerFiles(db, rfp.rfp_id, who.sme_question_id)).toMatchObject({ gate: true, status: "kept", files: [{ name: "policy.txt" }] });
    // The gate's file is not offered on the expert's other questions, and theirs not on the gate.
    expect(writerFiles(db, rfp.rfp_id, keep.sme_question_id)!.files).toHaveLength(0);
  });

  it("holds five files per expert on an RFP, and Remove makes room", () => {
    const { db, rfp, keep, who } = seed();
    inTmp();
    const ids = [1, 2, 3, 4, 5].map((n) => {
      const r = add(db, rfp.rfp_id, n % 2 ? keep.sme_question_id : who.sme_question_id, queued, `p${n}.txt`);
      if (!r.ok) throw new Error(r.message);
      return r.row.expert_file_read_id;
    });
    expect(add(db, rfp.rfp_id, keep.sme_question_id)).toEqual({ ok: false, message: WRITER_LIMIT_WORDS });
    expect(writerFiles(db, rfp.rfp_id, keep.sme_question_id)).toMatchObject({ full: true });
    expect(removeWriterFile(db, { rfp_id: rfp.rfp_id, expert_file_read_id: ids[0], actor_id: "nikki.parker" })).toEqual({ ok: true, message: "Removed p1.txt." });
    expect(add(db, rfp.rfp_id, keep.sme_question_id)).toMatchObject({ ok: true });
  });

  it("refuses a question with no expert, one not open, and one on another RFP", () => {
    const { db, rfp, keep, elsewhere } = seed();
    inTmp();
    db.update(sme_questions).set({ status: "answered" }).where(eq(sme_questions.sme_question_id, keep.sme_question_id)).run();
    expect(add(db, rfp.rfp_id, keep.sme_question_id)).toMatchObject({ ok: false, message: expect.stringMatching(/not waiting for an answer/) });
    expect(add(db, rfp.rfp_id, elsewhere.sme_question_id)).toMatchObject({ ok: false, message: expect.stringMatching(/not on this RFP/) });
  });
});

describe("A file Signet could not read (D-337b2)", () => {
  it("says why to the writer, with Download or paste as the next act", () => {
    expect(writerFailure("no_text", "Max")).toBe("Signet cannot read the words in this file. It may be a scanned picture. Download it to read it yourself, or paste what Max said.");
    for (const code of ["no_text", "timed_out", "model_failed"] as const) expect(writerFailure(code, "Max")).toMatch(/Download it to read it yourself, or paste what Max said\.$/);
  });
});

describe("Remove (D-337b2)", () => {
  it("a reading that lands after Remove leaves the file removed, and the event names the file", async () => {
    const { db, rfp, jen, keep } = seed();
    inTmp();
    // Kept with no job, so this test runs the reading itself, with Remove pressed while Signet reads.
    const added = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: "policy.txt", buffer: POLICY, via: "writer", uploaded_by: "nikki.parker", now: T0 });
    if (!added.ok) throw new Error(added.message);
    const id = added.row.expert_file_read_id;
    const read = reader(keep.sme_question_id);
    const removing = {
      ...read,
      async generate(...args: Parameters<AiGateway["generate"]>) {
        removeWriterFile(db, { rfp_id: rfp.rfp_id, expert_file_read_id: id, actor_id: "nikki.parker" });
        return read.generate(...args);
      },
    } as AiGateway;
    const row = await readExpertFile(db, removing, { expert_file_read_id: id, correlation_id: "c" });
    expect(row.status).toBe("removed");
    expect(db.select().from(expert_file_reads).get()).toMatchObject({ status: "removed", results: null });
    expect(eventsOf(db, "sme_question.file_read")).toHaveLength(0);
    expect(eventsOf(db, "sme_question.file_removed")[0]).toMatchObject({ actor_id: "nikki.parker", previous_state: "reading", new_state: "removed", metadata: { file_name: "policy.txt" } });
    expect(writerFiles(db, rfp.rfp_id, keep.sme_question_id)!.files).toHaveLength(0);
  });

  it("does not touch an answer already recorded with the file, which keeps it", async () => {
    const { db, rfp, keep, who } = seed();
    inTmp();
    const r = add(db, rfp.rfp_id, keep.sme_question_id, reader(keep.sme_question_id));
    if (!r.ok) throw new Error(r.message);
    await readExpertFile(db, reader(keep.sme_question_id), { expert_file_read_id: r.row.expert_file_read_id, correlation_id: "c" });
    const ran = await runAction(RECORD, NIKKI, { rfp_id: rfp.rfp_id, sme_question_id: keep.sme_question_id, answer_text: "36 months.", expert_file_read_ids: [r.row.expert_file_read_id] }, { db, gateway: queued });
    expect(ran).toMatchObject({ ok: true });
    removeWriterFile(db, { rfp_id: rfp.rfp_id, expert_file_read_id: r.row.expert_file_read_id, actor_id: "nikki.parker" });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, keep.sme_question_id)).get()).toMatchObject({ status: "answered", answer_text: "36 months." });
    const row = smeView(db, rfp.rfp_id).find((q) => q.id === keep.sme_question_id)!;
    expect(row.fromFile).toMatchObject({ by: "writer", files: [{ name: "policy.txt", added_by: "nikki.parker", lines: [{ text: "Recordings are kept for 36 months and then deleted." }] }] });
    expect(writerFiles(db, rfp.rfp_id, who.sme_question_id)!.files).toHaveLength(0);
  });
});

describe("Recording an answer with the files (D-337b2)", () => {
  it("checks every file: same RFP, same expert, added by a writer, not removed, not yet sent with this question", async () => {
    const { db, rfp, keep, who, pay } = seed();
    inTmp();
    const mine = add(db, rfp.rfp_id, keep.sme_question_id);
    const sams = add(db, rfp.rfp_id, pay.sme_question_id, queued, "rates.txt");
    if (!mine.ok || !sams.ok) throw new Error("add");
    const ids = (x: string[]) => filesForRecord(db, { rfp_id: rfp.rfp_id, sme_question_id: keep.sme_question_id, expert_file_read_ids: x });
    expect(ids([mine.row.expert_file_read_id])).toHaveLength(1);
    expect(ids([mine.row.expert_file_read_id, sams.row.expert_file_read_id])).toMatchObject({ ok: false });
    expect(ids(["not-a-file"])).toMatchObject({ ok: false });
    expect(ids(["a", "b", "c", "d", "e", "f"])).toMatchObject({ ok: false });
    // A file the expert sent on their own link is theirs to send, not a writer's to record.
    db.update(expert_file_reads).set({ uploaded_via: "expert_link" }).where(eq(expert_file_reads.expert_file_read_id, sams.row.expert_file_read_id)).run();

    markRecorded(db, [db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, mine.row.expert_file_read_id)).get()!], keep.sme_question_id, T0);
    expect(ids([mine.row.expert_file_read_id])).toMatchObject({ ok: false });
    // Sent with one question, it may still go with Jen's other open question.
    expect(filesForRecord(db, { rfp_id: rfp.rfp_id, sme_question_id: who.sme_question_id, expert_file_read_ids: [mine.row.expert_file_read_id] })).toHaveLength(1);
  });

  it("refuses the whole act when any file fails, and records nothing", async () => {
    const { db, rfp, keep } = seed();
    inTmp();
    const mine = add(db, rfp.rfp_id, keep.sme_question_id);
    if (!mine.ok) throw new Error(mine.message);
    const ran = await runAction(RECORD, NIKKI, { rfp_id: rfp.rfp_id, sme_question_id: keep.sme_question_id, answer_text: "36 months.", expert_file_read_ids: [mine.row.expert_file_read_id, "not-a-file"] }, { db, gateway: queued });
    expect(ran).toMatchObject({ ok: false });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, keep.sme_question_id)).get()!.status).toBe("awaiting_response");
    expect(db.select().from(expert_file_reads).get()!.sent_at).toBeNull();
  });

  it("refuses when a writer removes the file while the answer is being read, and records nothing", async () => {
    const { db, rfp, keep } = seed();
    inTmp();
    const mine = add(db, rfp.rfp_id, keep.sme_question_id);
    if (!mine.ok) throw new Error(mine.message);
    const id = mine.row.expert_file_read_id;
    // The model call is where the time goes: Remove lands during it.
    const removing = {
      async generate() {
        throw new Error("not in this test");
      },
      async judge() {
        removeWriterFile(db, { rfp_id: rfp.rfp_id, expert_file_read_id: id, actor_id: "joanna.cruz" });
        throw new Error("not in this test");
      },
    } as unknown as AiGateway;
    const ran = await runAction(RECORD, NIKKI, { rfp_id: rfp.rfp_id, sme_question_id: keep.sme_question_id, answer_text: "36 months.", expert_file_read_ids: [id] }, { db, gateway: removing });
    expect(ran).toMatchObject({ ok: false });
    expect(db.select().from(sme_questions).where(eq(sme_questions.sme_question_id, keep.sme_question_id)).get()!.status).toBe("awaiting_response");
    expect(db.select().from(expert_file_reads).get()!).toMatchObject({ status: "removed", sent_at: null });
  });

  it("records under the writer's name, names the files on the event, and sends them with this one question", async () => {
    const { db, rfp, keep, who } = seed();
    inTmp();
    const r = add(db, rfp.rfp_id, keep.sme_question_id, reader(keep.sme_question_id));
    if (!r.ok) throw new Error(r.message);
    await readExpertFile(db, reader(keep.sme_question_id), { expert_file_read_id: r.row.expert_file_read_id, correlation_id: "c" });
    const view = writerFiles(db, rfp.rfp_id, keep.sme_question_id)!;
    expect(view).toMatchObject({ status: "read", expert: { name: "Jen Ortiz" }, lines: [{ text: "Recordings are kept for 36 months and then deleted.", file_name: "policy.txt" }] });
    expect(linesForBox(view)).toBe("“Recordings are kept for 36 months and then deleted.” (policy.txt)\n\nFrom the file policy.txt that Jen Ortiz sent by email.");
    expect(writerFiles(db, rfp.rfp_id, who.sme_question_id)).toMatchObject({ status: "read", lines: [], files: [{ name: "policy.txt" }] });

    await runAction(RECORD, NIKKI, { rfp_id: rfp.rfp_id, sme_question_id: keep.sme_question_id, answer_text: linesForBox(view), expert_file_read_ids: [r.row.expert_file_read_id] }, { db, gateway: queued });
    const [ev] = eventsOf(db, "sme_question.answered");
    expect(ev).toMatchObject({ actor_id: "nikki.parker", metadata: { expert_file_read_ids: [r.row.expert_file_read_id], file_names: ["policy.txt"] } });
    const row = db.select().from(expert_file_reads).get()!;
    expect(row.results!.find((x) => x.sme_question_id === keep.sme_question_id)!.typed).toBe("");
    expect(row.results!.find((x) => x.sme_question_id === who.sme_question_id)!.typed).toBeUndefined();
    // Opened on Jen's other question, the file is still there for it.
    expect(writerFiles(db, rfp.rfp_id, who.sme_question_id)!.files).toHaveLength(1);
    expect(smeView(db, rfp.rfp_id).find((q) => q.id === who.sme_question_id)!.fromFile).toBeUndefined();
  });
});
