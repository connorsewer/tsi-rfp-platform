import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import type { ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { MESSAGE, theirWords } from "@/lib/actions/wording";
import { askable } from "@/lib/agent/acts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { addedWordsOf, addedWordsOn, AT_END, headingLine, headingSaid, placeOptions, reviewFor, splitHeading, withWords } from "./answer-add-words";
import { headingLines } from "./added-words";
import { waitingOn } from "@/lib/changes/proposed";

/**
 * D-421. A writer's own words, from their message to Ask, added to an answer on Ask's card. The words are theirs alone,
 * land as their own paragraph, and the version waits for an expert's review.
 */

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const TURN = "turn-421";
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "ask", correlation_id: TURN, turn_id: TURN };
const maker: Principal = { ...nikki, via: "button", correlation_id: "press-1", turn_id: undefined };
const def = REGISTRY.answer_add_words as unknown as ActionDef;
const lookup = (name: string) => (REGISTRY as unknown as Record<string, ActionDef>)[name];

const ANSWER = "TSI begins work within 24 hours. [a1]\n\n# **Treatment as Accounts Age**\n\nTSI adjusts treatment by account age. [a2]\n\n# **Reporting**\n\nTSI reports monthly. [a3]";
const WORDS = "TSI will return accounts placed for collection after six years at no cost to the College.";
const SAID = `Please add this to the answer: ${WORDS}`;

function setup(said = SAID) {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-nikki", name: "Nikki Parker" }).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Oakland", issuer_name: "Oakland CC", lifecycle_state: "drafting" }).returning().get();
  const q = db
    .insert(S.requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "Describe your collection process.", normalized_requirement: "describe your collection process.", category: "other", kind: "question", source_label: "3.1" })
    .returning()
    .get();
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: ANSWER, status: "drafted", required_domain_reviews: ["service_and_solution"] }).run();
  const conversation = db.insert(S.ask_conversations).values({ person_id: "p-nikki", actor_id: "nikki.parker", scope: "rfp", rfp_id: rfp.rfp_id }).returning().get();
  db.insert(S.ask_turns).values({ turn_id: TURN, conversation_id: conversation.conversation_id, ordinal: 0, actor_id: "nikki.parker", tier: "fast" }).run();
  db.insert(S.ask_parts).values({ turn_id: TURN, role: "user", step: 0, ordinal: 0, part: { type: "text", text: said } }).run();
  const input = { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, words: WORDS };
  return { db, rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, input };
}

const versions = (db: ReturnType<typeof openDb>, requirement_id: string) =>
  db.select().from(S.response_items).where(eq(S.response_items.requirement_id, requirement_id)).all().sort((a, b) => a.version - b.version);

describe("where the words go", () => {
  it("offers the end of the answer and the end of each section before the last, by the answer's own headings", () => {
    expect(placeOptions(ANSWER).map((o) => o.label)).toEqual(["At the end of the answer", "At the end of “Treatment as Accounts Age”"]);
    expect(placeOptions("No headings here.").map((o) => o.value)).toEqual([AT_END]);
    // A line the page shows as words is no section (rich.ts headingOf).
    expect(placeOptions("Staff.\n# of FTEs: 40\n\n# **Reporting**\n\nMonthly.\n\n# **Close**\n\nDone.").map((o) => o.label)).toEqual(["At the end of the answer", "At the end of “Reporting”"]);
  });

  it("adds the words as their own paragraph, changing nothing else", () => {
    expect(withWords(ANSWER, WORDS, AT_END)).toBe(`${ANSWER}\n\n${WORDS}`);
    expect(withWords(ANSWER, WORDS, "section:0")).toBe(ANSWER.replace("account age. [a2]", `account age. [a2]\n\n${WORDS}`));
    // The last section ends where the answer does.
    expect(withWords(ANSWER, WORDS, "section:1")).toBe(`${ANSWER}\n\n${WORDS}`);
    expect(withWords(ANSWER.replace(/\n/g, "\r\n"), WORDS, AT_END)).toBe(`${ANSWER.replace(/\n/g, "\r\n")}\r\n\r\n${WORDS}`);
    expect(withWords(ANSWER, WORDS, "section:9")).toBeNull();
  });
});

