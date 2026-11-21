import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { afterAll, describe, expect, it } from "vitest";
import { SpendCeilingError, type AiGateway } from "@/lib/ai-gateway/contracts";
import type { ProposalBlockLabellerInput } from "@/lib/ai-gateway/tasks/proposal-block-labeller";
import { readProposalWithAi } from "./read";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-read-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const LICENSES = "TSI holds collection agency licenses in every state that requires them, renewed by a dedicated licensing team.";
const SCALE = "TSI manages more than $44 billion in receivables for its clients across the country.";
const FEE = "Our contingency fee is 22% of amounts recovered.";

async function book(sheets: Record<string, string[][]>): Promise<string> {
  const b = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) b.addWorksheet(name).addRows(rows);
  const file = path.join(dir, `${Object.keys(sheets).join("-")}-${Math.random().toString(36).slice(2)}.xlsx`);
  fs.writeFileSync(file, Buffer.from(await b.xlsx.writeBuffer()));
  return file;
}

type Run = { from: number; to: number; label: string };

/** A stand-in for the model: it records what it was sent and labels each part as `label` says. */
function gateway(label: (input: ProposalBlockLabellerInput, call: number) => Run[] | Error) {
  const sent: ProposalBlockLabellerInput[] = [];
  const g = {
    generate: async (_task: unknown, input: ProposalBlockLabellerInput) => {
      sent.push(input);
      const runs = label(input, sent.length);
      if (runs instanceof Error) throw runs;
      return { ai_run_id: `run-${sent.length}`, output: { status: "ok", result: { runs } } };
    },
  } as unknown as Pick<AiGateway, "generate">;
  return { g, sent };
}

const ctx = (g: Pick<AiGateway, "generate">, extra: object = {}) => ({ gateway: g, correlation_id: "c", spend_owner: "nikki.parker", ...extra });
const file = { name: "TSI Response.xlsx", type: "workbook" as const };

describe("the AI reader of a proposal TSI sent (D-552)", () => {
  it("sends no held block's words and no amount of money, and copies the file's own words into the pieces", async () => {
    const f = await book({ Company: [["Licensing", LICENSES], ["Scale", SCALE], ["Team", "Our team has served hospitals for forty years."], ["Hours", "Agents answer calls six days a week."], ["Fees", FEE]] });
    const { g, sent } = gateway((i) => [{ from: i.first_id, to: i.last_id, label: "answer" }]);
    const r = await readProposalWithAi(f, file, ctx(g));
    if ("fallback" in r) throw new Error(r.fallback);
    const text = sent.map((s) => s.blocks.text).join("\n");
    expect(text).not.toContain("22%");
    expect(text).not.toContain("$44");
    expect(text).toContain("[held back]");
    expect(text).toContain("[figure]");
    const answers = r.pieces.map((p) => p.answer).join("\n");
    expect(answers).toContain(LICENSES);
    // The model's [figure] never reaches the Library: the piece copies the file.
    expect(answers).toContain(SCALE);
    expect(answers).not.toContain("22%");
    expect(r.left_out).toContain("1 block with a price figure, never sent to the AI");
    expect(r.ai_run_ids).toEqual(["run-1"]);
    // The file's own name never goes: it often names the client.
    expect(sent.every((s) => s.file.name === "proposal.xlsx" && s.blocks.source_object_id === "proposal.xlsx")).toBe(true);
  });

  it("refuses ids outside the part, and asks once more for the ids the model left out", async () => {
    const f = await book({ Company: [["Licensing", LICENSES], ["Team", "Our team has served hospitals for forty years."]] });
    const { g, sent } = gateway((i, call) =>
      call === 1
        ? [
            { from: i.first_id, to: i.first_id, label: "answer" },
            { from: 900, to: 905, label: "answer" },
          ]
        : [{ from: i.first_id, to: i.last_id, label: "answer" }],
    );
    const r = await readProposalWithAi(f, file, ctx(g));
    if ("fallback" in r) throw new Error(r.fallback);
    expect(sent).toHaveLength(2);
    expect(sent[1].first_id).toBe(2);
    expect(r.left_out.some((l) => /no label/.test(l))).toBe(false);
  });

  it("answers at once when the model names a run of a trillion ids", async () => {
    const f = await book({ Company: [["Licensing", LICENSES]] });
    const { g } = gateway(() => [{ from: 1, to: 1e12, label: "answer" }]);
    const r = await readProposalWithAi(f, file, ctx(g));
    if ("fallback" in r) throw new Error(r.fallback);
    expect(r.pieces.map((p) => p.answer).join("\n")).toContain(LICENSES);
  });

  it("falls back to the rules reader on a spending refusal, a failure, or the deadline", async () => {
    const f = await book({ Company: [["Licensing", LICENSES]] });
    const refused = gateway(() => new SpendCeilingError("openai", 10, 10));
    expect(await readProposalWithAi(f, file, ctx(refused.g))).toEqual({ fallback: "the spending limit was reached" });
    const broken = gateway(() => new Error("boom"));
    expect(await readProposalWithAi(f, file, ctx(broken.g))).toEqual({ fallback: "the AI read did not finish" });
    const late = gateway((i) => [{ from: i.first_id, to: i.last_id, label: "answer" }]);
    expect(await readProposalWithAi(f, file, ctx(late.g, { deadline_ms: -1 }))).toEqual({ fallback: "it took longer than 10 minutes" });
    expect(late.sent).toHaveLength(0);
  });

  it("leaves the sheets the rules reader read, and calls no model when nothing is left", async () => {
    const f = await book({ Questionnaire: [["Question", "Response"], ["Describe your licensing.", LICENSES]] });
    const { g, sent } = gateway((i) => [{ from: i.first_id, to: i.last_id, label: "answer" }]);
    expect(await readProposalWithAi(f, file, ctx(g, { skip_sheets: new Set(["Questionnaire"]) }))).toEqual({ pieces: [], left_out: [], ai_run_ids: [] });
    expect(sent).toHaveLength(0);
  });

  it("falls back when the file cannot be cut into passages", async () => {
    const bad = path.join(dir, "bad.xlsx");
    fs.writeFileSync(bad, "not a workbook");
    const { g } = gateway(() => []);
    expect(await readProposalWithAi(bad, file, ctx(g))).toEqual({ fallback: "the file could not be cut into passages" });
  });
});
