import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_file_reads, people, rfp_opportunities, sme_questions, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions } from "@/lib/ai-gateway/contracts";
import { splitFileReply } from "./file-reply";
import { addExpertFile, EXPERT_FILE_DAILY, EXPERT_FILE_MAX_BYTES, fileProblem, filePassages, heldToFile, markFileSent, readExpertFile, refusalWords, replyFromFile, replyFromFiles } from "./expert-files";

const T0 = new Date("2026-10-29T16:00:00.000Z");
const POLICY = [
  "Call Recording Policy",
  "All calls are recorded. Recordings are kept for 36 months and then deleted.",
  "Only quality staff may listen to a recording. Each listen is logged.",
].join("\n\n");

let roots: string[] = [];
afterEach(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  roots = [];
});
const tmpRoot = () => {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "expert-files-"));
  roots.push(r);
  return r;
};

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "SGI", issuer_name: "SGI" }).returning().get();
  const jen = db.insert(people).values({ name: "Jen Ortiz", department: "Operations" }).returning().get();
  const ask = (subject: string, body: string, status: "awaiting_response" | "answered" = "awaiting_response", due_at = "2026-11-02T16:00:00.000Z") =>
    db.insert(sme_questions).values({ rfp_id: rfp.rfp_id, domain: "operations", sme_person_id: jen.person_id, subject, body, status, due_at }).returning().get();
  const keep = ask("How long we keep call recordings", "How many months do we keep call recordings?", "awaiting_response", "2026-11-01T16:00:00.000Z");
  const who = ask("Who may listen to recordings", "Who may listen to a call recording?");
  const pay = ask("Overtime pay rate", "What is the overtime pay rate for agents?");
  ask("Old question", "Already answered.", "answered");
  return { db, rfp, jen, keep, who, pay };
}

type Said = { sme_question_id: string; answered: boolean; answer: string | null; quotes: Array<{ passage_id: string; text: string }> };

/** A stand-in reader that says what the test tells it to, and keeps what it was handed. */
function reader(say: (ids: string[]) => Said[] | "fail" | "hang") {
  const seen: Array<{ question_ids: string[]; passages: Array<{ source_object_type: string; text: string }> }> = [];
  const gateway = {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, _opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id !== "AI-TASK-042") throw new Error("not in this test");
      const i = input as unknown as (typeof seen)[number];
      seen.push(i);
      const out = say(i.question_ids);
      if (out === "hang") await new Promise((r) => setTimeout(r, 200));
      const output = out === "fail" ? { status: "cannot_complete_safely", failure: { code: "P001", message: "no" }, result: null } : { status: "ok", failure: null, result: { questions: out === "hang" ? [] : out } };
      return {
        ai_run_id: `run-${seen.length}`,
        output: output as TOutput,
        provenance: { task_id: task.id, task_version: task.version, provider: "openai", model_id: "stub", prompt_hash: "stub", schema_version: "1.0.0", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: T0.toISOString(), human_confirmed: false },
        usage: { input_tokens: 10, output_tokens: 10, cost_usd: 0.01, latency_ms: 1 },
      };
    },
    async judge() {
      throw new Error("not in this test");
    },
  } as AiGateway;
  return { gateway, seen };
}

const eventsOf = (db: Db, type: string) => db.select().from(workflow_events).where(eq(workflow_events.event_type, type as never)).all();

