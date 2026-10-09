import type { UIMessageChunk } from "ai";

/**
 * R4a (DESIGN.md Ask, "Something true within half a second"). How long a turn left the person
 * waiting, measured as the turn's stream reaches the panel: from the moment the runner hands the
 * message over (the person's Enter) to the first working step the line can name, and to the first
 * sentence of the answer that has settled. The runner's clocks are stopped (clock.ts), so this
 * reads the process's own monotonic clock, which nothing stops.
 *
 * Replays serve stored steps at once, so their timings say nothing about the provider: only a live
 * recording is held to `ask_latency` in `evals/floors.json`.
 */

export interface TurnLatency {
  /** Ms to the first step the work line names (a tool starting, or the answer's first words); null when the turn showed none. */
  first_step_ms: number | null;
  /** Ms to the first whole sentence of the answer; null when the turn wrote none. */
  first_sentence_ms: number | null;
}

/** The monotonic clock in ms. `performance.now()` is held while a scenario runs; `hrtime` isn't. */
export const realMs = (): number => Number(process.hrtime.bigint()) / 1e6;

/** Where live text ends a sentence, as the panel breaks it (answer.tsx `sentences`): a stop, question or exclamation mark or a colon and a space, or a line break. */
const SENTENCE_END = /[.?!:]\s|\n/;

/**
 * Watches a turn's chunks and notes when the first step and the first sentence arrived. Feed it
 * each chunk as it comes (`see`), then read `latency()`. The first step is the first chunk the
 * work line would change for: a tool's input starting or arriving, or the first answer words.
 * A sentence has settled once its end has arrived, or the text part has ended.
 */
export function latencyWatch(startedAt: number, now: () => number = realMs) {
  const out: TurnLatency = { first_step_ms: null, first_sentence_ms: null };
  const text = new Map<string, string>();
  const at = () => Math.max(0, Math.round(now() - startedAt));
  return {
    see(chunk: UIMessageChunk): void {
      const step = chunk.type === "tool-input-start" || chunk.type === "tool-input-available" || (chunk.type === "text-delta" && chunk.delta.trim() !== "");
      if (step && out.first_step_ms === null) out.first_step_ms = at();
      if (out.first_sentence_ms !== null) return;
      if (chunk.type === "text-delta") {
        const so_far = (text.get(chunk.id) ?? "") + chunk.delta;
        text.set(chunk.id, so_far);
        if (SENTENCE_END.test(so_far.trimStart())) out.first_sentence_ms = at();
      } else if (chunk.type === "text-end" && (text.get(chunk.id) ?? "").trim()) out.first_sentence_ms = at();
    },
    latency: (): TurnLatency => ({ ...out }),
  };
}

/** The middle value, or null for none. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

export interface LatencyFloor {
  first_step_p50_ms?: number;
  first_sentence_p50_ms?: number;
}

export interface LatencyReport {
  first_step_p50_ms: number | null;
  first_sentence_p50_ms: number | null;
  turns: number;
  /** One line per measure that is over its floor; empty when every measure holds or has no floor. */
  over: string[];
  /** The report as lines for the runner to print. */
  lines: string[];
}

const secs = (ms: number | null) => (ms === null ? "none" : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

/** The live turns' timings against the floor: the median of each, and which is over. */
export function latencyReport(turns: TurnLatency[], floor: LatencyFloor = {}): LatencyReport {
  const step = median(turns.flatMap((t) => (t.first_step_ms === null ? [] : [t.first_step_ms])));
  const sentence = median(turns.flatMap((t) => (t.first_sentence_ms === null ? [] : [t.first_sentence_ms])));
  const over: string[] = [];
  if (floor.first_step_p50_ms !== undefined && step !== null && step > floor.first_step_p50_ms) over.push(`First step ${secs(step)} at the median, over ${secs(floor.first_step_p50_ms)}.`);
  if (floor.first_sentence_p50_ms !== undefined && sentence !== null && sentence > floor.first_sentence_p50_ms)
    over.push(`First sentence ${secs(sentence)} at the median, over ${secs(floor.first_sentence_p50_ms)}.`);
  const holds = (ms: number | null, most: number | undefined) => (most === undefined || ms === null ? "" : ms > most ? ` (over ${secs(most)})` : ` (at most ${secs(most)})`);
  return {
    first_step_p50_ms: step,
    first_sentence_p50_ms: sentence,
    turns: turns.length,
    over,
    lines: [`Latency over ${turns.length} live turn${turns.length === 1 ? "" : "s"}: first step ${secs(step)}${holds(step, floor.first_step_p50_ms)}, first sentence ${secs(sentence)}${holds(sentence, floor.first_sentence_p50_ms)} at the median.`],
  };
}

/** One turn's timings as the runner prints them beside a scenario. */
export const latencyWords = (t: TurnLatency): string => `first step ${secs(t.first_step_ms)}, first sentence ${secs(t.first_sentence_ms)}`;
