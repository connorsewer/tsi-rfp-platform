import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { definitions } from "@/lib/actions/registry";
import { actsInHistory, actsInSteps, findActs, FOUND_MAX, offeredTools, searchWords } from "./act-find";
import { actWay } from "./acts";

// D-214: act_find searches the acts the person may take, and what it found stays offered.

const acts = definitions().filter((d) => actWay(d) && d.describe);
const names = new Set(acts.map((d) => d.name));

describe("act_find", () => {
  it("finds every act by its own title, among the first it returns", () => {
    const missed = acts.filter((d) => !findActs(acts, d.title).some((f) => f.name === d.name)).map((d) => `${d.name} ("${d.title}")`);
    expect(missed).toEqual([]);
  });

  it("finds an act by a few words for the change, best first", () => {
    expect(findActs(acts, "assign a task")[0].name).toBe("plan_assign_task");
    expect(findActs(acts, "record the buyer's answer").map((d) => d.name)).toContain("buyer_answer_record");
    expect(findActs(acts, "mark section 5 ready").map((d) => d.name)).toContain("section_mark_ready");
    expect(findActs(acts, "approve").length).toBeLessThanOrEqual(FOUND_MAX);
  });

  it("finds nothing for words that don't say which act", () => {
    expect(findActs(acts, "please do it")).toEqual([]);
    expect(findActs(acts, "zzzz qqqq")).toEqual([]);
  });

  it("reads a word's forms as one", () => {
    expect(searchWords("approved approving approval")).toEqual(searchWords("approve approve approve"));
    expect(searchWords("tasks")).toEqual(searchWords("task"));
  });
});

describe("the acts a conversation keeps", () => {
  const history = [
    {
      id: "m1",
      role: "assistant",
      parts: [
        { type: "tool-act_find", toolCallId: "c1", state: "output-available", input: { query: "x" }, output: { ok: true, acts: [{ name: "plan_add_task" }, { name: "not_an_act" }], next: "" } },
        { type: "tool-section_mark_ready", toolCallId: "c2", state: "output-error", input: {}, errorText: "x" },
        { type: "tool-page_read", toolCallId: "c3", state: "output-available", input: {}, output: { ok: true } },
      ],
    },
  ] as unknown as UIMessage[];

  it("are the acts it called and found, and only acts the person may take", () => {
    expect([...actsInHistory(history, names)].sort()).toEqual(["plan_add_task", "section_mark_ready"]);
    expect([...actsInHistory(history, new Set(["plan_add_task"]))]).toEqual(["plan_add_task"]);
  });

  it("grow with what a turn's steps call and find", () => {
    const steps = [
      { content: [{ type: "tool-result", toolCallId: "c1", toolName: "act_find", input: {}, output: { ok: true, acts: [{ name: "buyer_answer_record" }], next: "" } }] },
      { content: [{ type: "tool-call", toolCallId: "c2", toolName: "draft_all", input: {} }] },
    ] as never;
    expect([...actsInSteps(steps, names)].sort()).toEqual(["buyer_answer_record", "draft_all"]);
  });

  it("offer every read, the page's acts and the conversation's, in the tools' own order", () => {
    const tools = { page_read: {}, act_find: {}, plan_add_task: {}, section_mark_ready: {}, draft_all: {}, buyer_answer_record: {} } as never;
    const these = new Set(["plan_add_task", "section_mark_ready", "draft_all", "buyer_answer_record"]);
    const offered = offeredTools(tools, these, "/rfps/R-1/plan", history)!;
    expect(offered([])).toEqual(["page_read", "act_find", "plan_add_task", "section_mark_ready"]);
    const found = [{ content: [{ type: "tool-result", toolCallId: "c1", toolName: "act_find", input: {}, output: { ok: true, acts: [{ name: "buyer_answer_record" }], next: "" } }] }] as never;
    expect(offered(found)).toEqual(["page_read", "act_find", "plan_add_task", "section_mark_ready", "buyer_answer_record"]);
    expect(offeredTools(tools, new Set(), "/today", [])).toBeNull();
  });
});