describe("Expert file checks (D-337)", () => {
  it("takes PDF, Word, Excel and text files whose bytes match their names, and nothing else", () => {
    expect(fileProblem("policy.txt", Buffer.from(POLICY))).toBeNull();
    expect(fileProblem("policy.pdf", Buffer.from("%PDF-1.7 ..."))).toBeNull();
    expect(fileProblem("policy.pdf", Buffer.from("<html>not a pdf</html>"))).toBe("wrong_type");
    expect(fileProblem("policy.docx", Buffer.from("%PDF-1.7"))).toBe("wrong_type");
    expect(fileProblem("policy.html", Buffer.from("<script>"))).toBe("wrong_type");
    expect(fileProblem("policy.exe", Buffer.from("MZ"))).toBe("wrong_type");
    expect(fileProblem("policy.txt", Buffer.from([0x41, 0x00, 0x42]))).toBe("wrong_type");
    expect(fileProblem("policy.txt", Buffer.alloc(0))).toBe("empty");
    expect(fileProblem("policy.txt", Buffer.alloc(EXPERT_FILE_MAX_BYTES + 1, 0x41))).toBe("too_large");
    expect(fileProblem("policy.docx", Buffer.from("PK\u0003\u0004 broken zip", "latin1"))).toBe("bad_file");
  });

  it("says each refusal as a sentence with a next act", () => {
    expect(refusalWords("daily_limit", "Nikki Parker")).toBe("This link cannot read more files today. Write your reply, or send the file to Nikki Parker.");
    expect(refusalWords("wrong_type", "Nikki Parker")).toMatch(/PDF, Word, Excel and text/);
    for (const code of ["too_large", "wrong_type", "daily_limit", "bad_file", "empty", "no_text", "timed_out", "model_failed"] as const) {
      expect(refusalWords(code, "Nikki Parker")).toMatch(/write your reply\.$|Write your reply, or send the file to Nikki Parker\.$/);
      expect(refusalWords(code, "Nikki Parker")).not.toMatch(/n't|'s |'ll/);
    }
  });
});

describe("Adding an expert's file (D-337)", () => {
  it("keeps the file under a generated name, never the name or path it came with", () => {
    const { db, rfp, jen } = seed();
    const root = tmpRoot();
    const r = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: "../../etc/passwd.txt", buffer: Buffer.from(POLICY), via: "expert_link", uploaded_by: "review-1", now: T0, root });
    if (!r.ok) throw new Error(r.message);
    expect(r.row.file_name).toBe("passwd.txt");
    expect(r.row.file_path).toBe(path.join("data", "uploads", rfp.rfp_id, "expert-files", `${r.row.expert_file_read_id}.txt`));
    expect(fs.readFileSync(path.join(root, r.row.file_path), "utf8")).toBe(POLICY);
    expect(r.row).toMatchObject({ status: "reading", mime_type: "text/plain", uploaded_via: "expert_link", results: null, sent_at: null });
    expect(eventsOf(db, "sme_question.file_added")[0]).toMatchObject({ actor_id: "review-1", related_object_id: r.row.expert_file_read_id, new_state: "reading" });
  });

  it("refuses a link's file past the day's limit, and keeps no file it refuses", () => {
    const { db, rfp, jen } = seed();
    const root = tmpRoot();
    const add = (by: string, via: "expert_link" | "writer" = "expert_link") =>
      addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: "p.txt", buffer: Buffer.from(POLICY), via, uploaded_by: by, writer: "Nikki Parker", now: T0, root });
    for (let i = 0; i < EXPERT_FILE_DAILY; i++) expect(add("review-1").ok).toBe(true);
    expect(add("review-1")).toMatchObject({ ok: false, code: "daily_limit", message: expect.stringContaining("send the file to Nikki Parker") });
    expect(add("review-2").ok).toBe(true);
    expect(add("nikki.parker", "writer").ok).toBe(true);
    const bad = addExpertFile(db, { rfp_id: rfp.rfp_id, sme_person_id: jen.person_id, file_name: "p.pdf", buffer: Buffer.from("nope"), via: "expert_link", uploaded_by: "review-3", now: T0, root });
    expect(bad).toMatchObject({ ok: false, code: "wrong_type" });
    expect(db.select().from(expert_file_reads).all()).toHaveLength(EXPERT_FILE_DAILY + 2);
    expect(fs.readdirSync(path.join(root, "data", "uploads", rfp.rfp_id, "expert-files"))).toHaveLength(EXPERT_FILE_DAILY + 2);
  });
});

describe("Holding a reading to the file (D-337)", () => {
  const passages = [
    { id: "f1", text: "Recordings are kept for 36 months\nand then deleted.", page: 4 },
    { id: "f2", text: "Only quality staff may listen.", page: null },
  ];

  it("keeps a quote only when its words are in the passage it names", () => {
    const out = {
      questions: [
        { sme_question_id: "q1", answered: true, answer: "36 months.", quotes: [{ passage_id: "f1", text: "Recordings are kept for 36  months and then deleted." }] },
        { sme_question_id: "q2", answered: true, answer: "Anyone.", quotes: [{ passage_id: "f2", text: "Anyone may listen." }] },
        { sme_question_id: "q3", answered: true, answer: "Quality staff.", quotes: [{ passage_id: "f1", text: "Only quality staff may listen." }] },
      ],
    };
    expect(heldToFile(out, passages, ["q1", "q2", "q3", "q4"])).toEqual([
      { sme_question_id: "q1", answered: true, answer: "36 months.", quotes: [{ text: "Recordings are kept for 36  months and then deleted.", page: 4 }] },
      { sme_question_id: "q2", answered: false, answer: null, quotes: [] },
      { sme_question_id: "q3", answered: false, answer: null, quotes: [] },
      { sme_question_id: "q4", answered: false, answer: null, quotes: [] },
    ]);
  });

  it("drops a quote too short to show anything", () => {
    const out = { questions: [{ sme_question_id: "q1", answered: true, answer: "Yes.", quotes: [{ passage_id: "f2", text: "y" }] }] };
    expect(heldToFile(out, passages, ["q1"])[0].answered).toBe(false);
  });

  it("makes passages that carry their page", () => {
    const p = filePassages([
      { ordinal: 0, locator_type: "page", locator_value: "4", text: "Page four text.", char_count: 15 },
      { ordinal: 1, locator_type: "page", locator_value: "4", text: "More on four.", char_count: 13 },
      { ordinal: 2, locator_type: "page", locator_value: "5", text: "Page five.", char_count: 10 },
      { ordinal: 3, locator_type: "page", locator_value: "6", text: "   ", char_count: 3 },
    ]);
    expect(p).toEqual([
      { id: "f1", text: "Page four text.\nMore on four.", page: 4 },
      { id: "f2", text: "Page five.", page: 5 },
    ]);
  });
});

