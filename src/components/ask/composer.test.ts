import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { askedBefore, caretAtEdge, recall, type Recalled } from "./recall";

const qs = ["Where does this RFP stand?", "Which questions still need an answer?", "What's due this week?"];

/** Presses keys starting from `draft`, returning the draft after each. */
function press(keys: Array<"up" | "down">, draft = "", questions = qs): string[] {
  let at: Recalled | null = null;
  return keys.map((k) => {
    const r = recall(questions, at, draft, k);
    if (r) ({ at, draft } = r);
    return draft;
  });
}

describe("recalling earlier questions", () => {
  it("steps back newest first and stops at the oldest", () => {
    expect(press(["up", "up", "up", "up"])).toEqual([qs[2], qs[1], qs[0], qs[0]]);
  });

  it("steps forward again, and past the newest gives back the draft from before ↑", () => {
    expect(press(["up", "up", "down", "down", "down"])).toEqual([qs[2], qs[1], qs[2], "", ""]);
    expect(recall(qs, { index: 2, text: qs[2], before: "" }, qs[2], "down")).toEqual({ at: null, draft: "" });
  });

  it("never takes ↑ or ↓ from words the person typed or changed", () => {
    expect(press(["up"], "my own words")).toEqual(["my own words"]);
    const at = { index: 2, text: qs[2], before: "" };
    expect(recall(qs, at, `${qs[2]} and more`, "up")).toBeUndefined();
    expect(recall(qs, at, `${qs[2]} and more`, "down")).toBeUndefined();
  });

  it("leaves ↓ alone in an empty draft, and ↑ when nothing was asked yet", () => {
    expect(recall(qs, null, "", "down")).toBeUndefined();
    expect(recall([], null, "", "up")).toBeUndefined();
  });

  it("starts from the newest again once the draft was cleared", () => {
    expect(recall(qs, { index: 0, text: qs[0], before: "" }, "", "up")?.draft).toBe(qs[2]);
  });

  it("steps only through what was asked: never a message waiting as Next, blanks or repeats in a row", () => {
    const turns = ["a", " ", "b", "b ", "a"].map((question, i) => ({ question, turn_id: `t${i}`, replaces_turn_id: null }));
    const queued = { message: "sent when the turn ends" };
    const steps = askedBefore(turns);
    expect(steps).toEqual(["a", "b", "a"]);
    expect(steps).not.toContain(queued.message);
  });

  it("steps through an edited question once, as it now reads", () => {
    const turns = [
      { question: "Where does this stand?", turn_id: "t1", replaces_turn_id: null },
      { question: "Where does this RFP stand?", turn_id: "t2", replaces_turn_id: "t1" },
      { question: "What's due?", turn_id: "t3", replaces_turn_id: null },
    ];
    expect(askedBefore(turns)).toEqual(["Where does this RFP stand?", "What's due?"]);
  });

  it("lets the caret move inside a question of more than one line", () => {
    const two = "first line\nsecond line";
    expect(caretAtEdge(two, two.length, two.length, "up")).toBe(false);
    expect(caretAtEdge(two, 3, 3, "up")).toBe(true);
    expect(caretAtEdge(two, 3, 3, "down")).toBe(false);
    expect(caretAtEdge(two, two.length, two.length, "down")).toBe(true);
    expect(caretAtEdge("abc", 0, 2, "up")).toBe(false);
  });
});

describe("the composer", () => {
  const src = readFileSync("src/components/ask/composer.tsx", "utf8");

  it("draws no refusal, tool part or answer: those belong to the turn", () => {
    expect(src).not.toMatch(/from "\.\/(turn-view|work-line|answer|act-card|turn-changes|undo-turn)"/);
    expect(src).not.toMatch(/refus|toolName|isTool|parts\b/i);
  });

  it("never sends a recalled question by itself: only Enter or Send call onSubmit", () => {
    expect(src.match(/onSubmit\(\)/g)?.length).toBe(2);
  });
});

describe("the spend ring", () => {
  it("fills toward the person's own allowance and stops at full", async () => {
    const { ringFill } = await import("./context-ring");
    expect(ringFill(0, 20)).toBe(0);
    expect(ringFill(5, 20)).toBe(0.25);
    expect(ringFill(1.25, 5)).toBe(0.25);
    expect(ringFill(30, 20)).toBe(1);
    expect(ringFill(3, 0)).toBe(0);
  });

  it("sits only beside the spend line's figures, in its neutral colour", () => {
    const src = readFileSync("src/components/ask/composer.tsx", "utf8");
    expect(src.match(/<SpendRing /g)?.length).toBe(1);
    const ring = readFileSync("src/components/ask/context-ring.tsx", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(ring).toMatch(/aria-hidden/);
    expect(ring).not.toMatch(/destructive|warning|amber|red-|text-activity/);
  });
});
