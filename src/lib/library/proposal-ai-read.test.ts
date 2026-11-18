import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { ProposalBlockLabellerInput } from "@/lib/ai-gateway/tasks/proposal-block-labeller";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { aiReaderFor, aiReaderSwitch, setAiReader } from "./ai-reader-switch";
import { runProposalAiRead, type ProposalAiReadPayload } from "./proposal-ai-read";
import { addSubmittedProposal, PROPOSAL_AI_READ, QUEUED_LINE } from "./proposal-upload";

const store = fs.mkdtempSync(path.join(os.tmpdir(), "proposals-ai-"));
afterAll(() => fs.rmSync(store, { recursive: true, force: true }));

const LICENSES = "TSI holds collection agency licenses in every state that requires them, renewed by a dedicated licensing team.";
const QUALITY = "Every call is recorded, and a quality analyst scores a sample of each agent's calls every week against a written checklist.";
const PRICE = "Our contingency fee is 22% of amounts recovered.";
const HOURS = "Agents answer calls from eight in the morning to eight at night, six days a week, in English and Spanish.";
const TEAM = "A dedicated account manager leads a team of agents trained on the client's own policies and scripts.";

function seed(): Db {
  const db = openDb(":memory:");
  db.insert(S.people).values([
    { person_id: "p-nikki", name: "Nikki Parker" },
    { person_id: "p-joana", name: "Joana Neal" },
  ]).run();
  db.insert(S.accounts).values([
    { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin" },
    { person_id: "p-joana", actor_id: "joana.neal", role: "writer" },
  ]).run();
  return db;
}

async function workbook(): Promise<Buffer> {
  const b = new ExcelJS.Workbook();
  b.modified = new Date("2026-10-03T15:00:00Z");
  b.addWorksheet("Questionnaire").addRows([["ID", "Question", "Response"], ["1", "Describe your licensing.", LICENSES], ["2", "Describe your hours.", HOURS], ["3", "Describe your team.", TEAM]]);
  b.addWorksheet("Narrative").addRows([["Quality Control Plan"], [QUALITY], ["Pricing note"], [PRICE]]);
  return Buffer.from(await b.xlsx.writeBuffer());
}

/** A stand-in for the model: the first block of each part is a heading, the rest answer it. */
function gateway(fail = false, hold?: Promise<void>) {
  const sent: ProposalBlockLabellerInput[] = [];
  const g = {
    generate: async (_task: unknown, input: ProposalBlockLabellerInput) => {
      sent.push(input);
      if (hold) await hold;
      if (fail) throw new Error("boom");
      const runs = [{ from: input.first_id, to: input.first_id, label: "group_heading" }, ...(input.last_id > input.first_id + 1 ? [{ from: input.first_id + 1, to: input.first_id + 1, label: "heading" }, { from: input.first_id + 2, to: input.last_id, label: "answer" }] : [])];
      return { ai_run_id: `run-${sent.length}`, output: { status: "ok", result: { runs } } };
    },
  } as unknown as Pick<AiGateway, "generate">;
  return { g, sent };
}

const add = (db: Db, buffer: Buffer, actor_id: string, g?: Pick<AiGateway, "generate">) =>
  addSubmittedProposal(db, { file_name: "TSI Response.xlsx", buffer, buyer: "Denver Health", sent_on: "2026-10-01", actor_id, storeDir: store, gateway: g as AiGateway | undefined }, new Date("2026-10-19T17:00:00Z"));

/** A job's payload as the upload writes it, for a file kept by hand, so a test runs the read itself. */
async function payload(): Promise<ProposalAiReadPayload> {
  const file = path.join(store, `${Math.random().toString(36).slice(2)}.xlsx`);
  fs.writeFileSync(file, await workbook());
  return { file_name: "TSI Response.xlsx", file_path: path.relative(process.cwd(), file), checksum: "c".repeat(64), buyer: "Denver Health", sent_on: "2026-10-01", actor_id: "nikki.parker", spend_owner: "nikki.parker" } as ProposalAiReadPayload;
}

const imported = (db: Db) => db.select().from(S.workflow_events).all().filter((e) => e.event_type === "content.shipped_imported");

describe("the AI reader's switch (D-552)", () => {
  it("is off until a super admin turns it on, for super admins first, and each change is one event", () => {
    const db = seed();
    expect(aiReaderSwitch(db).mode).toBe("off");
    expect(aiReaderFor(db, "nikki.parker")).toBe(false);
    expect(setAiReader(db, { mode: "super_admins", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(aiReaderFor(db, "nikki.parker")).toBe(true);
    expect(aiReaderFor(db, "joana.neal")).toBe(false);
    setAiReader(db, { mode: "on", actor_id: "nikki.parker" });
    expect(aiReaderFor(db, "joana.neal")).toBe(true);
    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "library.ai_reader_switched")).all();
    expect(events.map((e) => [e.previous_state, e.new_state, e.actor_id])).toEqual([
      ["off", "super_admins", "nikki.parker"],
      ["super_admins", "on", "nikki.parker"],
    ]);
    expect(setAiReader(db, { mode: "maybe" as never, actor_id: "nikki.parker" }).ok).toBe(false);
  });
});

describe("adding a PDF or Excel proposal with the AI reader on (D-552)", () => {
  it("keeps the file and reads it in the background, refuses it again while it is read, and reads Word at once", async () => {
    const db = seed();
    setAiReader(db, { mode: "super_admins", actor_id: "nikki.parker" });
    const file = await workbook();
    let release!: () => void;
    const held = gateway(true, new Promise<void>((r) => (release = r)));
    expect(await add(db, file, "nikki.parker", held.g)).toEqual({ ok: true, queued: true, message: QUEUED_LINE });
    const [job] = db.select().from(S.jobs).where(eq(S.jobs.kind, PROPOSAL_AI_READ)).all();
    expect(["queued", "running"]).toContain(job.status);
    expect(job.payload).toMatchObject({ buyer: "Denver Health", sent_on: "2026-10-01", actor_id: "nikki.parker", spend_owner: "nikki.parker" });
    expect(db.select().from(S.shipped_answers).all()).toHaveLength(0);
    expect(await add(db, file, "joana.neal")).toMatchObject({ ok: false, message: expect.stringContaining("is being read") });
    // A writer's file, with the switch on for super admins only, is read at once by the rules reader.
    const other = await add(db, Buffer.concat([file, Buffer.from(" ")]), "joana.neal");
    expect(other.ok && !("queued" in other)).toBe(true);
    // The model fails: the background read falls back to the rules reader and the proposal is added.
    release();
    await expect.poll(() => db.select().from(S.jobs).where(eq(S.jobs.job_id, job.job_id)).get()?.status, { timeout: 5000 }).toBe("succeeded");
    expect(imported(db).map((e) => (e.metadata as { reader?: string }).reader)).toEqual([undefined, "rules"]);
  });

  it("reads the sheets the rules reader cannot with AI, keeps the rest, never keeps a price, and names the reader on the import", async () => {
    const db = seed();
    const { g, sent } = gateway();
    const message = await runProposalAiRead(db, await payload(), { gateway: g, correlation_id: "c" });
    expect(message).toMatch(/^Found 5 sections on 2 sheets\. Left out: 1 block with a price figure, never sent to the AI\./);
    // Only the sheet with no header layout went to the model, without the price.
    const text = sent.map((s) => s.blocks.text).join("\n");
    expect(text).not.toContain("Describe your licensing.");
    expect(text).not.toContain("22%");
    const answers = db.select().from(S.shipped_answers).all().map((a) => a.answer_text);
    expect(answers).toEqual(expect.arrayContaining([LICENSES, HOURS, TEAM, expect.stringContaining(QUALITY)]));
    expect(answers.some((a) => a.includes("22%"))).toBe(false);
    expect(imported(db)[0].metadata).toMatchObject({ reader: "ai", ai_run_ids: ["run-1"], format: "workbook" });
  });

  it("falls back to the rules reader when the AI read fails, and after a restart, so the proposal is always added", async () => {
    const db = seed();
    const read = await payload();
    const { g } = gateway(true);
    expect(await runProposalAiRead(db, read, { gateway: g, correlation_id: "c" })).toMatch(/^Found 3 questions with answers on 1 sheet\./);
    expect(imported(db)[0].metadata).toMatchObject({ reader: "rules", fallback: "the AI read did not finish" });

    const again = seed();
    const restarted = gateway();
    await runProposalAiRead(again, { ...read, rules_only: true }, { gateway: restarted.g, correlation_id: "c" });
    expect(restarted.sent).toHaveLength(0);
    expect(imported(again)[0].metadata).toMatchObject({ reader: "rules", fallback: "the site restarted while the AI read it" });
  });
});

async function pdfFile(): Promise<string> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  let y = 720;
  for (const l of [{ bold: true, text: "Licensing" }, { text: LICENSES.slice(0, 90) }, { bold: true, text: "Quality" }, { text: QUALITY.slice(0, 90) }]) {
    page.drawText(l.text, { x: 72, y, size: l.bold ? 13 : 11, font: l.bold ? bold : regular });
    y -= 30;
  }
  const file = path.join(store, `${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}

describe("a PDF read by the AI reader (D-552)", () => {
  const pdfPayload = (file: string) => ({ file_name: "TSI Response.pdf", file_path: path.relative(process.cwd(), file), checksum: "d".repeat(64), buyer: "Denver Health", sent_on: "2026-10-01", actor_id: "nikki.parker", spend_owner: "nikki.parker" }) as ProposalAiReadPayload;

  it("keeps only the AI's pieces, so no answer is added twice", async () => {
    const db = seed();
    const { g } = gateway();
    await runProposalAiRead(db, pdfPayload(await pdfFile()), { gateway: g, correlation_id: "c" });
    const answers = db.select().from(S.shipped_answers).all().map((a) => a.answer_text);
    expect(answers.filter((a) => a.includes(QUALITY.slice(0, 40)))).toHaveLength(1);
    expect(imported(db)[0].metadata).toMatchObject({ reader: "ai", format: "pdf" });
  });

  it("adds what the rules reader found when the AI labels nothing as an answer", async () => {
    const db = seed();
    const none = {
      generate: async (_t: unknown, i: ProposalBlockLabellerInput) => ({ ai_run_id: "r", output: { status: "ok", result: { runs: [{ from: i.first_id, to: i.last_id, label: "other_out" }] } } }),
    } as unknown as Pick<AiGateway, "generate">;
    expect(await runProposalAiRead(db, pdfPayload(await pdfFile()), { gateway: none, correlation_id: "c" })).toMatch(/^Found 2 sections/);
    expect(imported(db)[0].metadata).toMatchObject({ reader: "rules", fallback: "the AI found no answers" });
  });

  it("adds nothing when the same bytes were added meanwhile", async () => {
    const db = seed();
    const file = await pdfFile();
    const { g } = gateway();
    await runProposalAiRead(db, pdfPayload(file), { gateway: g, correlation_id: "c" });
    expect(await runProposalAiRead(db, pdfPayload(file), { gateway: g, correlation_id: "c" })).toMatch(/already added/);
    expect(imported(db)).toHaveLength(1);
  });
});
