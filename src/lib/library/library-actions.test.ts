import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { contextInput, runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { contentHash } from "@/lib/text/hash";
import { beforeApprove } from "./before-approve";
import { entryPage } from "./entry-page";
import { ENTRY_CHOICES, entryChoiceSpec } from "./trust-decision";
import { trustLead } from "./trust-lead";

/**
 * The Library's always-human decisions on Ask's card. A trust decision on an entry, from its page or the
 * review queue, an entry retired as replaced by a newer one, and two compared entries settled. Ask makes each card from the
 * records alone; only the person's press brings the choice and their words, recorded as theirs via Ask.
 */

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const joana: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "ask", correlation_id: "ask.joana.neal.t1" };
/** Joana at her own card: the press route gives each press its own correlation id. */
const maker: Principal = { ...joana, via: "button", correlation_id: "press-1" };
const atButton: Principal = { ...joana, via: "button", correlation_id: "b-1" };

const def = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;
const DECIDE = def("library_entry_decide_trust");
const REVIEW = def("library_review_record");
const REPLACE = def("library_entry_replace");
const PAIR = def("library_pair_resolve");

const POLICY = "Describe your information security policy.";
const ENTRIES = [
  { id: "ci-policy", title: POLICY, body: "TSI keeps a written information security policy, reviewed every year.", trust: "review_needed" },
  { id: "ci-policy-2", title: "Information security policy", body: "TSI keeps a written security policy, reviewed by the CISO every year.", trust: "review_needed" },
  { id: "ci-new", title: "Security policy and standards", body: "TSI's security policy follows ISO 27002 and is reviewed every year.", trust: "approved_trusted" },
  // An import nobody has reviewed: its title is the document's words, and it claims a certification TSI can't.
  { id: "ci-hitrust", title: "Certifications held", body: "TSI is HITRUST certified.", trust: "imported_unreviewed" },
  { id: "ci-old", title: "Old security policy", body: "TSI's policy from 2019.", trust: "archived" },
] as const;

function setup() {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joana", name: "Joana Neal" },
      { person_id: "p-xena", name: "Xena Ruiz" },
    ])
    .run();
  db.insert(S.content_items)
    .values(
      ENTRIES.map((e) => ({
        content_item_id: e.id,
        title: e.title,
        content_type: "narrative" as const,
        content_text_or_reference: e.body,
        content_hash: contentHash(e.title, e.body),
        trust_status: e.trust,
        origin: "rfp_library",
        domain_tags: ["information_security"],
      })),
    )
    .run();
  const entry = (id: string) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;
  const events = (type: (typeof S.workflow_events.$inferSelect)["event_type"]) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).all();
  const card = (id: string) => db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()!;
  return { db, entry, events, card };
}

/** An expert's verdict through a review link, waiting on a decision (D-071): the entry's sheet offers it as a suggestion. */
function verdict(db: Db, content_item_id: string) {
  db.insert(S.review_requests)
    .values({
      token_hash: `hash-${content_item_id}`,
      target_type: "content_item",
      target_id: content_item_id,
      version: 1,
      reviewer_person_id: "p-xena",
      requested_by: "joana.neal",
      expires_at: "2026-12-01T00:00:00.000Z",
      status: "completed",
      completed_at: "2026-10-01T00:00:00.000Z",
      action: "approve_with_conditions",
      reason: "Fine for US clients.",
      conditions: "US clients only.",
    })
    .run();
}

async function minted(db: Db, d: ActionDef, input: Record<string, unknown>) {
  const r = await mintCard(db, d, joana, input);
  if (!r.ok) throw new Error(r.message);
  return r.card_id;
}

/** The act as the registry has it, telling the test what the press sent it. */
function spying(d: ActionDef) {
  const sent: Array<Record<string, unknown>> = [];
  const spy = { ...d, run: (i: Record<string, unknown>, ctx: Parameters<ActionDef["run"]>[1]) => (sent.push(i), d.run(i, ctx)) } as ActionDef;
  return { sent, lookup: (name: string) => (name === d.name ? spy : (REGISTRY[name as keyof typeof REGISTRY] as unknown as ActionDef)) };
}

