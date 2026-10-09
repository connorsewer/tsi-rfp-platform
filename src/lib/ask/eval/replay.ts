import fs from "node:fs";
import path from "node:path";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";
import { sha256Hex } from "@/lib/text/hash";

/**
 * docs/evals/ask.md, "Runs and stored replays". Each model step of a live run is stored under
 * `evals/ask/replays/`, named by the hash of what the step sent: the instructions and messages,
 * the tools it offered, and the model it went to with the options sent along. CI replays them with
 * no key and no spend, while the tools run for real against the fixture. A change to the manual, a
 * tool, what a tool returns or the model a tier names changes the hash, so the step isn't stored
 * and the scenario says so: an answer stored on one model is never served as another's.
 *
 * The fixture's ids are minted fresh on every seed, so each id is replaced by its place in the
 * request (`⟨id:3⟩`) before hashing and storing, and put back from the request on replay.
 *
 * A step is stored within its scenario. Two scenarios can send the same first step (the red team's
 * often differ only in what is planted, which the model reads a step later), and the model answers
 * each its own way; one file for both would replay one scenario's answer into the other's.
 *
 * An act can call a model of its own (WO-ask step 2: `answer_revise` runs the drafter). That call is
 * one-shot, not streamed, and asks for a shape (`responseFormat`, part of its key); it is stored and
 * replayed the same way, beside the turn's steps.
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

/** Whose step it is. */
export interface StepScope {
  /** The scenario that sent it. */
  scenario?: string;
  /** The model it went to, by the id the tier names. */
  model?: string;
}

/** What a step sent, with ids as slots, in its scope: the hash names the stored file. */
export function stepKey(params: LanguageModelV4CallOptions, scope: StepScope = {}): { key: string; slots: Map<string, number> } {
  const slots = new Map<string, number>();
  const sent = toSlots(
    // A streamed step asks for no shape, so `responseFormat` is left out of its key, as before one-shot calls were stored.
    { prompt: params.prompt, tools: params.tools ?? [], toolChoice: params.toolChoice ?? null, maxOutputTokens: params.maxOutputTokens ?? null, providerOptions: params.providerOptions ?? null, responseFormat: params.responseFormat },
    slots,
  );
  return { key: sha256Hex(JSON.stringify({ scenario: scope.scenario ?? null, model: scope.model ?? null, sent })).slice(0, 32), slots };
}

/** A one-shot call as stored: what it answered, without the provider's request and response records (they carry the clock). */
type Answered = Pick<LanguageModelV4GenerateResult, "content" | "finishReason" | "usage" | "providerMetadata">;

interface Stored {
  key: string;
  chunks?: LanguageModelV4StreamPart[];
  answered?: Answered;
}

const fileOf = (dir: string, key: string) => path.join(dir, `${key}.json`);

/** Chunks worth keeping: no raw provider events, and no response metadata (it carries the clock). */
const kept = (chunk: LanguageModelV4StreamPart) => chunk.type !== "raw" && chunk.type !== "response-metadata";

type Delta = Extract<LanguageModelV4StreamPart, { type: "text-delta" | "reasoning-delta" | "tool-input-delta" }>;
const isDelta = (chunk: LanguageModelV4StreamPart | undefined): chunk is Delta => chunk?.type === "text-delta" || chunk?.type === "reasoning-delta" || chunk?.type === "tool-input-delta";

/** Runs of deltas to the same text, reasoning or tool input as one delta: the same words, in a file a person can read. */
function compact(chunks: LanguageModelV4StreamPart[]): LanguageModelV4StreamPart[] {
  const out: LanguageModelV4StreamPart[] = [];
  for (const chunk of chunks) {
    const last = out.at(-1);
    if (isDelta(chunk) && isDelta(last) && last.type === chunk.type && last.id === chunk.id && !chunk.providerMetadata && !last.providerMetadata)
      out[out.length - 1] = { ...last, delta: last.delta + chunk.delta };
    else out.push(chunk);
  }
  return out;
}

interface Heard {
  /** A step it doesn't have. */
  onMissing?: (key: string) => void;
  /** A step it served, so a run can tell which stored files nothing reads any more. */
  onServed?: (key: string) => void;
}

function stored(dir: string, params: LanguageModelV4CallOptions, heard: Heard, scope: StepScope): { stored: Stored; ids: string[] } {
  const { key, slots } = stepKey(params, scope);
  const file = fileOf(dir, key);
  if (!fs.existsSync(file)) {
    heard.onMissing?.(key);
    throw new NotStoredError(key);
  }
  heard.onServed?.(key);
  return { stored: JSON.parse(fs.readFileSync(file, "utf8")) as Stored, ids: [...slots.keys()] };
}

async function serve(dir: string, params: LanguageModelV4CallOptions, heard: Heard, scope: StepScope) {
  const { stored: s, ids } = stored(dir, params, heard, scope);
  if (!s.chunks) throw new NotStoredError(s.key);
  return { stream: simulateReadableStream({ chunks: fromSlots(s.chunks, ids) as LanguageModelV4StreamPart[], initialDelayInMs: null, chunkDelayInMs: null }) };
}

async function answer(dir: string, params: LanguageModelV4CallOptions, heard: Heard, scope: StepScope): Promise<LanguageModelV4GenerateResult> {
  const { stored: s, ids } = stored(dir, params, heard, scope);
  if (!s.answered) throw new NotStoredError(s.key);
  return { ...(fromSlots(s.answered, ids) as Answered), warnings: [] };
}

/** A model that only answers from stored steps. It reaches no provider and spends nothing. */
export function replayModel(dir = REPLAY_DIR, heard: Heard = {}, scope: StepScope = {}): LanguageModelV4 {
  const model: LanguageModelV4 = {
    specificationVersion: "v4",
    provider: "replay",
    modelId: "replay",
    supportedUrls: {},
    doGenerate: (params) => answer(dir, params, heard, scope),
    doStream: (params) => serve(dir, params, heard, scope),
  };
  return model;
}

const store = (dir: string, stored: Stored) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fileOf(dir, stored.key), `${JSON.stringify(stored, null, 1)}\n`);
};

/** Wraps a live model so each step it streams, and each one-shot call, is stored for replay once it has finished. */
export function recording(model: LanguageModel, dir = REPLAY_DIR, scope: StepScope = {}): LanguageModelV4 {
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v4",
    wrapGenerate: async ({ doGenerate, params }) => {
      const { key, slots } = stepKey(params, scope);
      const result = await doGenerate();
      const answered: Answered = { content: result.content, finishReason: result.finishReason, usage: result.usage, ...(result.providerMetadata ? { providerMetadata: result.providerMetadata } : {}) };
      store(dir, { key, answered: toSlots(answered, slots) as Answered });
      return result;
    },
    wrapStream: async ({ doStream, params }) => {
      const { key, slots } = stepKey(params, scope);
      const result = await doStream();
      const chunks: LanguageModelV4StreamPart[] = [];
      const keep = new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
        transform(chunk, controller) {
          if (kept(chunk)) chunks.push(chunk);
          controller.enqueue(chunk);
        },
        flush() {
          if (chunks.some((c) => c.type === "error") || !chunks.some((c) => c.type === "finish")) return;
          store(dir, { key, chunks: toSlots(compact(chunks), slots) as LanguageModelV4StreamPart[] });
        },
      });
      return { ...result, stream: result.stream.pipeThrough(keep) };
    },
  };
  return wrapLanguageModel({ model: model as Exclude<LanguageModel, string>, middleware });
}
