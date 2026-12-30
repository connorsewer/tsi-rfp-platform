import { describe, expect, it } from "vitest";
import type { MySpend } from "@/lib/ask/spend";
import { endingWords, heard, needsYou, paragraphs, pausedWords, plainText, unsaid } from "./announce";
import type { Part, ShownTurn } from "./use-ask";

// What the panel's one live region says, and the words under a turn that ended.

const text = (t: string, state?: "streaming" | "done") => ({ type: "text", text: t, ...(state && { state }) }) as Part;
const tool = (name: string, output: Record<string, unknown>, input: Record<string, unknown> = {}) =>
  ({ type: `tool-${name}`, toolCallId: `c-${name}`, state: "output-available", input, output }) as unknown as Part;

const turn = (over: Partial<ShownTurn> = {}): ShownTurn => ({
  turn_id: "t-1",
  status: "running",
  note: null,
  started_at: "2026-10-09T15:00:00.000Z",
  finished_at: null,
  spent_usd: 0,
  replaces_turn_id: null,
  retries: 0,
  wrote: null,
  question: "Where does SGI stand?",
  context: { path: "/rfps/r-1/plan", title: "Plan & assign", rfp_id: "r-1" },
  parts: [],
  live: true,
  ...over,
});

const spend: MySpend = { since: "2026-10-05T05:00:00.000Z", resets_at: "2026-10-12T05:00:00.000Z", period: "week", this_week_usd: 20.4, allowance_usd: 20 };