const shapeOf = (d: ActionDef) => Object.keys((contextInput(d) as z.ZodObject).shape).sort();

describe("new words for an entry: Save, or Save and approve (library_entry_edit, library_entry_edit_approve)", () => {
  const EDIT = def("library_entry_edit");
  const EDIT_APPROVE = def("library_entry_edit_approve");
  const words = (content_item_id: string) => ({ content_item_id, body: "TSI reviews its security policy twice a year." });

  it("each card says its own act, and only an approved entry is saved and approved in one step", async () => {
    const { db } = setup();
    expect(await EDIT.preview!(words("ci-policy"), { db, principal: joana })).toMatchObject({ says: 'Save new words for "Describe your information security policy." as version 2' });
    expect(await EDIT.preview!(words("ci-new"), { db, principal: joana })).toMatchObject({
      says: 'Save new words for "Security policy and standards" as version 2, and send it back to review until someone approves the new words',
    });
    expect(await EDIT_APPROVE.preview!(words("ci-new"), { db, principal: joana })).toMatchObject({ says: 'Save and approve new words for "Security policy and standards" as version 2, as worded on this card' });
    expect(await EDIT_APPROVE.preview!(words("ci-policy"), { db, principal: joana })).toMatchObject({ ok: false, message: "Only an approved entry can be saved and approved in one step." });
  });
});

