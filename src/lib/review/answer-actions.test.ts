import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { actWay } from "@/lib/ask/acts";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { CHECKS_KIND } from "@/lib/draft/check-answer";

// An answer's acts on Answers and Today, defined once for the buttons and for Ask.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANA = { person_id: "p-joana", actor_id: "joana.neal", role: "writer" } as const;
const atButton: Principal = { ...JOANA, via: "button", correlation_id: "b-1" };
const asAsk: Principal = { ...JOANA, via: "ask", correlation_id: "turn-7", turn_id: "turn-7" };
const act = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

/** The checks a version starts are only queued here. */
const gateway = {
  generate: async () => {
    throw new Error("not in this test");
  },
  judge: async () => {
    throw new Error("not in this test");
  },
} as unknown as AiGateway;

/** 4.2 with two versions: Neil's first words, then a revision. */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "p-joana", name: "Joana Neal" }).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Name three references.", normalized_requirement: "name three references.", category: "other", kind: "question", source_label: "4.2" }).returning().get();
  for (const [version, text] of [
    [1, "Acme, Globex and Initech."],
    [2, "Acme Insurance, Globex Mutual and Initech Re."],
  ] as const)
    db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version, response_text: text, status: "drafted" }).run();
  return { db, rfp_id, requirement_id: q.requirement_id };
}

const versions = (s: ReturnType<typeof setup>) => s.db.select({ version: S.response_items.version, text: S.response_items.response_text, status: S.response_items.status }).from(S.response_items).all();

describe("an answer's acts", () => {
  it("sort as the note sorted them: restore runs, send back goes on a card, approve on the always-human card, edit and write are the person's", () => {
    expect(actWay(act("answer_restore"))).toBe("runs");
    expect(actWay(act("answer_send_back"))).toBe("card");
    // The person presses the approval themselves, on Ask's always-human card.
    expect(actWay(act("answer_approve"))).toBe("confirm");
    for (const name of ["answer_edit", "answer_write"] as const) expect(actWay(act(name)), name).toBeNull();
  });

  it("bring an earlier version's words back as the next version, checked and charged to whoever pressed", async () => {
    const s = setup();
    expect(await runAction(act("answer_restore"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 1 }, { db: s.db, gateway })).toEqual({ ok: true, message: "Version 1 restored as version 3. Checking it now." });
    expect(versions(s).at(-1)).toMatchObject({ version: 3, text: "Acme, Globex and Initech." });
    expect(s.db.select().from(S.jobs).where(eq(S.jobs.kind, CHECKS_KIND)).all().map((j) => j.payload)).toEqual([{ response_item_id: expect.any(String), spend_owner: "joana.neal", via: "button" }]);
  });

  it("refuse to bring back the newest version, or words the newest already has", async () => {
    const s = setup();
    const restore = act("answer_restore");
    expect(await runAction(restore, asAsk, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2 }, { db: s.db, gateway })).toMatchObject({ ok: false, message: "Version 2 is already the newest of 4.2." });
    s.db.update(S.response_items).set({ response_text: "Acme, Globex and Initech." }).where(eq(S.response_items.version, 2)).run();
    expect(await restore.preview!({ rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 1 }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "Version 2 of 4.2 already has version 1's words." });
    expect(versions(s)).toHaveLength(2);
  });

  // The version the button or the card read, or the newest for null; one saved since refuses as stale.
  it("send back only the version the person read, with their reason, and refuse one a newer version replaced", async () => {
    const s = setup();
    const back = act("answer_send_back");
    const input = { rfp_id: s.rfp_id, requirement_id: s.requirement_id, reason: "Name the carriers' lines of business." };
    expect(await runAction(back, atButton, { ...input, version: 1 }, { db: s.db })).toMatchObject({ ok: false, message: "Version 2 of 4.2 was saved since. Read it first." });
    expect(await back.preview!({ ...input, version: null }, { db: s.db, principal: asAsk })).toMatchObject({ says: "Send 4.2 back to drafting: “Name the carriers' lines of business.”" });
    const card = (await back.preview!({ ...input, version: 2 }, { db: s.db, principal: asAsk })) as { versions: Record<string, string> };
    expect(await runAction(back, atButton, { ...input, version: 2 }, { db: s.db })).toEqual({ ok: true, message: "Sent back to drafting." });
    const event = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.sent_back")).get()!;
    expect(event).toMatchObject({ actor_id: "joana.neal", reason: "Name the carriers' lines of business." });
    // The card a press would read has moved on.
    const now = await back.preview!({ ...input, version: null }, { db: s.db, principal: asAsk });
    expect("versions" in now ? now.versions : null).not.toEqual(card.versions);
  });

  it("refuse a send back with no reason, in words the drafter's page shows", async () => {
    const s = setup();
    expect(await runAction(act("answer_send_back"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, reason: "  " }, { db: s.db })).toMatchObject({ ok: false, message: expect.stringContaining("Say what is missing first; the drafter reads it.") });
  });

  it("save a person's own words as the next version, or as version 1, and check them", async () => {
    const s = setup();
    expect(await runAction(act("answer_edit"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, response_text: "Acme, Globex and Initech, all carriers." }, { db: s.db, gateway })).toEqual({
      ok: true,
      message: "Saved 4.2 as version 3. Checking the new words now.",
    });
    const q = s.db.insert(S.requirements).values({ rfp_id: s.rfp_id, ordinal: 1, requirement_text: "Give your fees.", normalized_requirement: "give your fees.", category: "pricing", kind: "question", source_label: "4.3" }).returning().get();
    expect(await runAction(act("answer_write"), atButton, { rfp_id: s.rfp_id, requirement_id: q.requirement_id, response_text: "Contingency, 18%." }, { db: s.db, gateway })).toEqual({ ok: true, message: "Saved 4.3 as version 1. Checking it now." });
    // The checks after each are charged to whoever saved the words.
    expect(s.db.select().from(S.jobs).where(eq(S.jobs.kind, CHECKS_KIND)).all().map((j) => j.payload)).toEqual([
      { response_item_id: expect.any(String), spend_owner: "joana.neal", via: "button" },
      { response_item_id: expect.any(String), spend_owner: "joana.neal", via: "button" },
    ]);
  });

  it("refuse in a sentence an answer a button showed that is gone since", async () => {
    const s = setup();
    // What the page's button hands over when its answer no longer exists (review/actions.ts versionAt).
    const gone = { rfp_id: s.rfp_id, requirement_id: "", version: null };
    for (const [name, more] of [
      ["answer_send_back", { reason: "Name the carriers." }],
      ["answer_approve", { override_reason: null }],
      ["answer_restore", {}],
      ["answer_edit", { response_text: "New words." }],
    ] as const) {
      expect(await runAction(act(name), atButton, { ...gone, ...more }, { db: s.db, gateway }), name).toMatchObject({ ok: false, message: expect.stringContaining("That question is not on this RFP.") });
    }
  });
});

