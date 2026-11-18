import { CircleX, FileText, PencilLine, Search, SquareDashed } from "lucide-react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { stepIcon, stepPage, Steps, verb, type ToolPart } from "./work-line";

const tool = (name: string, output: Record<string, unknown> | undefined, state: ToolPart["state"] = "output-available"): ToolPart => ({ type: `tool-${name}`, toolCallId: name, state, input: {}, output });

describe("the steps timeline", () => {
  it("gives each kind of step its icon", () => {
    expect(stepIcon(tool("page_read", { ok: true, page: "Plan & assign", path: "/rfps/r1/plan" }))).toBe(FileText);
    expect(stepIcon(tool("library_search", { ok: true }))).toBe(Search);
    expect(stepIcon(tool("task_add", { ok: true, did: "task_add" }))).toBe(PencilLine);
    expect(stepIcon(tool("owner_assign", { ok: true, card: { id: "c1" } }))).toBe(SquareDashed);
    expect(stepIcon(tool("task_add", { ok: false, code: "not_allowed", error: "Only the owner can add tasks here." }))).toBe(CircleX);
    expect(stepIcon(tool("page_read", undefined, "output-error"))).toBe(CircleX);
  });

  it("names a refused step in a few words, never by the app's refusal sentence", () => {
    const refused = tool("task_add", { ok: false, code: "not_allowed", error: "Only the owner can add tasks here." });
    expect(verb(refused, true)).toBe("Tried to make a change");
    const failed: ToolPart = { ...tool("page_read", undefined, "output-error"), errorText: "Database connection refused." };
    const shown = renderToStaticMarkup(createElement(NuqsTestingAdapter, null, createElement(Steps, { tools: [refused, failed] })));
    expect(shown).toContain("Tried to make a change");
    expect(shown).not.toContain("Only the owner can add tasks here.");
    expect(shown).not.toContain("Database connection refused.");
  });

  it("offers Go to it only for a page it read, as an app link", () => {
    expect(stepPage(tool("page_read", { ok: true, page: "Plan & assign", path: "/rfps/r1/plan" }))).toBe("/rfps/r1/plan");
    expect(stepPage(tool("page_read", { ok: true, page: "Away", path: "https://example.com" }))).toBeNull();
    expect(stepPage(tool("page_read", { ok: false }))).toBeNull();
    expect(stepPage(tool("app_search", { ok: true, path: "/rfps" }))).toBeNull();
  });
});
