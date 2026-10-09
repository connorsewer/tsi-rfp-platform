import { describe, expect, it } from "vitest";
import { keepAsk } from "./answer";
import { settled } from "./turn-view";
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
