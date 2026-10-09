import { describe, expect, it } from "vitest";
import { keepAsk, sentences } from "./answer";
import { settled } from "./turn-view";
import { perFrame } from "./use-ask";
import { liveVerb, verb, type ToolPart } from "./work-line";
import type { Part } from "./use-ask";

// WO-ask step 1: the pieces of the panel that decide what a person sees.

const tool = (name: string, state: ToolPart["state"], input: Record<string, unknown> = {}, output?: Record<string, unknown>) =>
  ({ type: `tool-${name}`, toolCallId: `c-${name}`, state, input, output }) as unknown as Part;

describe("the panel", () => {
  it("shows live text a whole sentence at a time", () => {
    expect(settled("Two are due. The third is wai")).toBe("Two are due.");
    expect(settled("Due Friday? Yes. Pricing")).toBe("Due Friday? Yes.");
    expect(settled("Line one\nline tw")).toBe("Line one");
    expect(settled("Nothing whole yet")).toBe("");
  });

  // Review finding 5: each settled sentence is its own span, so only the new one fades in.
  it("breaks live text into the sentences that settle in one by one", () => {
    expect(sentences("Two are due. The third? Yes: Dana has it.")).toEqual(["Two are due. ", "The third? ", "Yes: ", "Dana has it."]);
    expect(sentences("Due at 1:30 on Friday.")).toEqual(["Due at 1:30 on Friday."]);
    expect(sentences("Line one\nline two.")).toEqual(["Line one\n", "line two."]);
    expect(sentences("")).toEqual([]);
    // A sentence already shown keeps its place when the next arrives, so it isn't drawn in again.
    expect(sentences("A. B.").slice(0, 1)).toEqual(sentences("A. B. C.").slice(0, 1));
  });

  // Review finding 2: a stream's chunks land once a frame, not once a chunk.
  it("gathers a frame's changes into one update, the latest of each winning", () => {
    const applied: Array<{ parts?: number; meter?: number }> = [];
    const frames: Array<() => void> = [];
    const batch = perFrame<{ parts?: number; meter?: number }>(
      (patch) => applied.push(patch),
      (run) => frames.push(run),
      () => {},
    );
    batch.push({ parts: 1 });
    batch.push({ meter: 5 });
    batch.push({ parts: 2 });
    expect(applied).toEqual([]);
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(applied).toEqual([{ parts: 2, meter: 5 }]);
    batch.push({ parts: 3 });
    expect(frames).toHaveLength(2);
    // The stream ended: what waits lands at once, and the frame it was waiting for does nothing.
    batch.flush();
    frames[1]();
    expect(applied).toEqual([{ parts: 2, meter: 5 }, { parts: 3 }]);
  });

  it("keeps Ask open when it follows a link", () => {
    expect(keepAsk("/rfps/r1/plan?section=3#owners", "c-1")).toBe("/rfps/r1/plan?section=3&ask=c-1#owners");
    expect(keepAsk("/today?ask=old", "c-2")).toBe("/today?ask=c-2");
  });

  it("says what Ask is doing in words", () => {
    expect(liveVerb([])).toBe("Reading your question");
    expect(liveVerb([tool("page_read", "input-available", { path: "/rfps/r1/plan" })])).toBe("Reading /rfps/r1/plan");
    expect(liveVerb([tool("library_search", "input-available", { query: "SOC 2" })])).toBe("Searching the library for “SOC 2”");
    expect(liveVerb([tool("file_read", "input-available", { file_id: "f1" })])).toBe("Reading a file in the package");
    expect(liveVerb([{ type: "step-start" }, { type: "text", text: "Two", state: "streaming" } as Part])).toBe("Writing the answer");
    expect(verb(tool("page_read", "output-available", { path: "/rfps/r1/plan" }, { ok: true, page: "Plan & assign" }) as unknown as ToolPart, true)).toBe("Read Plan & assign");
  });
});