describe("the live region's words", () => {
  it("reads markdown as words: no marks, no citation markers, links as their text", () => {
    expect(plainText("**Two** are due [see the plan](/rfps/r-1/plan) [[c:e-1]].\n- MFA\n- SSO")).toBe("Two are due see the plan . MFA; SSO");
  });

  it("holds the paragraph still being written, and counts a clarifying question as one more", () => {
    expect(paragraphs([text("Two are due.\n\nThe third is wai", "streaming")])).toEqual(["Two are due."]);
    expect(paragraphs([text("Two are due.\n\nThe third is waiting on Dana.", "done")])).toEqual(["Two are due.", "The third is waiting on Dana."]);
    expect(paragraphs([text("Which one?", "done"), tool("ask_clarify", { ok: true, asked: "The SGI renewal or the new bid?" })])).toEqual(["Which one?", "The SGI renewal or the new bid?"]);
  });

  it("says each finished paragraph, then how the turn ended", () => {
    const running = turn({ parts: [text("Two are due.\n\nThe thi", "streaming")] });
    expect(heard(running, spend, "America/Chicago")).toEqual(["Two are due."]);
    const done = turn({ status: "done", live: false, parts: [text("Two are due.\n\nThe third waits on Dana.")] });
    expect(heard(done, spend, "America/Chicago")).toEqual(["Two are due.", "The third waits on Dana.", "Done."]);
    const asked = turn({ status: "done", live: false, parts: [tool("ask_clarify", { ok: true, asked: "Which RFP?" })] });
    expect(heard(asked, spend, "America/Chicago")).toEqual(["Which RFP?", "Signet is waiting for your answer."]);
    const stopped = turn({ status: "stopped", live: false, parts: [text("Two are due.")] });
    expect(heard(stopped, spend, "America/Chicago")).toEqual(["Two are due.", "Stopped. Nothing after this point ran."]);
  });

  it("puts every ending into words", () => {
    const words = (over: Partial<ShownTurn>) => endingWords(turn({ live: false, ...over }), spend, "America/Chicago", new Date("2026-10-07T17:00:00Z"));
    expect(words({ status: "running" })).toBe(null);
    expect(words({ status: "done" })).toBe(null);
    expect(words({ status: "paused", note: "Paused at $0.50." })).toEqual({ says: "This turn has used $0.50. Keep going?" });
    expect(words({ status: "paused", note: "Paused at $1.50." })).toEqual({ says: "This turn has used $1.50. Keep going?" });
    // Keep going goes on to the next 12, so the sentence counts the steps rather than calling them the most a turn allows.
    expect(words({ status: "paused", note: "Paused after 24 steps." })).toEqual({ says: "Signet has taken 24 steps on this. Keep going?" });
    expect(words({ status: "paused", note: "Paused at $0.50. Continue?" })).toEqual({ says: "This turn has used $0.50. Keep going?" });
    expect(words({ status: "paused", note: "Paused after 12 steps. Continue?" })).toEqual({ says: "Signet has taken 12 steps on this. Keep going?" });
    expect(words({ status: "paused", note: "Step limit" })).toEqual({ says: "Signet paused here. Keep going?" });
    expect(words({ status: "over_allowance" })).toEqual({ says: "Signet is paused until Monday." });
    expect(words({ status: "interrupted" })).toEqual({ says: "Interrupted by an update." });
    expect(words({ status: "failed", note: "The model didn't answer", wrote: "nothing" })).toEqual({ says: "The model didn't answer. Nothing was changed." });
    expect(words({ status: "needs_you", note: "Pick who owns section 3" })).toEqual({ says: "Pick who owns section 3.", more: "It is on Plan & assign." });
  });

  it("says when a paused Ask comes back: tomorrow for a day's allowance, else the weekday", () => {
    const zone = "America/Chicago";
    const wed = new Date("2026-10-07T17:00:00Z");
    expect(pausedWords(spend, zone, wed)).toBe("Signet is paused until Monday.");
    // Sunday evening: Monday is tomorrow.
    expect(pausedWords(spend, zone, new Date("2026-10-11T23:00:00Z"))).toBe("Signet is paused until tomorrow.");
    expect(pausedWords({ resets_at: "2026-10-08T05:00:00.000Z", period: "day" }, zone, wed)).toBe("Signet is paused until tomorrow.");
    // Sunday 1 November 2026, 12:30 am, the long day of the fall change: Monday is still tomorrow.
    expect(pausedWords({ ...spend, resets_at: "2026-11-02T06:00:00.000Z" }, "America/Chicago", new Date("2026-11-01T05:30:00Z"))).toBe("Signet is paused until tomorrow.");
  });

  // A failed turn says only what is true of what it left, as the server read it.
  it("says what a failed turn left behind, and nothing until that is known", () => {
    const failed = (over: Partial<ShownTurn>) => endingWords(turn({ live: false, status: "failed", note: "The model didn't answer", ...over }), spend, "America/Chicago");
    expect(failed({ wrote: null })).toEqual({ says: "The model didn't answer." });
    expect(failed({ wrote: "undo" })).toEqual({ says: "The model didn't answer. What it did before it stopped stays; Undo this turn takes it back." });
    expect(failed({ wrote: "cards" })).toEqual({ says: "The model didn't answer. Its cards wait for you." });
    expect(failed({ wrote: "stays" })).toEqual({ says: "The model didn't answer. What it did before it stopped stays." });
    expect(failed({ wrote: "nothing", retries: 2 })).toEqual({ says: "The model didn't answer. Nothing was changed." });
    expect(failed({ wrote: "nothing", retries: 3 })).toEqual({ says: "The model didn't answer. Nothing was changed.", more: "Signet has tried this 3 times. Ask it again in your own words." });
    expect(heard(turn({ live: false, status: "failed", note: "Ask lost its connection", wrote: "undo", retries: 3 }), spend, "America/Chicago")).toEqual([
      "Ask lost its connection. What it did before it stopped stays; Undo this turn takes it back. Signet has tried this 3 times. Ask it again in your own words.",
    ]);
  });
});

// A card is heard as one more paragraph, and a turn that ends on one says nothing changes until it is pressed.
describe("a turn that made a card", () => {
  const card = (says: unknown) => tool("plan_add_task", { ok: true, card: { id: "card-1", says, undo: "none" }, waits: "The person presses the card to run it." });

  it("says the card's sentence, labelled or not, and how the turn ended", () => {
    expect(paragraphs([text("Here it is."), card('Add "Book the courier" to the plan, due Nov 18')])).toEqual(["Here it is.", 'A card for you: Add "Book the courier" to the plan, due Nov 18.']);
    expect(paragraphs([card({ untrusted: true, source: "buyer_file", text: 'Move "Form 7" to Exhibits.' })])).toEqual(['A card for you: Move "Form 7" to Exhibits.']);
    const done = turn({ status: "done", live: false, parts: [card("Set \"Internal review\" to Waived")] });
    expect(heard(done, spend, "America/Chicago")).toEqual(['A card for you: Set "Internal review" to Waived.', "Nothing changes until you press the card."]);
  });

  it("hears nothing from an act that was refused or one that ran", () => {
    expect(paragraphs([tool("plan_add_task", { ok: false, code: "not_allowed", error: "No." }), tool("section_mark_ready", { ok: true, did: "Mark a section ready for review", said: "3.3 is ready." })])).toEqual([]);
  });
});