describe("approving a version on Ask's always-human card (WO-ask step 3, 2b)", () => {
  /** Joana at her own card: the press route gives each press its own correlation id. */
  const maker: Principal = { ...JOANA, via: "button", correlation_id: "press-1" };
  const approve = act("answer_approve");
  const at = (s: ReturnType<typeof setup>, version = 2) => ({ rfp_id: s.rfp_id, requirement_id: s.requirement_id, version });
  const item = (s: ReturnType<typeof setup>, version: number) => s.db.select().from(S.response_items).where(eq(S.response_items.version, version)).get()!;
  /** The checks finished on that version, as `runGovernance` records it. */
  const checked = (s: ReturnType<typeof setup>, version = 2) =>
    recordEvent(s.db, { correlation_id: "t", rfp_id: s.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance.runGovernance", related_object_type: "response_item", related_object_id: item(s, version).response_item_id });
  const flagged = (s: ReturnType<typeof setup>, verdict: S.GovernanceFlag["verdict"], claim_text = "Initech Re is our client.") =>
    s.db.update(S.response_items).set({ governance_flags: [{ kind: "citation_check", verdict, claim_text, detail: "No source says so." }] }).where(eq(S.response_items.response_item_id, item(s, 2).response_item_id)).run();
  const minted = async (s: ReturnType<typeof setup>) => {
    const r = await mintCard(s.db, approve, asAsk, at(s));
    if (!r.ok) throw new Error(r.message);
    return r.card_id;
  };
  const approvedEvents = (s: ReturnType<typeof setup>) => s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.approved")).all();

  it("is drawn from the version alone, and asks why it can ship only while a contradicted claim stands on its words", async () => {
    const s = setup();
    checked(s);
    const drawn = await approve.preview!(at(s), { db: s.db, principal: asAsk });
    expect(drawn).toMatchObject({ says: "Approve version 2 of 4.2 under your name", offers: { override_reason: { asked: false } } });
    expect(Object.keys("versions" in drawn ? drawn.versions : {}).sort()).toEqual([`requirements:${s.requirement_id}`, `response_items:${item(s, 2).response_item_id}`]);
    flagged(s, "red");
    expect(await approve.preview!(at(s), { db: s.db, principal: asAsk })).toMatchObject({
      says: "Approve version 2 of 4.2 over 1 flag, under your name",
      shows: { contradicted: ["Initech Re is our client."] },
      offers: { override_reason: { asked: true } },
    });
  });

  it("refuses whatever Approve refuses, in the words Approve refuses with", async () => {
    const s = setup();
    const cases: [string | RegExp, () => void, Record<string, unknown>][] = [
      ["4.2 has no version 9.", () => {}, at(s, 9)],
      [/^Signet drafted version 2 on .+, after version 1 was opened\. Read version 2 first, then try again\.$/, () => checked(s, 1), at(s, 1)],
    ];
    for (const [message, arrange, input] of cases) {
      arrange();
      const said = typeof message === "string" ? message : expect.stringMatching(message);
      expect(await approve.preview!(input, { db: s.db, principal: asAsk }), String(message)).toMatchObject({ ok: false, code: "invalid_input", message: said });
      expect(await runAction(approve, atButton, { ...input, override_reason: null }, { db: s.db }), String(message)).toMatchObject({ ok: false, message: said });
    }
    s.db.delete(S.jobs).run();
    checked(s);
    flagged(s, "green");
    expect(await runAction(approve, atButton, { ...at(s), override_reason: null }, { db: s.db })).toEqual({ ok: true, message: "Approved version 2." });
    expect(await approve.preview!(at(s), { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "This version is already approved." });
  });

  it("is made with the reason empty, and refuses a reason Ask writes", async () => {
    const s = setup();
    checked(s);
    flagged(s, "red");
    expect(await mintCard(s.db, approve, asAsk, { ...at(s), override_reason: "The client confirmed it." })).toMatchObject({ ok: false, message: expect.stringMatching(/is the person's to fill on the card/) });
    const id = await minted(s);
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()?.action_input).toEqual(at(s));
    const view = (await cardViews(s.db, asAsk, [asAsk.turn_id!]))[id];
    expect(view.person?.map((f) => [f.name, f.label, f.kind, f.required])).toEqual([["override_reason", "Why this can go to the buyer as written", "words", false]]);
  });

  it("records the approval over a contradicted claim as the person's, via Ask, with their reason", async () => {
    const s = setup();
    checked(s);
    flagged(s, "red");
    const id = await minted(s);
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { override_reason: "Initech Re confirmed it in writing." } })).toMatchObject({ ok: true, message: "Approved version 2." });
    expect(item(s, 2)).toMatchObject({ status: "approved", owner_approved_by: "joana.neal" });
    expect(approvedEvents(s)).toEqual([
      expect.objectContaining({
        actor_id: "joana.neal",
        reason: "Initech Re confirmed it in writing.",
        metadata: expect.objectContaining({ override_reason: "Initech Re confirmed it in writing.", via: "ask", turn_id: asAsk.turn_id, rationale_from: "typed" }),
      }),
    ]);
  });

  it("sends no reason where none is asked, and goes stale once a new version is saved", async () => {
    const s = setup();
    checked(s);
    const id = await minted(s);
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { override_reason: "Not asked." } })).toMatchObject({ ok: true });
    expect(approvedEvents(s)[0].metadata).toMatchObject({ override_reason: null, via: "ask" });
    expect(approvedEvents(s)[0].metadata).not.toHaveProperty("rationale_from");

    const later = setup();
    checked(later);
    const card = await minted(later);
    later.db.insert(S.response_items).values({ rfp_id: later.rfp_id, requirement_id: later.requirement_id, version: 3, response_text: "Acme, Globex and Initech Re.", status: "drafted" }).run();
    expect(await press(later.db, maker, { card_id: card, decision: "accepted", edits: {} })).toMatchObject({ ok: false, code: "moved_on" });
    expect(approvedEvents(later)).toEqual([]);
  });
  it("approve words the checks have not read, and record that on the approval (D-560)", async () => {
    const s = setup();
    expect(await approve.preview!(at(s), { db: s.db, principal: asAsk })).toMatchObject({
      says: "Approve version 2 of 4.2 under your name. The checks have not read this version, and the approval records that",
      shows: { checks_read: false },
    });
    expect(await runAction(approve, atButton, { ...at(s), override_reason: null }, { db: s.db })).toEqual({
      ok: true,
      message: "Approved version 2. The checks had not read this version.",
    });
    const event = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.approved")).get()!;
    expect(event.metadata).toMatchObject({ checks_read: false });
    // The Activity entry says it too.
    expect(event.reason).toBe("The checks had not read this version.");
    // The way back stays: Send back takes the approval back.
    expect(await runAction(act("answer_send_back"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, reason: "Read it again." }, { db: s.db })).toMatchObject({ ok: true });
  });

  it("approve while the checks are still reading, and say so", async () => {
    const s = setup();
    s.db.insert(S.jobs).values({ kind: CHECKS_KIND, rfp_id: s.rfp_id, correlation_id: "c", payload: { response_item_id: item(s, 2).response_item_id } }).run();
    expect(await runAction(act("answer_approve"), atButton, { ...at(s), override_reason: null }, { db: s.db })).toEqual({
      ok: true,
      message: "Approved version 2. The checks had not read this version.",
    });
  });

  it("approve a blocked claim the checks have not read, recording it as the person's (D-632)", async () => {
    const s = setup();
    s.db.update(S.response_items).set({ response_text: "We are HITRUST certified." }).where(eq(S.response_items.response_item_id, item(s, 2).response_item_id)).run();
    expect(await approve.preview!(at(s), { db: s.db, principal: asAsk })).toMatchObject({ shows: { contradicted: ["HITRUST certified"] }, offers: { override_reason: { asked: true } } });
    expect(await runAction(act("answer_approve"), atButton, { ...at(s), override_reason: null }, { db: s.db })).toMatchObject({ ok: true });
    const event = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.approved")).get()!;
    expect(event.metadata).toMatchObject({ overridden_flags: ["HITRUST certified"], override_reason: "No reason given." });
  });
});