describe("a short heading over the words (D-422)", () => {
  const SAMPLE = "Sample Reports\nSample reports are in Appendix A.";

  it("reads a short first line with no end mark, over more words, as the heading; a sentence stays a sentence", () => {
    expect(splitHeading(SAMPLE)).toEqual({ heading: "Sample Reports", body: "Sample reports are in Appendix A.", why: null });
    expect(splitHeading("## **Sample Reports**\nSee Appendix A.")).toMatchObject({ heading: "Sample Reports" });
    expect(splitHeading("TSI does not charge for customized reports.\nSee Appendix A.")).toMatchObject({ heading: null, body: "TSI does not charge for customized reports. See Appendix A." });
    expect(splitHeading("Sample Reports")).toMatchObject({ heading: null, body: "Sample Reports" });
    // A sentence wrapped by hand, and a line with no capital to start, stay sentences (D-425).
    expect(splitHeading("TSI does not charge any fee at all for the\ncustomized reports the College asks for.")).toMatchObject({ heading: null, why: null });
    expect(splitHeading("sample reports\nSee Appendix A.")).toMatchObject({ heading: null, why: "lower" });
    expect(splitHeading(`${"Supercalifragilistic ".repeat(4)}Reports\nSee Appendix A.`)).toMatchObject({ heading: null, why: "long" });
  });

  it("says on the card, from the box as it stands, what the press will make of the first line", () => {
    expect(headingSaid(SAMPLE)).toBe("“Sample Reports” goes in as their heading.");
    expect(headingSaid("Sample Reports.\nSee Appendix A.")).toBeNull();
    expect(headingSaid("")).toBeNull();
    expect(headingSaid("sample reports\nSee Appendix A.")).toBe("Start the heading with a capital letter to make it one.");
    expect(headingSaid(`${"Supercalifragilistic ".repeat(4)}Reports\nSee Appendix A.`)).toBe("Shorten the first line to 80 characters or fewer to make it a heading.");
    const wording = [{ name: "words", label: "Your words", kind: "words" as const, value: SAMPLE, theirs: true, heading: true as const }];
    expect(headingLines(wording, {})).toEqual(["“Sample Reports” goes in as their heading."]);
    expect(headingLines(wording, { words: "Sample reports are in Appendix A." })).toEqual([]);
    expect(headingLines(wording, { words: "Reports\nSee Appendix A." })).toEqual(["“Reports” goes in as their heading."]);
    expect(headingLines([{ ...wording[0], heading: undefined }], {})).toEqual([]);
  });

  it("writes the heading at the answer's own level, or a top heading when it has none, never bold", () => {
    expect(headingLine(ANSWER, "Sample Reports")).toBe("# Sample Reports");
    expect(headingLine("Intro.\n\n## Reporting\n\nMonthly.", "Sample Reports")).toBe("## Sample Reports");
    expect(headingLine("No headings here.", "Sample Reports")).toBe("# Sample Reports");
    expect(withWords(ANSWER, splitHeading(SAMPLE), AT_END)).toBe(`${ANSWER}\n\n# Sample Reports\n\nSample reports are in Appendix A.`);
    expect(withWords(ANSWER, splitHeading(SAMPLE), "section:0")).toBe(ANSWER.replace("account age. [a2]", "account age. [a2]\n\n# Sample Reports\n\nSample reports are in Appendix A."));
  });
});

describe("the words an expert has still to confirm", () => {
  it("are read back from the review line, so Answers marks them with who added them", () => {
    const review = reviewFor("Nikki Parker", WORDS);
    expect(addedWordsOf(["service_and_solution", review])).toEqual([{ by: "Nikki Parker", words: WORDS, review }]);
    expect(addedWordsOf([reviewFor("Nikki Parker", "a ".repeat(150))])[0].words.endsWith("…")).toBe(false);
  });
});

describe("the person's own words", () => {
  it("are their message's words, trimmed or with a typo fixed, never reworded", () => {
    expect(theirWords(WORDS, SAID)).toBe(true);
    expect(theirWords("TSI will return accounts placed for collection after six years at no cost to the Colege.", SAID.replace("College", "Colege"))).toBe(true);
    expect(theirWords("TSI commits to returning aged placements free of charge after six years.", SAID)).toBe(false);
    // In the message's order, and never a word dropped from the middle (Code review).
    expect(theirWords("TSI does offer 24/7 support.", "Please add: TSI does not offer 24/7 support.")).toBe(false);
    expect(theirWords("TSI does not offer 24/7 support.", "Please add: TSI does not offer 24/7 support.")).toBe(true);
    expect(theirWords("at no cost to the College TSI will return accounts", SAID)).toBe(false);
    expect(theirWords("Sample Reports\nSample reports are in Appendix A.", "Add a section with these words:\nSample Reports\nSample reports are in Appendix A.")).toBe(true);
  });
});

