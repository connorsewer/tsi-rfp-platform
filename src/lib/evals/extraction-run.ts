import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, ProvenanceEnvelope } from "@/lib/ai-gateway/contracts";
import { ROUGH_MAX_OUTPUT_TOKENS, estimateCostUsd, estimateInputTokens } from "@/lib/ai-gateway/spend";
import { getPrices, getTiers, priceFor } from "@/lib/ai-gateway/settings";
import type { Db } from "@/lib/domain/db";
import { inScratchDb } from "./scratch-db";
import { document_chunks, package_items, portal_checklists, required_artifacts, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { decomposeRequirements, type DecomposeResult } from "@/lib/extract/requirements";
import { extractDocxText } from "@/lib/ingest/text/docx";
import { extractPdfText } from "@/lib/ingest/text/pdf";
import { extractPlainText } from "@/lib/ingest/text/plain";
import { extractXlsxText } from "@/lib/ingest/text/xlsx";
import type { ExtractedChunk } from "@/lib/ingest/text/types";
import { parseCaseLabels, type ExtractedItem, type ExtractionCase } from "./extraction-eval";

/**
 * The running half. Each case runs in its own in-memory database: the case's
 * files are read by the app's own readers, the package is attested, and `decomposeRequirements`
 * runs exactly as it does for an RFP. Model calls go through a replay gateway: a window's output is
 * stored under `<case>/replays/<prompt hash>.json` the first time it is paid for, and read back
 * from there after, so a re-run costs nothing until the prompt or the files change. Ids are derived
 * from the case and file names, so the same files always make the same prompts.
 */

const LABELS_FILE = "labels.json";
const REPLAYS_DIR = "replays";
const READABLE = /\.(pdf|docx|xlsx|txt)$/i;

export interface LoadedCase {
  dir: string;
  slug: string;
  labels: ExtractionCase;
  files: string[];
}

export function loadCase(dir: string): LoadedCase {
  const labels = parseCaseLabels(fs.readFileSync(path.join(dir, LABELS_FILE), "utf8"), path.join(dir, LABELS_FILE));
  const files = fs.readdirSync(dir).filter((f) => READABLE.test(f)).sort();
  if (!files.length) throw new Error(`${dir}: no RFP files (.pdf, .docx, .xlsx or .txt) beside ${LABELS_FILE}`);
  for (const f of Object.keys(labels.files ?? {})) if (!files.includes(f)) throw new Error(`${dir}: labels.json names "${f}", which is not in the folder`);
  return { dir, slug: path.basename(dir), labels, files };
}

/** Every case folder under `root` (a folder with a labels.json). */
export function findCases(root: string): string[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, LABELS_FILE)))
    .map((d) => path.join(root, d.name))
    .sort();
}

/** A uuid-shaped id derived from text, so ids (and so prompts) repeat run to run. */
export function stableId(text: string): string {
  const h = createHash("sha256").update(text).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

const MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
};

async function readChunks(file: string): Promise<ExtractedChunk[]> {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (ext === "pdf") return (await extractPdfText(file)).chunks;
  if (ext === "docx") return (await extractDocxText(file)).chunks;
  if (ext === "xlsx") return (await extractXlsxText(file)).chunks;
  return (await extractPlainText(file)).chunks;
}

/** A scratch database holding the case as an attested package, ready for extraction. */
async function seedCase(db: Db, c: LoadedCase): Promise<string> {
  const rfp_id = stableId(`eval-case:${c.slug}`);
  db.insert(rfp_opportunities)
    .values({ rfp_id, rfp_name: c.labels.name, issuer_name: c.labels.name, package_completeness_state: "complete_attested", lifecycle_state: "package_ready" })
    .run();
  db.insert(portal_checklists).values({ rfp_id, package_complete: true, attested_by: "evals.extraction" }).run();
  for (const name of c.files) {
    const file = path.resolve(c.dir, name);
    const package_item_id = stableId(`eval-file:${c.slug}/${name}`);
    const ext = path.extname(name).slice(1).toLowerCase();
    db.insert(package_items)
      .values({
        package_item_id,
        rfp_id,
        source_type: "portal_download",
        original_filename: name,
        normalized_display_name: name,
        mime_type: MIME[ext],
        captured_by: "evals.extraction",
        storage_reference: file,
        document_type: c.labels.files?.[name] ?? (ext === "xlsx" ? "questionnaire" : "solicitation"),
      })
      .run();
    const chunks = await readChunks(file);
    if (chunks.length)
      db.insert(document_chunks)
        .values(chunks.map((ch) => ({ package_item_id, rfp_id, ordinal: ch.ordinal, locator_type: ch.locator_type, locator_value: ch.locator_value, text: ch.text, char_count: ch.char_count })))
        .run();
  }
  return rfp_id;
}

function extractedItems(db: Db, rfp_id: string): ExtractedItem[] {
  const reqs = db.select().from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  const arts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all();
  return [
    ...reqs.map((r) => ({ ref: r.requirement_id, text: r.requirement_text, source_label: r.source_label, kind: r.kind, parent_ref: r.parent_requirement_id, to_confirm: r.second_read_kind !== null })),
    ...arts.map((a) => ({ ref: `artifact:${a.name}`, text: a.name, kind: "artifact", artifact: true })),
  ];
}

export interface StoredReplay {
  task_id: string;
  task_version: string;
  prompt_hash: string;
  provider: ProvenanceEnvelope["provider"];
  recorded_at: string;
  cost_usd: number | null;
  output: unknown;
}