describe("Reading an expert's file (D-337)", () => {
  function added(db: Db, rfp_id: string, person: string, root: string, text = POLICY, name = "policy.txt") {
    const r = addExpertFile(db, { rfp_id, sme_person_id: person, file_name: name, buffer: Buffer.from(text), via: "expert_link", uploaded_by: "review-1", now: T0, root });
    if (!r.ok) throw new Error(r.message);
    return r.row;
  }

  it("reads the file against the expert's open questions, fenced as outside text, and records no answer", async () => {
    const { db, rfp, jen, keep, who, pay } = seed();
    const root = tmpRoot();
    const row = added(db, rfp.rfp_id, jen.person_id, root);
    const { gateway, seen } = reader(() => [
      { sme_question_id: keep.sme_question_id, answered: true, answer: "36 months, then deleted.", quotes: [{ passage_id: "f1", text: "Recordings are kept for 36 months and then deleted." }] },
      { sme_question_id: who.sme_question_id, answered: true, answer: "Only quality staff.", quotes: [{ passage_id: "f1", text: "Only quality staff may listen to a recording." }] },
      { sme_question_id: pay.sme_question_id, answered: true, answer: "Time and a half.", quotes: [{ passage_id: "f1", text: "Overtime is paid at time and a half." }] },
    ]);
    const done = await readExpertFile(db, gateway, { expert_file_read_id: row.expert_file_read_id, correlation_id: "c1", root });

    expect(seen[0].question_ids).toEqual([keep.sme_question_id, who.sme_question_id, pay.sme_question_id]);
    expect(seen[0].passages.map((p) => p.source_object_type)).toEqual(["expert_question", "expert_question", "expert_question", "expert_file"]);
    expect(done).toMatchObject({ status: "read", ai_run_id: "run-1" });
    expect(done.results!.map((r) => r.answered)).toEqual([true, true, false]);
    const [ev] = eventsOf(db, "sme_question.file_read");
    expect(ev).toMatchObject({ actor_type: "system", new_state: "read" });
    expect(ev.metadata).toMatchObject({ found: [keep.sme_question_id, who.sme_question_id], not_found: [pay.sme_question_id] });

    const statuses = db.select({ s: sme_questions.status }).from(sme_questions).all().map((q) => q.s);
    expect(statuses.filter((s) => s === "answered")).toHaveLength(1);
    expect(eventsOf(db, "sme_question.answered")).toHaveLength(0);

    expect(await readExpertFile(db, gateway, { expert_file_read_id: row.expert_file_read_id, correlation_id: "c2", root })).toMatchObject({ status: "read" });
    expect(seen).toHaveLength(1);
  });

  it("keeps what the expert typed when Signet finishes reading after the send (D-337b1)", async () => {
    const { db, rfp, jen, keep, who, pay } = seed();
    const root = tmpRoot();
    const row = added(db, rfp.rfp_id, jen.person_id, root);
    markFileSent(db, row.expert_file_read_id, [keep.sme_question_id], new Date(), { [keep.sme_question_id]: "  See page 4.  " });
    const { gateway } = reader(() => [
      { sme_question_id: keep.sme_question_id, answered: true, answer: "36 months.", quotes: [{ passage_id: "f1", text: "Recordings are kept for 36 months and then deleted." }] },
      { sme_question_id: who.sme_question_id, answered: false, answer: null, quotes: [] },
      { sme_question_id: pay.sme_question_id, answered: false, answer: null, quotes: [] },
    ]);
    const done = await readExpertFile(db, gateway, { expert_file_read_id: row.expert_file_read_id, sme_question_ids: [keep.sme_question_id, who.sme_question_id, pay.sme_question_id], correlation_id: "c1", root });
    expect(done.results!.find((r) => r.sme_question_id === keep.sme_question_id)).toMatchObject({ answered: true, typed: "See page 4." });
    expect(done.results!.find((r) => r.sme_question_id === who.sme_question_id)!.typed).toBeUndefined();
  });

  it("reads only the questions named, when some are", async () => {
    const { db, rfp, jen, who } = seed();
    const root = tmpRoot();
    const row = added(db, rfp.rfp_id, jen.person_id, root);
    const { gateway, seen } = reader(() => []);
    const done = await readExpertFile(db, gateway, { expert_file_read_id: row.expert_file_read_id, sme_question_ids: [who.sme_question_id, "not-hers"], correlation_id: "c1", root });
    expect(seen[0].question_ids).toEqual([who.sme_question_id]);
    expect(done.results).toEqual([{ sme_question_id: who.sme_question_id, answered: false, answer: null, quotes: [] }]);
  });

  it("fails with a reason when the file has no words, the model declines, or the reading runs long", async () => {
    const { db, rfp, jen } = seed();
    const root = tmpRoot();
    const blank = added(db, rfp.rfp_id, jen.person_id, root, "  \n\n  ");
    expect(await readExpertFile(db, reader(() => []).gateway, { expert_file_read_id: blank.expert_file_read_id, correlation_id: "c", root })).toMatchObject({ status: "failed", failure: "no_text" });

    const declined = added(db, rfp.rfp_id, jen.person_id, root);
    expect(await readExpertFile(db, reader(() => "fail").gateway, { expert_file_read_id: declined.expert_file_read_id, correlation_id: "c", root })).toMatchObject({ status: "failed", failure: "model_failed", ai_run_id: "run-1" });

    const slow = added(db, rfp.rfp_id, jen.person_id, root);
    expect(await readExpertFile(db, reader(() => "hang").gateway, { expert_file_read_id: slow.expert_file_read_id, correlation_id: "c", root, timeout_ms: 10 })).toMatchObject({ status: "failed", failure: "timed_out" });

    const failures = eventsOf(db, "sme_question.file_read").map((e) => (e.metadata as { failure: string }).failure);
    expect(failures.sort()).toEqual(["model_failed", "no_text", "timed_out"]);
  });
});

