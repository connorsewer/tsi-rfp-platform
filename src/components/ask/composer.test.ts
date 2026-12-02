import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { askedBefore, caretAtEdge, composerKey, recall, type Recalled } from "./recall";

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
  it("never sends a recalled question by itself: ↑ and ↓ only fill the draft, and only Enter sends", () => {
    expect(composerKey("ArrowUp", false)).toBe("recall");
    expect(composerKey("ArrowDown", true)).toBe("recall");
    for (const key of ["ArrowUp", "ArrowDown", "Tab", "Escape", "a", " "]) expect(composerKey(key, true)).not.toBe("send");
    expect(composerKey("Enter", false)).toBe("send");
    expect(composerKey("Tab", true)).toBe("ghost");
    expect(composerKey("Tab", false)).toBeNull();
    expect(Object.keys(recall(qs, null, "", "up") ?? {}).sort()).toEqual(["at", "draft"]);
  });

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

describe("the spend ring", () => {
  it("fills toward the person's own allowance and stops at full", async () => {
    const { ringFill } = await import("./context-ring");
    expect(ringFill(0, 20)).toBe(0);
    expect(ringFill(5, 20)).toBe(0.25);
    expect(ringFill(1.25, 5)).toBe(0.25);
    expect(ringFill(30, 20)).toBe(1);
    expect(ringFill(3, 0)).toBe(0);
  });

  it("is hidden from a screen reader and draws in the line's own colour at every fill, never a warning", async () => {
    const { SpendRing } = await import("./context-ring");
    for (const used of [0, 10, 19, 20, 40]) {
      const ring = renderToStaticMarkup(createElement(SpendRing, { used, allowance: 20 }));
      expect(ring).toMatch(/^<svg aria-hidden="true"/);
      expect(ring).not.toMatch(/class="(?!shrink-0")|stroke="(?!currentColor")/);
    }
  });
});

describe("the ghost next move in the box", () => {
  const ghost = "Who could own this RFP?";
  const box = async (over: { draft?: string; running?: boolean; editing?: boolean; ghost?: string | null } = {}) => {
    const { Composer } = await import("./composer");
    const none = () => {};
    return renderToStaticMarkup(
      createElement(Composer, {
        full: false, column: "", page: "Harbor", viewer: false, running: false, error: null, busy: false, spend: null, last: null,
        draft: "", onDraft: none, queued: null, onUnqueue: none, attached: {}, onDetach: none, pins: [], pinNote: null, onUnpin: none,
        files: [], fileNote: null, canAttach: false, onAttach: none, onRemoveFile: none, waiting: false, editing: false, editKeepsChanges: false,
        onStopEditing: none, inputRef: { current: null }, onSubmit: none, onStop: none, questions: [], ghost, onGhost: none,
        people: null, onMention: none, workflows: null, onWorkflow: none, ...over,
      }),
    );
  };

  it("shows in an empty, idle box, told to a screen reader with Tab, and never as the draft itself", async () => {
    const html = await box();
    const said = html.match(/<span id="([^"]+)" class="sr-only">Suggestion: Who could own this RFP\?, Tab to use it<\/span>/);
    expect(said).not.toBeNull();
    expect(html).toContain(`aria-describedby="${said![1]}"`);
    // The box itself stays empty: Enter sends the draft, and the ghost is not in it.
    expect(html).toMatch(/<textarea[^>]*placeholder=""[^>]*><\/textarea>/);
    expect(html).not.toMatch(/aria-live="(polite|assertive)"[^>]*>[^<]*Suggestion/);
  });

  it("is gone while the person types, while a turn runs and while a question is edited", async () => {
    for (const over of [{ draft: "W" }, { running: true }, { editing: true }, { ghost: null }]) {
      const html = await box(over);
      expect(html, JSON.stringify(over)).not.toContain(ghost);
      expect(html, JSON.stringify(over)).not.toContain("aria-describedby");
    }
  });
});