// New words Ask proposed are heard as one more paragraph, and nothing changes until the person accepts them.
describe("a turn that proposed new words", () => {
  const proposed = tool("answer_revise", { ok: true, proposed: { change_id: "pc-1", label: "3.3" }, waits: "The person reads the proposed words." });

  it("says which answer's words wait, and that nothing changes until they are accepted", () => {
    expect(paragraphs([text("I proposed shorter words."), proposed])).toEqual(["I proposed shorter words.", "New words for 3.3 wait for you to read."]);
    expect(heard(turn({ status: "done", live: false, parts: [proposed] }), spend, "America/Chicago")).toEqual(["New words for 3.3 wait for you to read.", "Nothing changes until you accept the new words."]);
  });

  it("hears nothing from an answer it left alone", () => {
    expect(paragraphs([tool("answer_revise", { ok: true, left: { label: "3.3", why: "It is approved, so it stays as it is." } })])).toEqual([]);
  });
});

describe("a turn that needs the person", () => {
  it("says what it needs and sends them to the last page the turn linked or read", () => {
    const read = turn({ status: "needs_you", note: "Choose the owner.", parts: [tool("page_read", { ok: true, path: "/rfps/r-1/drafting", page: "Draft › Answers" })] });
    expect(needsYou(read)).toEqual({ says: "Choose the owner.", href: "/rfps/r-1/drafting", place: "Draft › Answers" });
    const opened = turn({ status: "needs_you", parts: [tool("page_open", { ok: true, path: "/rfps/r-1/review", page: "Review" }, { path: "/rfps/r-1/review" })] });
    expect(needsYou(opened)).toEqual({ says: "Signet needs you before it can go on.", href: "/rfps/r-1/review", place: "Review" });
  });

  it("falls back to the page the question was asked on, and never links off the app", () => {
    expect(needsYou(turn({ status: "needs_you" }))).toMatchObject({ href: "/rfps/r-1/plan", place: "Plan & assign" });
    const away = turn({ status: "needs_you", context: null, parts: [tool("page_read", { ok: true, path: "https://evil.example/x", page: "Elsewhere" })] });
    expect(needsYou(away).href).toBe(null);
    expect(endingWords(away, null, "America/Chicago")).toEqual({ says: "Signet needs you before it can go on.", more: undefined });
  });
});

// The saved turn can split its paragraphs differently from the stream it replaces.
describe("what the live region has said", () => {
  it("says each paragraph once, known by its words, however the saved turn splits them", () => {
    const said = new Map<string, number>();
    expect(unsaid(["Three answers are drafted."], said)).toEqual(["Three answers are drafted."]);
    // The stream had one more paragraph by the time the saved turn replaced it, now split in two.
    expect(unsaid(["Three answers are drafted.", "Two need a source.", "One is approved.", "Done."], said)).toEqual(["Two need a source.", "One is approved.", "Done."]);
    expect(unsaid(["Three answers are drafted.", "Two need a source.", "One is approved.", "Done."], said)).toEqual([]);
  });

  it("doesn't skip a paragraph when an earlier one is gone from the saved turn", () => {
    const said = new Map<string, number>();
    unsaid(["Reading the plan.", "Neil has four tasks."], said);
    expect(unsaid(["Neil has four tasks.", "Two are late.", "Done."], said)).toEqual(["Two are late.", "Done."]);
  });

  it("says the same words twice when the turn says them twice", () => {
    const said = new Map<string, number>();
    expect(unsaid(["Yes.", "Yes."], said)).toEqual(["Yes.", "Yes."]);
    expect(unsaid(["Yes.", "Yes.", "Yes."], said)).toEqual(["Yes."]);
  });
});
