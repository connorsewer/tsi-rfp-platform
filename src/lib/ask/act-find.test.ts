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
    const found = (query: string) => findActs(acts, query).map((d) => d.name);
    expect(found("assign a task")[0]).toBe("plan_assign_task");
    expect(found("record the buyer's answer")).toContain("buyer_answer_record");
    expect(found("mark section 5 ready")).toContain("section_mark_ready");
    // Words a person uses for changes made on another page than the one they're on.
    expect(found("make this requirement a gate")).toContain("gate_add");
    expect(found("change the gate's category")).toContain("gate_set_category");
    expect(found("add a task to the plan")).toContain("plan_add_task");
    expect(found("ask an expert a question")).toContain("sme_question_draft");
    expect(found("assign an owner to these rows")).toContain("owner_assign_rows");
    expect(found("close the RFP")).toContain("rfp_close");
    expect(found("approve").length).toBeLessThanOrEqual(FOUND_MAX);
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

  it("offer a table's keep once ask_show draws one, and not for a table it didn't draw (D-217)", () => {
    const drew = (ok: boolean) => [{ content: [{ type: "tool-result", toolCallId: "s1", toolName: "ask_show", input: {}, output: { ok } }] }] as never;
    expect([...actsInSteps(drew(true), names)]).toEqual(["insights_keep_table"]);
    expect([...actsInSteps(drew(false), names)]).toEqual([]);
    const earlier = [{ id: "m2", role: "assistant", parts: [{ type: "tool-ask_show", toolCallId: "s1", state: "output-available", input: {}, output: { ok: true } }] }] as unknown as UIMessage[];
    expect([...actsInHistory(earlier, names)]).toEqual(["insights_keep_table"]);
    expect([...actsInHistory(earlier, new Set(["plan_add_task"]))]).toEqual([]);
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
