import { describe, expect, it } from "vitest";
import { parseBlocks } from "@/lib/text/rich";
import { contentRetrievalAndResponseDraftTask } from "@/lib/ai-gateway/tasks/content-retrieval-and-response-draft";
import { partHeadings } from "./draft";
import { boldTitlesToHeadings, hasBoldTitles, withoutShortHeadings } from "./part-headings";

const C = "[3f80aaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa]";

describe("D-424 bold titles become headings", () => {
  it("turns two or more bold run-in titles into Heading 1 lines over their paragraphs", () => {
    const text = `**Experience and Capabilities.** TSI was founded in 1970. ${C}\n\n**Internal performance metrics and account resolution.** TSI monitors collector availability. ${C}`;
    const out = boldTitlesToHeadings(text);
    expect(out.made).toBe(2);
    expect(out.text).toBe(`# Experience and Capabilities\n\nTSI was founded in 1970. ${C}\n\n# Internal performance metrics and account resolution\n\nTSI monitors collector availability. ${C}`);
    expect(parseBlocks(out.text).map((b) => b.type)).toEqual(["heading", "p", "heading", "p"]);
  });

  it("reads a colon inside or after the bold, and a title on its own line", () => {
    const out = boldTitlesToHeadings("**Staffing:** TSI assigns a team.\n**Training**: Staff complete training.\n\n**Reporting**\nTSI sends reports monthly.");
    expect(out.made).toBe(3);
    expect(out.text).toBe("# Staffing\n\nTSI assigns a team.\n\n# Training\n\nStaff complete training.\n\n# Reporting\n\nTSI sends reports monthly.");
  });

  it("leaves one bold title alone: one is emphasis, not a set of parts", () => {
    const text = "**Yes.** TSI meets this requirement.\n\nTSI has done so since 2010.";
    expect(boldTitlesToHeadings(text)).toEqual({ text, made: 0 });
  });

  it("leaves bold that is not a title: no end mark, a long sentence, a bold word mid-line", () => {
    const text = "**TSI** assigns a dedicated team to the account.\n\n**This is a long bold sentence that keeps going past eight words.** More.\n\nTSI uses **secure** systems.";
    expect(boldTitlesToHeadings(text).made).toBe(0);
  });

  it("changes nothing when any title would not read back as a heading, so the answer is never half and half", () => {
    const text = "**billing support.** TSI bills online.\n\n**Reporting.** TSI reports monthly.";
    expect(boldTitlesToHeadings(text)).toEqual({ text, made: 0 });
  });

  it("never touches lists, tables or a bold line followed by a list", () => {
    const text = "- **Step one.** Intake.\n- **Step two.** Review.\n\n| **Client.** | Acme |\n\n**Services**\n- Collections\n\n**Hours**\n- Day";
    expect(boldTitlesToHeadings(text).made).toBe(0);
  });

  it("keeps a citation out of a heading", () => {
    const text = `**Experience ${C}.** TSI was founded in 1970.\n\n**Results.** TSI recovers more.`;
    expect(boldTitlesToHeadings(text).made).toBe(0);
  });

  it("says when text holds a bold title", () => {
    expect(hasBoldTitles("**Scope.** TSI does this.")).toBe(true);
    expect(hasBoldTitles("# Scope\n\nTSI does this.")).toBe(false);
  });
});

describe("D-424 which answers get headings", () => {
  const narrative = { response_type: "narrative", character_limit: null, answer_slot: null };
  const plain = { note: false, summary: false, destination: undefined };

  it("gives headings to a written answer that prints in the proposal", () => {
    expect(partHeadings(narrative, plain)).toBe(true);
    expect(partHeadings(narrative, { ...plain, destination: "word" })).toBe(true);
  });

  it("never to a matrix note, a summary or letter, a set form, a limit, a cell or a portal", () => {
    expect(partHeadings(narrative, { ...plain, note: true })).toBe(false);
    expect(partHeadings(narrative, { ...plain, summary: true })).toBe(false);
    expect(partHeadings({ ...narrative, response_type: "yes_no" }, plain)).toBe(false);
    expect(partHeadings({ ...narrative, response_type: "portal_text" }, plain)).toBe(false);
    expect(partHeadings({ ...narrative, character_limit: 2000 }, plain)).toBe(false);
    expect(partHeadings({ ...narrative, answer_slot: { sheet: "Q", cell: "C4" } }, plain)).toBe(false);
    expect(partHeadings(narrative, { ...plain, destination: "spreadsheet" })).toBe(false);
    expect(partHeadings(narrative, { ...plain, destination: "portal" })).toBe(false);
  });

  it("tells the drafter only when it applies", () => {
    const input = { requirement_id: "r", requirement_text: "Describe A and B.", parent_context: null, retrieved_sources: [], format_constraints: null, drafting_rule: [] };
    expect(contentRetrievalAndResponseDraftTask.buildPrompt({ ...input, part_headings: true }).user).toContain('"part_headings": true');
    expect(contentRetrievalAndResponseDraftTask.buildPrompt(input).user).not.toContain("part_headings");
    expect(contentRetrievalAndResponseDraftTask.buildPrompt(input).system).toContain("Never open a paragraph with a bold phrase as its title.");
  });
});

describe("D-651 a table the RFP gives no template for", () => {
  const input = { requirement_id: "r", requirement_text: "List your staffing by role and month.", parent_context: null, retrieved_sources: [], format_constraints: null, drafting_rule: [] };
  const told = (over: object) => contentRetrievalAndResponseDraftTask.buildPrompt({ ...input, ...over }).system.includes("asks for the same facts about each of several things");
  it("is for an answer that prints as a section, never for a cell, a field, a limit or the buyer's own table", () => {
    expect(told({ part_headings: true })).toBe(true);
    expect(told({})).toBe(false);
    expect(told({ part_headings: true, table_to_fill: { grows: false, asked_in: [] } })).toBe(false);
  });
});

describe("D-514 a short answer has no headings", () => {
  it("drops the model's headings from an answer under 600 characters and keeps its paragraphs", () => {
    const text = `# Company Name\n\nTSI's legal name is Transworld Systems Inc. ${C}\n\n# Headquarters\n\nTSI is headquartered in Fort Washington, Pennsylvania. ${C}`;
    const out = withoutShortHeadings(text);
    expect(out.dropped).toBe(2);
    expect(out.text).toBe(`TSI's legal name is Transworld Systems Inc. ${C}\n\nTSI is headquartered in Fort Washington, Pennsylvania. ${C}`);
  });

  it("keeps the headings of a long answer", () => {
    const body = "TSI assigns a dedicated team that works the account every day. ".repeat(12);
    const text = `# Staffing\n\n${body}\n\n# Reporting\n\n${body}`;
    expect(withoutShortHeadings(text)).toEqual({ text, dropped: 0 });
  });

  it("tells the drafter to open with a lead-in and to keep headings out of short answers", () => {
    const { system } = contentRetrievalAndResponseDraftTask.buildPrompt({ requirement_id: "r", requirement_text: "q", retrieved_sources: [], format_constraints: {}, drafting_rule: [] } as never);
    expect(system).toContain("Open with a lead-in sentence");
    expect(system).toContain("Put no heading in a short answer");
    expect(system).toContain("the parts after the lead-in each still take their own heading");
    expect(system).toContain("Never name a trade name, former company name");
    expect(system).toContain("[To confirm: the price for this bid]");
  });
});