describe("What a send records (D-337)", () => {
  const read = {
    file_name: "Recording policy.pdf",
    status: "read" as const,
    results: [
      { sme_question_id: "q1", answered: true, answer: "Signet's words", quotes: [{ text: "Recordings are kept for 36 months.", page: 4 }, { text: "Then deleted.", page: null }] },
      { sme_question_id: "q2", answered: false, answer: null, quotes: [] },
    ],
  };

  it("records the person's line and the file's own lines, never Signet's answer", () => {
    const r = replyFromFile(read, "q1", "  Yes, see page 4. ")!;
    expect(r).toBe('Yes, see page 4.\n\nFrom page 4: "Recordings are kept for 36 months."\n\nFrom the file: "Then deleted."\n\nSent the file Recording policy.pdf.');
    expect(r).not.toContain("Signet's words");
  });

  it("splits a sent reply back into the person's words and the file's lines, for the writer's page", () => {
    expect(splitFileReply(replyFromFile(read, "q1", "Yes.\n\nSee page 4.")!)).toEqual({
      typed: "Yes.\n\nSee page 4.",
      lines: [
        { where: "From page 4", text: "Recordings are kept for 36 months." },
        { where: "From the file", text: "Then deleted." },
      ],
      file_name: "Recording policy.pdf",
    });
    expect(splitFileReply(replyFromFile(read, "q1", "")!)?.typed).toBe("");
    expect(splitFileReply("A typed answer.")).toBeNull();
  });

  it("records nothing for a question the file does not answer and the person left blank", () => {
    expect(replyFromFile(read, "q2", " ")).toBeNull();
    expect(replyFromFile(read, "q2", "We do not do this.")).toBe("We do not do this.\n\nSent the file Recording policy.pdf.");
  });

  it("sends the file without a reading while Signet is still reading, or could not read it", () => {
    expect(replyFromFile({ ...read, status: "reading", results: null }, "q1", "")).toBe("Sent the file Recording policy.pdf.");
    expect(replyFromFile({ ...read, status: "failed", results: null }, "q1", "")).toBe("Sent the file Recording policy.pdf.");
  });
});

describe("A reply with several files (D-337b1)", () => {
  it("names each file on its lines, and every file at the end", () => {
    const a = { file_name: "A.pdf", status: "read" as const, results: [{ sme_question_id: "q", answered: true, answer: "x", quotes: [{ text: "Kept 36 months.", page: 2 }] }] };
    const b = { file_name: "B.xlsx", status: "failed" as const, results: null };
    const c = { file_name: "C.txt", status: "reading" as const, results: null };
    expect(replyFromFiles([a, b, c], "q", "")).toBe('From page 2 of A.pdf: "Kept 36 months."\n\nSent the files A.pdf, B.xlsx and C.txt.');
    expect(replyFromFiles([a], "q", "")).toBe('From page 2: "Kept 36 months."\n\nSent the file A.pdf.');
    expect(replyFromFiles([{ ...a, results: [] }], "q", "")).toBeNull();
    expect(replyFromFiles([], "q", "Yes")).toBeNull();
  });
});
