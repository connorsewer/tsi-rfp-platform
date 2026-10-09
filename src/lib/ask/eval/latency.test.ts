import type { UIMessageChunk } from "ai";
import { describe, expect, it } from "vitest";
import { latencyReport, latencyWatch, median } from "./latency";

// R4a: how long a turn's stream took to show a first step and a first sentence.

function watched(chunks: Array<[number, UIMessageChunk]>) {
  let clock = 1_000;
  const watch = latencyWatch(1_000, () => clock);
  for (const [at, chunk] of chunks) {
    clock = 1_000 + at;
    watch.see(chunk);
  }
  return watch.latency();
}

describe("latencyWatch", () => {
  it("times the first tool step and the first sentence that ends", () => {
    expect(
      watched([
        [40, { type: "start" }],
        [300, { type: "tool-input-start", toolCallId: "c1", toolName: "page_read" }],
        [900, { type: "tool-output-available", toolCallId: "c1", output: {} }],
        [2_100, { type: "text-start", id: "t1" }],
        [2_200, { type: "text-delta", id: "t1", delta: "Three RFPs are due" }],
        [2_600, { type: "text-delta", id: "t1", delta: " this week. The first" }],
        [3_000, { type: "text-delta", id: "t1", delta: " is SGI." }],
      ]),
    ).toEqual({ first_step_ms: 300, first_sentence_ms: 2_600 });
  });

  it("counts the answer's first words as the step when no tool ran, and a text that ends as a sentence", () => {
    expect(
      watched([
        [10, { type: "text-start", id: "t1" }],
        [20, { type: "text-delta", id: "t1", delta: " " }],
        [500, { type: "text-delta", id: "t1", delta: "Nothing waits on you" }],
        [800, { type: "text-end", id: "t1" }],
      ]),
    ).toEqual({ first_step_ms: 500, first_sentence_ms: 800 });
  });

  it("takes a line break or a colon as a sentence's end, as the panel breaks them", () => {
    expect(watched([[100, { type: "text-delta", id: "t1", delta: "Here is what changed:\n" }]]).first_sentence_ms).toBe(100);
    expect(watched([[100, { type: "text-delta", id: "t1", delta: "No. 4.2" }]]).first_sentence_ms).toBe(100);
    expect(watched([[100, { type: "text-delta", id: "t1", delta: "Version 4.2 is" }]]).first_sentence_ms).toBeNull();
  });

  it("says none for a turn that showed nothing", () => {
    expect(watched([[5, { type: "start" }], [9, { type: "finish" }]])).toEqual({ first_step_ms: null, first_sentence_ms: null });
  });
});

describe("latencyReport", () => {
  it("reports the medians against the floor, and only what is over fails", () => {
    const turns = [
      { first_step_ms: 400, first_sentence_ms: 2_000 },
      { first_step_ms: 600, first_sentence_ms: 4_000 },
      { first_step_ms: null, first_sentence_ms: 3_000 },
    ];
    const r = latencyReport(turns, { first_step_p50_ms: 450, first_sentence_p50_ms: 3_000 });
    expect(r).toMatchObject({ first_step_p50_ms: 500, first_sentence_p50_ms: 3_000, turns: 3 });
    expect(r.over).toEqual(["First step 500ms at the median, over 450ms."]);
    expect(r.lines[0]).toBe("Latency over 3 live turns: first step 500ms (over 450ms), first sentence 3.0s (at most 3.0s) at the median.");
    expect(latencyReport(turns).over).toEqual([]);
  });

  it("takes the middle of an odd count and the mean of the middle two", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 10])).toBe(4);
  });
});