/** The gateway's own prompt hash, so a replay is keyed exactly as `ai_runs.prompt_hash` would be. */
export function promptHash(prompt: { system: string; user: string }): string {
  return createHash("sha256").update(`${prompt.system}\n\n${prompt.user}`, "utf8").digest("hex");
}

export interface ReplayLedger {
  replayed: number;
  /** Windows with no stored output that were not run. */
  missing: number;
  /** Windows paid for in this run. */
  called: number;
  /** Windows left out because the next one would pass the cap. */
  over_cap: number;
  spent_usd: number;
  /** Cautious estimate for the windows that had no stored output. */
  estimate_usd: number;
}

export interface ReplayOptions {
  /** The case folder; replays live in its `replays/`. */
  dir: string;
  /** Pay for windows with no stored output, through this gateway, up to `cap_usd` across the whole run. */
  live?: { generate: AiGateway["generate"]; cap_usd: number };
  /** Shared across cases so the cap holds for the whole run. */
  ledger: ReplayLedger;
  /** For the estimate: the scratch db's tier and price table. */
  db: Db;
}

export const newLedger = (): ReplayLedger => ({ replayed: 0, missing: 0, called: 0, over_cap: 0, spent_usd: 0, estimate_usd: 0 });

/**
 * A decomposition emits roughly its input again as JSON, so the estimate counts output tokens at
 * the input's size (never under the gateway's usual allowance). Cautious on purpose.
 */
async function estimateWindow(db: Db, prompt: { system: string; user: string }, tier: "fast" | "reasoning"): Promise<number> {
  const tiers = await getTiers(db);
  const price = priceFor(await getPrices(db), tiers[tier].model_id);
  const input = estimateInputTokens(prompt.system + prompt.user);
  return estimateCostUsd(input, Math.max(ROUGH_MAX_OUTPUT_TOKENS, input), price);
}

/** The replay gateway. Without `live`, a window with no stored output reads as not run and costs nothing. */
export function replayGateway(opts: ReplayOptions): AiGateway {
  const folder = path.join(opts.dir, REPLAYS_DIR);
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, gen: GenerateOptions): Promise<AiRunResult<TOutput>> {
      const prompt = task.buildPrompt(input);
      const hash = promptHash(prompt);
      const file = path.join(folder, `${hash}.json`);
      // Nothing reads a replay's provenance; it names the provider that paid for the output (or would have).
      const result = (output: unknown, cost: number | null, id: string, provider = gen.provider ?? "openai"): AiRunResult<TOutput> => ({
        ai_run_id: id,
        output: output as TOutput,
        provenance: { task_id: task.id, task_version: task.version, provider, model_id: "replay", prompt_hash: hash, schema_version: "replay", retrieval_snapshot_id: null, source_reference_ids: [], generated_at: new Date().toISOString(), human_confirmed: false },
        usage: { input_tokens: 0, output_tokens: 0, cost_usd: cost, latency_ms: 0 },
      });
      const notRun = (id: string) => result({ status: "cannot_complete_safely", result: null, failure: null }, 0, id);

      if (fs.existsSync(file)) {
        const stored = JSON.parse(fs.readFileSync(file, "utf8")) as StoredReplay;
        opts.ledger.replayed++;
        return result(task.outputSchema.parse(stored.output), 0, `replay-${hash.slice(0, 12)}`, stored.provider);
      }
      const estimate = await estimateWindow(opts.db, prompt, task.tier);
      if (!opts.live) {
        opts.ledger.missing++;
        opts.ledger.estimate_usd += estimate;
        return notRun(`missing-${hash.slice(0, 12)}`);
      }
      if (opts.ledger.spent_usd + estimate > opts.live.cap_usd) {
        opts.ledger.over_cap++;
        opts.ledger.estimate_usd += estimate;
        return notRun(`over-cap-${hash.slice(0, 12)}`);
      }
      // The estimate is held while the call runs, so calls running at once (D-635) can't all pass the cap; an unpriced model counts it.
      opts.ledger.spent_usd += estimate;
      let run: AiRunResult<TOutput>;
      try {
        run = await opts.live.generate(task, input, gen);
      } finally {
        opts.ledger.spent_usd -= estimate;
      }
      opts.ledger.called++;
      opts.ledger.spent_usd += run.usage.cost_usd ?? estimate;
      fs.mkdirSync(folder, { recursive: true });
      const stored: StoredReplay = { task_id: task.id, task_version: task.version, prompt_hash: hash, provider: run.provenance.provider, recorded_at: new Date().toISOString(), cost_usd: run.usage.cost_usd, output: run.output };
      fs.writeFileSync(file, JSON.stringify(stored, null, 2) + "\n");
      return run;
    },
    async judge() {
      throw new Error("The extraction eval reads no judge.");
    },
  };
}

export interface CaseRun {
  loaded: LoadedCase;
  result: DecomposeResult;
  items: ExtractedItem[];
  /** Windows in this case with no stored output (and not paid for): the case can't be scored whole. */
  windows_not_run: number;
}

export async function runCase(loaded: LoadedCase, gatewayFor: (db: Db) => AiGateway, ledger?: ReplayLedger): Promise<CaseRun> {
  return inScratchDb(async (db) => {
    const rfp_id = await seedCase(db, loaded);
    const before = ledger ? ledger.missing + ledger.over_cap : 0;
    const result = await decomposeRequirements(db, gatewayFor(db), rfp_id, `eval-extraction-${loaded.slug}`);
    return { loaded, result, items: extractedItems(db, rfp_id), windows_not_run: ledger ? ledger.missing + ledger.over_cap - before : 0 };
  });
}