describe("Add these words on Ask's card", () => {
  it("is a confirm act only Ask's card takes, from the person's message alone, never filed by an outside agent", async () => {
    expect(def.class).toBe("confirm");
    expect(def.messageOnly).toBe(true);
    expect(askable(def)).toBe(false);
    const s = setup();
    expect(await mintCard(s.db, def, nikki, s.input, { source: "some-buyer-line" })).toMatchObject({ ok: false, code: "invalid_input" });
    const reworded = { ...s.input, words: "TSI commits to returning aged placements free of charge after six years." };
    expect(await mintCard(s.db, def, nikki, reworded, { source: MESSAGE })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("makes no card from a yes that holds no words", async () => {
    const s = setup("Yes, I confirm TSI agrees to that. Please update the answer.");
    expect(await mintCard(s.db, def, nikki, s.input, { source: MESSAGE })).toMatchObject({ ok: false, code: "invalid_input" });
  });

  it("adds the words where the person picks, as their edit via Ask, marked as theirs with no expert asked (D-540)", async () => {
    const s = setup();
    const made = await mintCard(s.db, def, nikki, s.input, { source: MESSAGE });
    expect(made).toMatchObject({ ok: true, says: "Add your words to 3.1, as version 2" });
    // The sentence is the app's: the words stay out of it.
    expect((made as { says: string }).says).not.toContain("six years");
    const r = await press(s.db, maker, { card_id: (made as { card_id: string }).card_id, decision: "accepted", edits: { place: "section:0" } }, lookup);
    expect(r).toMatchObject({ ok: true });
    const [, v2] = versions(s.db, s.requirement_id);
    expect(v2.response_text).toBe(ANSWER.replace("account age. [a2]", `account age. [a2]\n\n${WORDS}`));
    // No expert is asked on the words' account: the status and the reviews stay as they were.
    expect(v2.status).toBe("drafted");
    expect(v2.edited_by).toBe("nikki.parker");
    expect(v2.required_domain_reviews).toEqual(["service_and_solution"]);
    const edited = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.edited")).get()!;
    expect(edited.metadata).toMatchObject({ added_words: { by: "Nikki Parker", words: WORDS, heading: null }, via: "ask", wording: { source: MESSAGE } });
    expect(addedWordsOn(s.db, v2)).toEqual([{ by: "Nikki Parker", words: WORDS }]);
  });

  it("adds a short heading with the words, says so on the card, and the mark quotes the words alone (D-422)", async () => {
    const words = "Sample Reports\nSample reports are in Appendix A.";
    const s = setup(`Add a section for this:\n${words}`);
    const made = await mintCard(s.db, def, nikki, { ...s.input, words }, { source: MESSAGE });
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true });
    const r = await press(s.db, maker, { card_id: (made as { card_id: string }).card_id, decision: "accepted", edits: { place: AT_END } }, lookup);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true, message: expect.stringContaining("as version 2, with the heading “Sample Reports”.") });
    const [, v2] = versions(s.db, s.requirement_id);
    expect(v2.response_text).toBe(`${ANSWER}\n\n# Sample Reports\n\nSample reports are in Appendix A.`);
    expect(addedWordsOn(s.db, v2)).toEqual([{ by: "Nikki Parker", words: "Sample reports are in Appendix A." }]);
  });

  it("asks where the words go: nothing is picked for the person", async () => {
    const s = setup();
    const made = (await mintCard(s.db, def, nikki, s.input, { source: MESSAGE })) as { card_id: string };
    expect(await press(s.db, maker, { card_id: made.card_id, decision: "accepted" }, lookup)).toMatchObject({ ok: false });
    expect(versions(s.db, s.requirement_id)).toHaveLength(1);
  });

  it("says where the words go when the end of the answer is the only place, and asks nothing", async () => {
    const s = setup();
    s.db.update(S.response_items).set({ response_text: "TSI begins work within 24 hours. [a1]" }).run();
    const made = (await mintCard(s.db, def, nikki, s.input, { source: MESSAGE })) as { card_id: string };
    const r = await press(s.db, maker, { card_id: made.card_id, decision: "accepted" }, lookup);
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true });
    expect(versions(s.db, s.requirement_id)[1].response_text).toBe(`TSI begins work within 24 hours. [a1]\n\n${WORDS}`);
  });

  it("adds the words while a rewrite waits, which then shows as from the older version, to redo or reject (Nikki, #110)", async () => {
    const s = setup();
    s.db.insert(S.proposed_changes).values({ source: "chat", batch_id: "turn-0", rfp_id: s.rfp_id, target_type: "response_item", target_id: s.requirement_id, base_version: 1, base_text: ANSWER, current_version: 1, proposed_text: "Reworded.", reason: "Say we do not charge for reports.", decision: "pending", created_by: "nikki.parker" }).run();
    expect(waitingOn(s.db, s.requirement_id)).toMatchObject({ fresh: [expect.anything()], moved: [] });
    const made = await mintCard(s.db, def, nikki, s.input, { source: MESSAGE });
    expect(made).toMatchObject({ ok: true });
    expect(await press(s.db, maker, { card_id: (made as { card_id: string }).card_id, decision: "accepted", edits: { place: AT_END } }, lookup)).toMatchObject({ ok: true });
    expect(waitingOn(s.db, s.requirement_id)).toMatchObject({ fresh: [], moved: [{ from: 2 }] });
  });

  it("leaves a final answer and one with an expert question open", async () => {
    const final = setup();
    final.db.update(S.response_items).set({ status: "final" }).run();
    expect(await mintCard(final.db, def, nikki, final.input, { source: MESSAGE })).toMatchObject({ ok: false, message: "3.1 is final, so it stays as it is." });

    const asked = setup();
    asked.db.insert(S.sme_questions).values({ rfp_id: asked.rfp_id, requirement_id: asked.requirement_id, domain: "legal", subject: "Six-year return", body: "Can TSI return accounts after six years?", status: "awaiting_response" } as never).run();
    expect(await mintCard(asked.db, def, nikki, asked.input, { source: MESSAGE })).toMatchObject({ ok: false, message: expect.stringContaining("An expert question about 3.1 is still open") });
  });
});
