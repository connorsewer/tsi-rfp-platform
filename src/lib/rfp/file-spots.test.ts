import { describe, expect, it } from "vitest";
import { SpendCeilingError, type AiGateway } from "@/lib/ai-gateway/contracts";
import type { UnclearSpotReaderInput } from "@/lib/ai-gateway/tasks/unclear-spot-reader";
import type { BuyerQuestionProposerInput } from "@/lib/ai-gateway/tasks/buyer-question-proposer";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { lastSuggested, suggestBuyerQuestions } from "./buyer-suggestions";
import { numberSpots, readFileSpots, spotLabel, spotSegments, type FileSpotsOfFile } from "./file-spots";

function seed() {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Oakland", issuer_name: "City of Oakland", questions_deadline: "2099-01-01T00:00:00Z" }).returning().get().rfp_id;
  return { db, rfp_id };
}

function file(db: Db, rfp_id: string, name: string, opts: { document_type?: string; version_status?: "current" | "reference" | "addendum"; supersedes?: string } = {}) {
  const id = db
    .insert(S.package_items)
    .values({ rfp_id, source_type: "manual_upload", original_filename: name, normalized_display_name: name, captured_by: "nikki.parker", storage_reference: `unused/${name}`, document_type: opts.document_type ?? "unknown", version_status: opts.version_status ?? "current", supersedes_package_item_id: opts.supersedes ?? null })
    .returning()
    .get().package_item_id;
  return id;
}

function passages(db: Db, rfp_id: string, item: string, texts: Array<[string, number] | [string, number, "heading" | "furniture"]>) {
  texts.forEach(([text, page, shape], i) =>
    db.insert(S.document_passages).values({ passage_id: `${item}-p${i}`, package_item_id: item, rfp_id, ordinal: i, shape: shape ?? "paragraph", text, page, locator: `page ${page}`, anchor: [], style: {}, char_count: text.length }).run(),
  );
  db.insert(S.document_reads).values({ package_item_id: item, rfp_id, status: "read", reader: "pdfjs-layout@1", source_chars: 1, passage_chars: 1, passage_count: texts.length }).run();
  return texts.map((_, i) => `${item}-p${i}`);
}

/** Flags P1 of every part it reads (and a made-up id), and answers the question read with one question about F1. */
function gateway(seen: { spotReads: UnclearSpotReaderInput[]; proposer?: BuyerQuestionProposerInput }) {
  return {
    generate: async (task: { id: string }, input: unknown) => {
      if (task.id === "AI-TASK-045") {
        const i = input as UnclearSpotReaderInput;
        seen.spotReads.push(i);
        return {
          ai_run_id: `spot-${seen.spotReads.length}`,
          usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.001, latency_ms: 1 },
          output: { status: "ok", failure: null, result: { spots: [{ passages: [i.passage_ids[0], "P999"], basis: "missing_information", note: "The volume is not given." }, { passages: ["P999"], basis: "unclear", note: "Made up." }] } },
        };
      }
      seen.proposer = input as BuyerQuestionProposerInput;
      return {
        ai_run_id: "q",
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.01, latency_ms: 1 },
        output: { status: "ok", failure: null, result: { suggestions: [{ question: "Addendum 2 says placements start in March. Please confirm the expected monthly volume.", about: "F1", why: "Pricing depends on it.", basis: "missing_information" }] } },
      };
    },
  } as unknown as AiGateway;
}