describe("a trust decision on Ask's always-human card (library_entry_decide_trust, library_review_record)", () => {
  it("asks the form's own fields in its order and words, and Ask's tool takes only the entry", () => {
    for (const d of [DECIDE, REVIEW]) {
      expect(d.form).toBe("trust");
      expect(d.person?.map((f) => [f.name, f.kind ?? "words", !!f.required, f.when ?? null])).toEqual([
        ["choice", "choice", true, null],
        ["conditions", "words", true, { field: "choice", is: ["approve_conditions"] }],
        ["note", "words", false, null],
      ]);
      expect(d.person?.[0].options).toEqual(ENTRY_CHOICES.map((c) => ({ value: c, label: entryChoiceSpec(c).label, hint: entryChoiceSpec(c).hint })));
      expect(shapeOf(d)).toEqual(["content_item_id"]);
    }
  });

  it("draws the card from the entry alone: what pressing does, the entry's standing and the checks the page shows", async () => {
    const { db } = setup();
    const drawn = await DECIDE.preview!({ content_item_id: "ci-policy" }, { db, principal: joana });
    expect(drawn).toEqual({
      says: `Record a trust decision on "${POLICY}" under your name`,
      versions: { "content_items:ci-policy": expect.any(String) },
      form: { checks: { flags: [], numbers: "never", notes: [], blocking: false }, suggested: null },
    });
    // The review queue draws the same form for an entry waiting in it.
    expect(await REVIEW.preview!({ content_item_id: "ci-policy" }, { db, principal: joana })).toEqual(drawn);
    // An unreviewed import's title is the document's words, and its checks ask for a note to approve it.
    const imported = await DECIDE.preview!({ content_item_id: "ci-hitrust" }, { db, principal: joana });
    expect(imported).toMatchObject({ says: `Record a trust decision on "Certifications held" under your name`, from: "library_import", form: { checks: { blocking: true, flags: [{ verdict: "blocked" }] } } });
  });

  it("marks the expert's verdict the entry's page suggests, without picking it or its words, and only there", async () => {
    const { db } = setup();
    const before = (await DECIDE.preview!({ content_item_id: "ci-policy" }, { db, principal: joana })) as { versions: Record<string, string> };
    verdict(db, "ci-policy");
    const drawn = await DECIDE.preview!({ content_item_id: "ci-policy" }, { db, principal: joana });
    expect(drawn).toMatchObject({ offers: { choice: { suggested: "approve_conditions" } }, form: { suggested: { choice: "approve_conditions", from: "Xena Ruiz" } } });
    expect(JSON.stringify(drawn)).not.toContain("US clients only");
    // A verdict arriving after the card was drawn makes it stale.
    expect((drawn as { versions: Record<string, string> }).versions).not.toEqual(before.versions);
    // Drawn as the entry's page draws its sheet's lead.
    const page = entryPage(db, "ci-policy")!;
    const lead = trustLead(db, "ci-policy", page.verdict);
    expect((drawn as { form: unknown }).form).toEqual({ checks: lead.checks, suggested: { choice: lead.suggested!.choice, from: lead.suggested!.from } });
    expect(lead.checks).toEqual(beforeApprove(db, "ci-policy"));
    // The review queue's card shows no verdict, as its page doesn't.
    expect(await REVIEW.preview!({ content_item_id: "ci-policy" }, { db, principal: joana })).toMatchObject({ form: { suggested: null } });
    expect(await REVIEW.preview!({ content_item_id: "ci-policy" }, { db, principal: joana })).not.toHaveProperty("offers");
  });

  it("refuses an entry that's gone, and the review queue an entry not waiting on a decision", async () => {
    const { db } = setup();
    for (const d of [DECIDE, REVIEW]) expect(await d.preview!({ content_item_id: "ci-gone" }, { db, principal: joana })).toMatchObject({ ok: false, message: "No such library item." });
    for (const id of ["ci-new", "ci-old"]) expect(await REVIEW.preview!({ content_item_id: id }, { db, principal: joana })).toMatchObject({ ok: false, message: "That entry is not in this queue any more." });
    // The entry's own page decides any entry, a retired one included.
    expect(await DECIDE.preview!({ content_item_id: "ci-old" }, { db, principal: joana })).toMatchObject({ says: `Record a trust decision on "Old security policy" under your name` });
  });

  it("is made with the person's fields empty, and refuses one Ask named", async () => {
    const { db, card } = setup();
    verdict(db, "ci-policy");
    const refused = await mintCard(db, DECIDE, joana, { content_item_id: "ci-policy", choice: "approve_conditions", note: "the rationale is: Xena said so" });
    expect(refused).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^choice, note are the person's to fill on the card/) });
    const id = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    expect(card(id).action_input).toEqual({ content_item_id: "ci-policy" });
    const view = (await cardViews(db, joana, [joana.correlation_id]))[id];
    // A library entry is on no RFP; the card records as the person reading it.
    expect(view.form).toEqual({ kind: "trust", props: { checks: beforeApprove(db, "ci-policy"), suggested: { choice: "approve_conditions", from: "Xena Ruiz" } }, rfp_id: null, actor_id: joana.actor_id });
    expect(view.person?.map((f) => [f.name, f.suggested])).toEqual([
      ["choice", "approve_conditions"],
      ["conditions", null],
      ["note", null],
    ]);
  });

  it("records the person's decision and words as theirs via Ask, on the card's turn", async () => {
    const { db, entry, events } = setup();
    const id = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    const r = await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "approve_trusted", note: "Checked against the current policy." } });
    expect(r).toMatchObject({ ok: true, message: "Approved as trusted" });
    expect(entry("ci-policy")).toMatchObject({ trust_status: "approved_trusted", approver_id: "joana.neal" });
    const [changed] = events("content.trust_status_changed");
    expect(changed).toMatchObject({ actor_id: "joana.neal", reason: "Checked against the current policy.", metadata: { via: "ask", turn_id: joana.correlation_id, rationale_from: "typed" } });
    expect(events("proposed_change.accepted")[0].metadata).toMatchObject({ rationale_from: "typed" });
  });

  it("records from the review queue's card as from its page", async () => {
    const { db, entry, events } = setup();
    const id = await minted(db, REVIEW, { content_item_id: "ci-hitrust" });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "reject", note: "TSI holds no HITRUST certification." } })).toMatchObject({ ok: true, message: "Rejected." });
    expect(entry("ci-hitrust").trust_status).toBe("rejected");
    expect(events("content.trust_status_changed")[0].metadata).toMatchObject({ via: "ask", turn_id: joana.correlation_id, rationale_from: "typed" });
  });

  it("refuses a press with no decision, or one the form does not offer, and runs nothing", async () => {
    const { db, entry, events } = setup();
    const id = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    expect(await press(db, maker, { card_id: id, decision: "accepted" })).toMatchObject({ ok: false, code: "invalid_input", message: `Nothing was recorded: nothing is picked for "Decision". Choose one and press again.` });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "superseded", note: "x" } })).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/does not offer that change/) });
    // A field that isn't the person's stays as Ask's card made it.
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { content_item_id: "ci-new", choice: "reference_only" } })).toMatchObject({ ok: false, message: expect.stringMatching(/does not offer that change/) });
    expect(entry("ci-policy").trust_status).toBe("review_needed");
    expect(events("content.trust_status_changed")).toEqual([]);
  });

  it("asks the conditions only for an approval with conditions, and needs them then", async () => {
    const { db, entry } = setup();
    const { sent, lookup } = spying(DECIDE);
    const id = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "approve_conditions", note: "Fine in the US." } }, lookup)).toMatchObject({
      ok: false,
      message: `Nothing was recorded: the card's field "Conditions" is empty. Fill it in and press again.`,
    });
    expect(sent).toEqual([]);
    // Typed, then another choice picked: what was typed isn't asked now, so it isn't sent.
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "reference_only", conditions: "US clients only." } }, lookup)).toMatchObject({ ok: true, message: "Marked reference only" });
    expect(sent).toEqual([{ content_item_id: "ci-policy", choice: "reference_only" }]);
    const again = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    expect(await press(db, maker, { card_id: again, decision: "accepted", edits: { choice: "approve_conditions", conditions: "US clients only." } }, lookup)).toMatchObject({ ok: true, message: "Approved with conditions" });
    expect(sent[1]).toEqual({ content_item_id: "ci-policy", choice: "approve_conditions", conditions: "US clients only." });
    expect(entry("ci-policy").trust_status).toBe("approved_with_conditions");
  });

  it("leaves the note to the run, as the page does: needed for the choice or over the checks, and the card waits", async () => {
    const { db, card } = setup();
    const id = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "approve_trusted" } })).toMatchObject({ ok: false, message: "Approve as trusted needs a note. Writers can use it as is. Say why it can be trusted." });
    expect(card(id).decision).toBe("pending");
    const flagged = await minted(db, DECIDE, { content_item_id: "ci-hitrust" });
    expect(await press(db, maker, { card_id: flagged, decision: "accepted", edits: { choice: "approve_conditions", conditions: "Never in healthcare." } })).toMatchObject({ ok: false, message: expect.stringMatching(/^This entry makes a claim that is blocked/) });
    // Nothing the person's words need here: no rationale to say where it came from.
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "reference_only" } })).toMatchObject({ ok: true });
  });

  it("is stale once the entry moved after the card was made", async () => {
    const { db } = setup();
    const id = await minted(db, DECIDE, { content_item_id: "ci-policy" });
    expect(await runAction(DECIDE, atButton, { content_item_id: "ci-policy", choice: "reference_only" }, { db })).toMatchObject({ ok: true });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { choice: "approve_trusted", note: "x" } })).toMatchObject({ ok: false, code: "moved_on" });
  });
});

