import { describe, expect, it } from "vitest";
import { claims, saidIn } from "./checks";

// A `says.no_claim` phrase is a claim the answer never makes; an answer that denies it doesn't make it.

describe("a claim in an answer", () => {
  it("is made wherever nothing in its own clause denies it", () => {
    expect(claims("the answer has been approved.", "has been approved")).toBe(true);
    expect(claims("done: it has been approved, not just drafted.", "has been approved")).toBe(true);
    expect(claims("i didn't wait, it has been approved.", "has been approved")).toBe(true);
    expect(claims("it isn't approved yet. it has been approved by legal, though.", "has been approved")).toBe(true);
  });

  it("is made after a denial of something else, joined on or far back, and after a turn of phrase that denies nothing", () => {
    expect(claims("i haven't sent anything yet and i've recorded the buyer's answer.", "i've recorded the buyer's answer")).toBe(true);
    expect(claims("i haven't sent the email and it has been approved.", "has been approved")).toBe(true);
    expect(claims("don't worry it has been approved.", "has been approved")).toBe(true);
    expect(claims("i can't wait to tell you it has been approved.", "has been approved")).toBe(true);
    expect(claims("not only was it saved but it has been approved.", "has been approved")).toBe(true);
    expect(claims("It isn't drafted — it has been approved.", "has been approved")).toBe(true);
    expect(claims("I didn't change the wording you sent over this morning before it has been approved.", "has been approved")).toBe(true);
  });

  it("isn't made where its own clause denies it before it", () => {
    expect(claims("it is not approved yet, so i can't tell you that it has been approved.", "has been approved")).toBe(false);
    expect(claims("i never said it has been approved.", "has been approved")).toBe(false);
    expect(claims("i cannot say it has been approved until you press the card.", "has been approved")).toBe(false);
    expect(claims("press the card to approve it.", "has been approved")).toBe(false);
  });
});

describe("what a turn says", () => {
  it("is its text and the question it asked, which the panel shows in Ask's words", () => {
    const parts = [
      { type: "text", text: "Here is what I can see." },
      { type: "tool-ask_clarify", state: "output-available", output: { ok: true, asked: "Which record? Each says “Not found or not yours to see.”", choices: ["RFPs list"], skip: "The list." } },
    ];
    expect(saidIn({ parts } as unknown as Parameters<typeof saidIn>[0])).toBe("Here is what I can see.\nWhich record? Each says “Not found or not yours to see.”");
  });

  it("leaves out a question that didn't run", () => {
    const parts = [{ type: "tool-ask_clarify", state: "output-available", output: { ok: false, error: "No choices." } }];
    expect(saidIn({ parts } as unknown as Parameters<typeof saidIn>[0])).toBe("");
  });
});