describe("questions from every file that is part of the RFP (D-397)", () => {
  it("reads each RFP file but not background, kept-unread or replaced files, and skips passages already on the list", async () => {
    const { db, rfp_id } = seed();
    const rfp = file(db, rfp_id, "RFP 26-01.pdf", { document_type: "solicitation" });
    const [, rowPassage] = passages(db, rfp_id, rfp, [
      ["Scope of Work", 1, "heading"],
      ["Describe your collection process.", 2],
      ["The City places accounts monthly in the format in Appendix C.", 3],
      ["Page 1 of 40", 3, "furniture"],
    ]);
    db.insert(S.requirements).values({ rfp_id, ordinal: 0, source_label: "2.1", category: "operations", requirement_text: "Describe your collection process.", normalized_requirement: "x", passage_ids: [rowPassage] }).run();
    const addendum = file(db, rfp_id, "Addendum 2.pdf", { document_type: "addendum", version_status: "addendum" });
    passages(db, rfp_id, addendum, [["Placements begin in March.", 3]]);
    const old = file(db, rfp_id, "Price sheet.xlsx", { document_type: "pricing_form" });
    passages(db, rfp_id, old, [["Old price row", 1]]);
    const form = file(db, rfp_id, "Price sheet v2.xlsx", { document_type: "pricing_form", supersedes: old });
    passages(db, rfp_id, form, [["Annual volume | 12,000 or 18,000", 1]]);
    const past = file(db, rfp_id, "Our 2023 bid.pdf", { document_type: "past_bid", version_status: "reference" });
    passages(db, rfp_id, past, [["TSI's own words", 1]]);
    const unread = file(db, rfp_id, "Map.pdf", { document_type: "keep_unread", version_status: "reference" });
    passages(db, rfp_id, unread, [["Never read", 1]]);

    const seen = { spotReads: [] as UnclearSpotReaderInput[] };
    const read = await readFileSpots(db, gateway(seen), rfp_id, "c", new Set([rowPassage]));

    expect(read.files.map((f) => f.name).sort()).toEqual(["Addendum 2.pdf", "Price sheet v2.xlsx", "RFP 26-01.pdf"]);
    const rfpRead = seen.spotReads.find((r) => r.file.name === "RFP 26-01.pdf")!;
    // The heading stays as context; the row's passage and the page furniture are left out.
    expect(rfpRead.passages.text).toContain("Scope of Work");
    expect(rfpRead.passages.text).toContain("Appendix C");
    expect(rfpRead.passages.text).not.toContain("Describe your collection process");
    expect(rfpRead.passages.text).not.toContain("Page 1 of 40");
    // The made-up id is refused, and a spot with no real id left is dropped.
    const spots = read.files.flatMap((f) => f.spots);
    expect(spots).toHaveLength(3);
    expect(spots.every((s) => s.passage_ids.length === 1 && s.note === "The volume is not given.")).toBe(true);
    expect(read.left_out).toEqual([]);
  });

  it("reads a file again only when its passages change", async () => {
    const { db, rfp_id } = seed();
    const a = file(db, rfp_id, "Addendum 1.pdf", { document_type: "addendum" });
    passages(db, rfp_id, a, [["Questions are due May 1.", 1]]);
    const seen = { spotReads: [] as UnclearSpotReaderInput[] };
    const first = await readFileSpots(db, gateway(seen), rfp_id, "c", new Set());
    expect(seen.spotReads).toHaveLength(1);
    const again = await readFileSpots(db, gateway(seen), rfp_id, "c", new Set(), first.files);
    expect(seen.spotReads).toHaveLength(1);
    expect(again.files).toEqual(first.files);
    const b = file(db, rfp_id, "Addendum 2.pdf", { document_type: "addendum" });
    passages(db, rfp_id, b, [["Questions are due May 3.", 1]]);
    await readFileSpots(db, gateway(seen), rfp_id, "c", new Set(), again.files);
    expect(seen.spotReads.map((r) => r.file.name)).toEqual(["Addendum 1.pdf", "Addendum 2.pdf"]);
  });

  it("labels a place by the file and page, short, and numbers places for the question read", () => {
    expect(spotLabel("Addendum 2.pdf", 3)).toBe("Addendum 2, page 3");
    expect(spotLabel("Price sheet.xlsx", null)).toBe("Price sheet");
    expect(spotLabel("Attachment B - FAU Sample Agreement REVISED 11-2.docx", 3)).toBe("Attachment B - FAU…REVISED 11-2, page 3");
    const files: FileSpotsOfFile[] = [{ package_item_id: "a", name: "Addendum 2.pdf", addendum: true, fingerprint: "x", spots: [{ passage_ids: ["p"], page: 3, basis: "missing_information", note: "No volume.", words: "Placements begin in March.", ai_run_id: "r" }] }];
    const n = numberSpots(files).spots;
    expect(n.map((s) => [s.id, s.label])).toEqual([["F1", "Addendum 2, page 3"]]);
    expect(spotSegments(n)[0]).toEqual({ source_object_type: "file_spot", source_object_id: "F1", text: "Addendum 2, page 3 (missing information): No volume.\nWords: Placements begin in March." });
  });

  it("suggests a question about a place in a file even with no rows on the list, labeled with the file and page", async () => {
    const { db, rfp_id } = seed();
    const a = file(db, rfp_id, "Addendum 2.pdf", { document_type: "addendum" });
    passages(db, rfp_id, a, [["Placements begin in March.", 3]]);
    const seen = { spotReads: [] as UnclearSpotReaderInput[] } as { spotReads: UnclearSpotReaderInput[]; proposer?: BuyerQuestionProposerInput };
    const [s] = await suggestBuyerQuestions(db, gateway(seen), rfp_id, "c");
    expect(seen.proposer?.requirements).toEqual([]);
    expect(seen.proposer?.file_spots.map((x) => x.source_object_id)).toEqual(["F1"]);
    expect(s).toMatchObject({ label: "Addendum 2, page 3", requirement_id: null, package_item_id: a });
    // The question keeps its own lead: it names the file, since the buyer reads it without the label.
    expect(s.question.startsWith("Addendum 2 says")).toBe(true);
    const ev = lastSuggested(db, rfp_id)!;
    expect(ev.reason).toBe("1 question suggested, 1 from places in the files");
    expect((ev.metadata as { files: FileSpotsOfFile[] }).files).toHaveLength(1);
    // Asked again, the unchanged file is not read again.
    await suggestBuyerQuestions(db, gateway(seen), rfp_id, "c2");
    expect(seen.spotReads).toHaveLength(1);
  });

  it("suggests nothing, and spends nothing, when there is nothing to read", async () => {
    const { db, rfp_id } = seed();
    const seen = { spotReads: [] as UnclearSpotReaderInput[] } as { spotReads: UnclearSpotReaderInput[]; proposer?: BuyerQuestionProposerInput };
    expect(await suggestBuyerQuestions(db, gateway(seen), rfp_id, "c")).toEqual([]);
    expect(seen.proposer).toBeUndefined();
  });

  it("reads a file again next time when one of its parts failed", async () => {
    const { db, rfp_id } = seed();
    const a = file(db, rfp_id, "Addendum 1.pdf", { document_type: "addendum" });
    passages(db, rfp_id, a, [["Questions are due May 1.", 1]]);
    const failing = { generate: async () => { throw new Error("timeout"); } } as unknown as AiGateway;
    const first = await readFileSpots(db, failing, rfp_id, "c", new Set());
    expect(first.files[0]).toMatchObject({ fingerprint: "", spots: [] });
    const seen = { spotReads: [] as UnclearSpotReaderInput[] };
    await readFileSpots(db, gateway(seen), rfp_id, "c", new Set(), first.files);
    expect(seen.spotReads).toHaveLength(1);
  });

  it("numbers addenda first, at most 60 places, and counts the rest", () => {
    const spot = (page: number) => ({ passage_ids: [`p${page}`], page, basis: "unclear" as const, note: "n", words: "w", ai_run_id: "r" });
    const files: FileSpotsOfFile[] = [
      { package_item_id: "rfp", name: "RFP.pdf", addendum: false, fingerprint: "x", spots: Array.from({ length: 60 }, (_, i) => spot(i + 1)) },
      { package_item_id: "add", name: "Addendum 1.pdf", addendum: true, fingerprint: "y", spots: [spot(2)] },
    ];
    const { spots, dropped } = numberSpots(files);
    expect(spots).toHaveLength(60);
    expect(spots[0]).toMatchObject({ id: "F1", package_item_id: "add" });
    expect(dropped).toBe(1);
  });

  it("takes a requirement labeled like a place id as the requirement", async () => {
    const { db, rfp_id } = seed();
    const row = db.insert(S.requirements).values({ rfp_id, ordinal: 0, source_label: "F1", category: "operations", requirement_text: "Describe your staffing.", normalized_requirement: "x" }).returning().get();
    const a = file(db, rfp_id, "Addendum 2.pdf", { document_type: "addendum" });
    passages(db, rfp_id, a, [["Placements begin in March.", 3]]);
    const seen = { spotReads: [] as UnclearSpotReaderInput[] } as { spotReads: UnclearSpotReaderInput[]; proposer?: BuyerQuestionProposerInput };
    const [s] = await suggestBuyerQuestions(db, gateway(seen), rfp_id, "c");
    expect(s).toMatchObject({ label: "F1", requirement_id: row.requirement_id });
    expect(s.package_item_id).toBeUndefined();
  });

  it("keeps the file reads when nothing is unclear, so asking again does not read them twice", async () => {
    const { db, rfp_id } = seed();
    const a = file(db, rfp_id, "Addendum 1.pdf", { document_type: "addendum" });
    passages(db, rfp_id, a, [["Questions are due May 1.", 1]]);
    let calls = 0;
    const quiet = {
      generate: async () => {
        calls++;
        return { ai_run_id: "s", usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, output: { status: "ok", failure: null, result: { spots: [] } } };
      },
    } as unknown as AiGateway;
    expect(await suggestBuyerQuestions(db, quiet, rfp_id, "c")).toEqual([]);
    expect(lastSuggested(db, rfp_id)?.reason).toBe("Nothing to ask");
    await suggestBuyerQuestions(db, quiet, rfp_id, "c2");
    expect(calls).toBe(1);
  });

  it("stops at once when the allowance is spent", async () => {
    const { db, rfp_id } = seed();
    const a = file(db, rfp_id, "Addendum 1.pdf", { document_type: "addendum" });
    passages(db, rfp_id, a, [["Questions are due May 1.", 1]]);
    const spent = { generate: async () => { throw new SpendCeilingError("openai", 20, 20, "person", "week"); } } as unknown as AiGateway;
    await expect(readFileSpots(db, spent, rfp_id, "c", new Set())).rejects.toBeInstanceOf(SpendCeilingError);
  });
});