describe("an entry retired as replaced by a newer one on Ask's always-human card (library_entry_replace)", () => {
  it("takes the two entries, and leaves why to the person", () => {
    expect(REPLACE.person).toEqual([{ name: "note", label: "Why (saved with your name)" }]);
    expect(shapeOf(REPLACE)).toEqual(["content_item_id", "replacement_id"]);
  });

  it("names both entries, and refuses what the sheet would not offer", async () => {
    const { db } = setup();
    const ctx = { db, principal: joana };
    expect(await REPLACE.preview!({ content_item_id: "ci-policy", replacement_id: "ci-new" }, ctx)).toEqual({
      says: `Retire "${POLICY}" as replaced by "Security policy and standards" under your name`,
      versions: { "content_items:ci-policy": expect.any(String), "content_items:ci-new": expect.any(String) },
    });
    expect(await REPLACE.preview!({ content_item_id: "ci-hitrust", replacement_id: "ci-new" }, ctx)).toMatchObject({ from: "library_import" });
    expect(await REPLACE.preview!({ content_item_id: "ci-policy", replacement_id: "ci-policy" }, ctx)).toMatchObject({ ok: false, message: "Choose a different entry: an entry cannot replace itself." });
    expect(await REPLACE.preview!({ content_item_id: "ci-gone", replacement_id: "ci-new" }, ctx)).toMatchObject({ ok: false, message: "No such library item." });
    expect(await REPLACE.preview!({ content_item_id: "ci-old", replacement_id: "ci-new" }, ctx)).toMatchObject({ ok: false, message: "This entry is already retired. Open it to change its trust status." });
    expect(await REPLACE.preview!({ content_item_id: "ci-policy", replacement_id: "ci-old" }, ctx)).toMatchObject({ ok: false, message: "That entry is retired itself. Choose one in use." });
  });

  it("is made without why, and records the person's own words as theirs via Ask", async () => {
    const { db, entry, events } = setup();
    expect(await mintCard(db, REPLACE, joana, { content_item_id: "ci-policy", replacement_id: "ci-new", note: "Newer." })).toMatchObject({ ok: false, message: expect.stringMatching(/^note is the person's to fill/) });
    const id = await minted(db, REPLACE, { content_item_id: "ci-policy", replacement_id: "ci-new" });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "The CISO rewrote it." } })).toMatchObject({ ok: true, message: "Marked replaced" });
    expect(entry("ci-policy")).toMatchObject({ trust_status: "superseded", metadata: { replaced_by: { id: "ci-new", by: "joana.neal" } } });
    expect(events("content.trust_status_changed")[0]).toMatchObject({ reason: `Replaced by “Security policy and standards”. The CISO rewrote it.`, metadata: { via: "ask", turn_id: joana.correlation_id, rationale_from: "typed" } });
  });

  it("runs without why, as the sheet does, and then names no reason", async () => {
    const { db, events } = setup();
    const id = await minted(db, REPLACE, { content_item_id: "ci-policy", replacement_id: "ci-new" });
    expect(await press(db, maker, { card_id: id, decision: "accepted" })).toMatchObject({ ok: true });
    expect(events("content.trust_status_changed")[0].metadata).toMatchObject({ via: "ask" });
    expect(events("content.trust_status_changed")[0].metadata).not.toHaveProperty("rationale_from");
  });
});

