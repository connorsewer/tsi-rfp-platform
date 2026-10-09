import fs from "node:fs";
import path from "node:path";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { sha256Hex } from "@/lib/text/hash";

/**
 * docs/evals/ask.md, "Runs and stored replays". Each model step of a live run is stored under
 * `evals/ask/replays/`, named by the hash of what the step sent: the instructions and messages,
 * and the tools it offered. CI replays them with no key and no spend, while the tools run for real
 * against the fixture. A change to the manual, a tool or what a tool returns changes the hash, so
 * the step isn't stored and the scenario says so.
 *
 * The fixture's ids are minted fresh on every seed, so each id is replaced by its place in the
 * request (`⟨id:3⟩`) before hashing and storing, and put back from the request on replay.
 */

export const REPLAY_DIR = "evals/ask/replays";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SLOT = /⟨id:(\d+)⟩/g;

export class NotStoredError extends Error {
  constructor(public key: string) {
    super(`No stored replay for this step (${key}). Run the scenario live to store one.`);
    this.name = "NotStoredError";
  }
}

/** Replaces every id with its slot, numbering ids in the order met. */
function toSlots(value: unknown, slots: Map<string, number>): unknown {
  if (typeof value === "string")
    return value.replace(UUID, (id) => {
      const key = id.toLowerCase();
      if (!slots.has(key)) slots.set(key, slots.size + 1);
      return `⟨id:${slots.get(key)}⟩`;
    });
  if (Array.isArray(value)) return value.map((v) => toSlots(v, slots));
  if (value && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toSlots(v, slots)]));
  return value;
}

/** `value` with its ids as slots, as a stored step sees it: two runs that differ only in minted ids read the same. */
export const slotted = <T>(value: T): T => toSlots(value, new Map()) as T;

function fromSlots(value: unknown, ids: string[]): unknown {
  if (typeof value === "string") return value.replace(SLOT, (slot, n: string) => ids[Number(n) - 1] ?? slot);
  if (Array.isArray(value)) return value.map((v) => fromSlots(v, ids));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fromSlots(v, ids)]));
  return value;
}

/** What a step sent, with ids as slots: the hash names the stored file. */
export function stepKey(params: LanguageModelV4CallOptions): { key: string; slots: Map<string, number> } {
  const slots = new Map<string, number>();
  const sent = toSlots({ prompt: params.prompt, tools: params.tools ?? [], toolChoice: params.toolChoice ?? null, maxOutputTokens: params.maxOutputTokens ?? null }, slots);
  return { key: sha256Hex(JSON.stringify(sent)).slice(0, 32), slots };
}

interface Stored {
  key: string;
  chunks: LanguageModelV4StreamPart[];
}

const fileOf = (dir: string, key: string) => path.join(dir, `${key}.json`);

/** Chunks worth keeping: no raw provider events, and no response metadata (it carries the clock). */
const kept = (chunk: LanguageModelV4StreamPart) => chunk.type !== "raw" && chunk.type !== "response-metadata";

async function serve(dir: string, params: LanguageModelV4CallOptions) {
  const { key, slots } = stepKey(params);
  const file = fileOf(dir, key);
  if (!fs.existsSync(file)) throw new NotStoredError(key);
  const stored = JSON.parse(fs.readFileSync(file, "utf8")) as Stored;
  const ids = [...slots.keys()];
  return { stream: simulateReadableStream({ chunks: fromSlots(stored.chunks, ids) as LanguageModelV4StreamPart[], initialDelayInMs: null, chunkDelayInMs: null }) };
}

/** A model that only answers from stored steps. It reaches no provider and spends nothing. */
export function replayModel(dir = REPLAY_DIR, modelId = "replay"): LanguageModel {
  const model: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: "replay",
    modelId,
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error("Ask's turns stream; a replay serves streams only.")),
    doStream: (params) => serve(dir, params),
  };
  return model;
}

/** Wraps a live model so each step it streams is stored for replay, once the step has finished. */
export function recording(model: LanguageModel, dir = REPLAY_DIR): LanguageModel {
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    wrapStream: async ({ doStream, params }) => {
      const { key, slots } = stepKey(params);
      const result = await doStream();
      const chunks: LanguageModelV4StreamPart[] = [];
      const keep = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(chunk, controller) {
          if (kept(chunk)) chunks.push(chunk);
          controller.enqueue(chunk);
        },
        flush() {
          if (chunks.some((c) => c.type === "error") || !chunks.some((c) => c.type === "finish")) return;
          fs.mkdirSync(dir, { recursive: true });
          const stored: Stored = { key, chunks: toSlots(chunks, slots) as LanguageModelV4StreamPart[] };
          fs.writeFileSync(fileOf(dir, key), `${JSON.stringify(stored, null, 1)}\n`);
        },
      });
      return { ...result, stream: result.stream.pipeThrough(keep) };
    },
  };
  return wrapLanguageModel({ model: model as Exclude<LanguageModel, string>, middleware });
}