describe("two compared entries settled on Ask's always-human card (library_pair_resolve)", () => {
  const pair = { a: "ci-policy", b: "ci-policy-2", base_version: null };

  it("takes the two entries and the version, and leaves how to resolve them to the person", () => {
    expect(PAIR.person?.map((f) => [f.name, f.kind ?? "words", !!f.required, f.when ?? null])).toEqual([
      ["act", "choice", true, null],
      ["merged_text", "words", true, { field: "act", is: ["merge"] }],
    ]);
    expect(shapeOf(PAIR)).toEqual(["a", "b", "base_version"]);
  });

  it("names both entries, offers each way by them in the compare page's words, and picks none", async () => {
    const { db } = setup();
    const drawn = await PAIR.preview!(pair, { db, principal: joana });
    expect(drawn).toEqual({
      says: `Decide "${POLICY}" and "Information security policy": keep one, keep both or merge them`,
      versions: { "content_items:ci-policy": expect.any(String), "content_items:ci-policy-2": expect.any(String) },
      offers: {
        act: {
          options: [
            { value: "keep_a", label: `Keep "${POLICY}"`, hint: `Retires "Information security policy" as replaced by it.` },
            { value: "keep_b", label: `Keep "Information security policy"`, hint: `Retires "${POLICY}" as replaced by it.` },
            { value: "keep_both", label: "Keep both", hint: "Stops the library check from pairing them. Nothing is deleted." },
            { value: "merge", label: "Write a merged version", hint: `Writes version 2 of "${POLICY}" and retires "Information security policy" as replaced by it.` },
          ],
        },
      },
    });
    const approved = await PAIR.preview!({ ...pair, a: "ci-new" }, { db, principal: joana });
    expect(approved).toMatchObject({
      offers: {
        act: {
          options: expect.arrayContaining([
            { value: "merge", label: "Write a merged version", hint: `Writes version 2 of "Security policy and standards", which goes back to review since the approval covered the old words, and retires "Information security policy" as replaced by it.` },
          ]),
        },
      },
    });
  });

  it("refuses a pair it cannot compare, or one already settled by a retirement", async () => {
    const { db } = setup();
    const ctx = { db, principal: joana };
    expect(await PAIR.preview!({ ...pair, b: "ci-policy" }, ctx)).toMatchObject({ ok: false, message: "Those two entries cannot be compared." });
    expect(await PAIR.preview!({ ...pair, b: "ci-gone" }, ctx)).toMatchObject({ ok: false, message: "Those two entries cannot be compared." });
    expect(await PAIR.preview!({ ...pair, b: "ci-old" }, ctx)).toMatchObject({ ok: false, message: "One of these entries is already retired. Open it to change its trust status." });
  });

  it("is made without the person's pick, and refuses a press without one or with one it does not offer", async () => {
    const { db, entry } = setup();
    expect(await mintCard(db, PAIR, joana, { ...pair, act: "keep_a" })).toMatchObject({ ok: false, message: expect.stringMatching(/^act is the person's to fill/) });
    const id = await minted(db, PAIR, pair);
    expect(await press(db, maker, { card_id: id, decision: "accepted" })).toMatchObject({ ok: false, message: `Nothing was recorded: nothing is picked for "How to resolve them". Choose one and press again.` });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { act: "delete_b" } })).toMatchObject({ ok: false, message: expect.stringMatching(/does not offer that change/) });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { act: "merge" } })).toMatchObject({ ok: false, message: `Nothing was recorded: the card's field "Merged answer" is empty. Fill it in and press again.` });
    expect([entry("ci-policy").trust_status, entry("ci-policy-2").trust_status]).toEqual(["review_needed", "review_needed"]);
  });

  it("keeps one as the person picked, via Ask, and sends merged words only for a merge", async () => {
    const { db, entry, events } = setup();
    const { sent, lookup } = spying(PAIR);
    const id = await minted(db, PAIR, pair);
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { act: "keep_b", merged_text: "Words typed before switching." } }, lookup)).toMatchObject({ ok: true, message: `Kept “Information security policy”; the other is marked replaced by it.` });
    expect(sent).toEqual([{ ...pair, act: "keep_b" }]);
    expect(entry("ci-policy").trust_status).toBe("superseded");
    const [retired] = events("content.trust_status_changed");
    expect(retired.metadata).toMatchObject({ via: "ask", turn_id: joana.correlation_id });
    // A pick is the person's choice, never a reason.
    expect(retired.metadata).not.toHaveProperty("rationale_from");
  });

  it("merges the person's own words into the first entry, and retires the other", async () => {
    const { db, entry, events } = setup();
    const id = await minted(db, PAIR, pair);
    const merged = "TSI keeps a written information security policy, reviewed by the CISO every year.";
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { act: "merge", merged_text: merged } })).toMatchObject({ ok: true, message: `Merged into “${POLICY.replace(/\.$/, "")}” as version 2. The other is marked replaced by it.` });
    expect(entry("ci-policy")).toMatchObject({ version: 2, content_text_or_reference: merged });
    expect(entry("ci-policy-2").trust_status).toBe("superseded");
    expect(events("content.edited")[0].metadata).toMatchObject({ via: "ask", turn_id: joana.correlation_id, rationale_from: "typed" });
  });

  it("is stale once either entry moved after the card was made", async () => {
    const { db } = setup();
    const id = await minted(db, PAIR, pair);
    expect(await runAction(REVIEW, atButton, { content_item_id: "ci-policy-2", choice: "reference_only" }, { db })).toMatchObject({ ok: true });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { act: "keep_a" } })).toMatchObject({ ok: false, code: "moved_on" });
  });
});
