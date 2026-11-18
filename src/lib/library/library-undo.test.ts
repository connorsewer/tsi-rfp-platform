import { recordEvent } from "@/lib/domain/events";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, TOKEN_KEYS, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { shownLabel } from "@/lib/activity/undid";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { reverserOf } from "@/lib/actions/reversers";
import { contentHash } from "@/lib/text/hash";

// WO-ask slice B: what Undo this turn does with the Library's acts. The CASES in ask/undo.test.ts show
// each reverse puts every row back; these show when one stays, and fork 1: a Save that sent an
// approved entry back to review takes the approval back with its words, and only then.

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer" } as const;
const NEIL: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "button", correlation_id: "b-1" };
const atButton: Principal = { ...JOANNA, via: "button", correlation_id: "undo-1" };

const TITLE = "Describe your information security policy.";
const WORDS = "TSI keeps a written information security policy, reviewed every year.";

function setup(trust: "review_needed" | "approved_trusted" = "review_needed") {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joanna", name: "Joanna Neal" },
      { person_id: "p-neil", name: "Neil Brooks" },
      { person_id: "p-xena", name: "Xena Ruiz", email: "xena@example.com" },
    ])
    .run();
  db.insert(S.content_items)
    .values({
      content_item_id: "ci-policy",
      title: "Describe your information security policy.",
      content_type: "narrative",
      content_text_or_reference: WORDS,
      content_hash: contentHash(TITLE, WORDS),
      trust_status: trust,
      origin: "rfp_library",
      domain_tags: ["information_security"],
    })
    .run();
  const base: Principal = { ...JOANNA, via: "ask", correlation_id: "ask.joanna.neal" };
  const opened = openConversation(db, base, { scope: "library", title: "Library" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Tidy the policy entry." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { db, turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } as Principal };
}

const run = async (db: Db, name: keyof typeof REGISTRY, principal: Principal, input: unknown) => {
  const result = await runAction(REGISTRY[name] as unknown as ActionDef, principal, input, { db });
  expect(result, name).toMatchObject({ ok: true });
  return result;
};

const entry = (db: Db) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, "ci-policy")).get()!;
const ledger = (db: Db) => db.select().from(S.verification_ledger).where(eq(S.verification_ledger.content_item_id, "ci-policy")).all();
const events = (db: Db) => db.select().from(S.workflow_events).all();

const save = { content_item_id: "ci-policy", title: "Describe your security policy.", body: "TSI keeps a written security policy, reviewed every year by the CISO.", note: null, base_version: 1 };

/**
 * One case per kind of event the Library's runs write: Ask's change, then Neil's on the same field by
 * hand, and the sentence that says why Ask's stays.
 */
const CHANGED: Array<{ name: keyof typeof REGISTRY; ask: Record<string, unknown>; neil: [keyof typeof REGISTRY, Record<string, unknown>]; why: string }> = [
  { name: "library_entry_set_owner", ask: { content_item_id: "ci-policy", owner_id: "p-joanna", reason: null }, neil: ["library_entry_set_owner", { content_item_id: "ci-policy", owner_id: "p-neil", reason: null }], why: "Who owns" },
  { name: "library_entry_set_tags", ask: { content_item_id: "ci-policy", field: "topic", values: ["finance"] }, neil: ["library_entry_set_tags", { content_item_id: "ci-policy", field: "topic", values: ["compliance"] }], why: "The topics of" },
  { name: "library_entry_set_type", ask: { content_item_id: "ci-policy", content_type: "policy_or_control" }, neil: ["library_entry_set_type", { content_item_id: "ci-policy", content_type: "atomic_answer" }], why: "The type of" },
  { name: "library_entry_set_recheck", ask: { content_item_id: "ci-policy", date: "2027-01-15", cadence: null }, neil: ["library_entry_set_recheck", { content_item_id: "ci-policy", date: "2027-03-01", cadence: null }], why: "The next recheck date of" },
  { name: "library_entry_set_recheck", ask: { content_item_id: "ci-policy", date: null, cadence: "quarterly" }, neil: ["library_entry_set_recheck", { content_item_id: "ci-policy", date: null, cadence: "annual" }], why: "How often it rechecks" },
  { name: "library_entry_set_restricted", ask: { content_item_id: "ci-policy", restricted: true, reasons: ["client_contacts"] }, neil: ["library_entry_set_restricted", { content_item_id: "ci-policy", restricted: false, reasons: null }], why: "Whether it is restricted," },
  { name: "library_entry_edit", ask: save, neil: ["library_entry_edit", { ...save, body: "Neil's words.", base_version: 2 }], why: "has a newer version since" },
];

describe("Undo this turn on the Library (slice B, H1)", () => {
  for (const c of CHANGED) {
    it(`${c.name}: leaves Ask's change when ${c.why.toLowerCase()} the entry moved on since, and says so`, async () => {
      const s = setup();
      await run(s.db, c.name, s.asAsk, c.ask);
      await run(s.db, c.neil[0], NEIL, c.neil[1]);
      const before = entry(s.db);
      const log = events(s.db).length;
      const undone = undoTurn(s.db, atButton, s.turn_id);
      expect(undone).toMatchObject({ ok: false, code: "moved_on", reversed: [], kept: [{ why: expect.stringContaining(c.why) }] });
      expect(entry(s.db)).toEqual(before);
      expect(events(s.db)).toHaveLength(log);
    });
  }

  it("takes back only a Save on the entry's page: an edit without the Save's mark is a card's, and stays", () => {
    const e = { event_type: "content.edited", metadata: { version: 2 } } as never;
    expect(reverserOf(e)).toBeUndefined();
    expect(reverserOf({ event_type: "content.edited", metadata: { version: 2, entry_save: { title: "x" } } } as never)).toBeDefined();
  });

  it("names each change by the entry, as the Library does", async () => {
    const s = setup();
    await run(s.db, "library_entry_set_owner", s.asAsk, { content_item_id: "ci-policy", owner_id: "p-neil", reason: null });
    await run(s.db, "library_entry_set_restricted", s.asAsk, { content_item_id: "ci-policy", restricted: true, reasons: ["client_contacts"] });
    await run(s.db, "library_entry_edit", s.asAsk, save);
    expect(undoTurn(s.db, atButton, s.turn_id)).toMatchObject({
      ok: true,
      reversed: ["Saved version 2 of “Describe your information security policy.”", "Marked “Describe your information security policy.” restricted", "Set the owner of “Describe your information security policy.”"],
      kept: [],
    });
  });
});

describe("a Save that sent an approved entry back to review (fork 1)", () => {
  it("puts the approval back with the words it covered, as Joanna's own reversing record, and Activity says so", async () => {
    const s = setup("approved_trusted");
    await run(s.db, "library_entry_edit", s.asAsk, save);
    expect(entry(s.db)).toMatchObject({ trust_status: "review_needed", version: 2 });
    const demotion = events(s.db).find((e) => e.event_type === "content.trust_status_changed")!;

    expect(undoTurn(s.db, atButton, s.turn_id)).toMatchObject({ ok: true, reversed: ["Saved version 2 of “Describe your information security policy.”"], kept: [] });

    // The words the approval covered, byte for byte, at the version it covered.
    const back = entry(s.db);
    expect(back).toMatchObject({ trust_status: "approved_trusted", version: 3, title: TITLE, content_text_or_reference: WORDS, content_hash: contentHash(TITLE, WORDS) });
    // History only grows: the import's words, the Save's, and the import's again as version 3.
    const versions = s.db.select().from(S.content_item_versions).where(eq(S.content_item_versions.content_item_id, "ci-policy")).orderBy(S.content_item_versions.version).all();
    expect(versions.map((v) => [v.version, v.content_hash])).toEqual([
      [1, contentHash(TITLE, WORDS)],
      [2, contentHash(save.title, save.body)],
      [3, contentHash(TITLE, WORDS)],
    ]);
    expect(versions[2]).toMatchObject({ title: TITLE, body: WORDS, actor_id: "joanna.neal" });

    // Joanna's reversing ledger row, from review back to approved, and the event naming it.
    const rows = ledger(s.db);
    const undid = rows.at(-1)!;
    expect(undid).toMatchObject({ from_trust_status: "review_needed", to_trust_status: "approved_trusted", actor_id: "joanna.neal" });
    expect(undid.note).toContain("put back the words of version 1");
    const restored = events(s.db).at(-1)!;
    expect(restored).toMatchObject({ event_type: "content.trust_status_changed", actor_id: "joanna.neal", previous_state: "review_needed", new_state: "approved_trusted" });
    expect(restored.metadata).toMatchObject({ ledger_id: undid.ledger_id, cause: "undid_edit", reverses: demotion.event_id, via: "ask", undoes_turn: s.turn_id });
    expect(restored.metadata.turn_id).toBeUndefined();
    expect(shownLabel(restored)).toBe("Undid: Library trust changed");
    expect(restored.reason).toContain("put the approval back");
    expect(`${restored.reason} ${shownLabel(restored)}`.toLowerCase()).not.toMatch(/\bapproved\b/);
  });

  it("never approves an entry that wasn't: a Save on one in review comes back in review, with no trust record", async () => {
    const s = setup("review_needed");
    await run(s.db, "library_entry_edit", s.asAsk, save);
    expect(undoTurn(s.db, atButton, s.turn_id)).toMatchObject({ ok: true, kept: [] });
    const saveEvent = events(s.db).find((e) => e.event_type === "content.edited")!;
    expect(entry(s.db)).toMatchObject({ trust_status: "review_needed", version: 3, title: TITLE, content_text_or_reference: WORDS, content_hash: contentHash(TITLE, WORDS) });
    // The reverse is one appended edit, from the Save's version to the next, as Ask, naming no turn.
    const reverse = events(s.db).at(-1)!;
    expect(reverse).toMatchObject({ event_type: "content.edited", actor_id: "joanna.neal", previous_state: "2", new_state: "3" });
    expect(reverse.metadata).toMatchObject({ from_version: 2, version: 3, restored_from: 1, reverses: saveEvent.event_id, reverses_type: "content.edited", via: "ask", undoes_turn: s.turn_id });
    expect(reverse.metadata.turn_id).toBeUndefined();
    expect(ledger(s.db)).toEqual([]);
    expect(events(s.db).filter((e) => e.event_type === "content.trust_status_changed")).toEqual([]);
  });

  it("stays when the new words were approved since, by a decision or by Save and approve", async () => {
    const approve = { content_item_id: "ci-policy", choice: "approve_trusted", note: "Read it again.", conditions: null };
    for (const [name, also, why] of [
      ["a decision", null, "has had a trust decision since"],
      // Save and approve takes an approved entry: Neil approves Ask's words, then saves and approves his own.
      ["Save and approve", { ...save, body: "TSI keeps a written security policy, reviewed yearly.", note: null, base_version: 2 }, "has a newer version since"],
    ] as const) {
      const s = setup("approved_trusted");
      await run(s.db, "library_entry_edit", s.asAsk, save);
      await run(s.db, "library_entry_decide_trust", NEIL, approve);
      if (also) await run(s.db, "library_entry_edit_approve", NEIL, also);
      const approved = entry(s.db);
      expect(approved.trust_status, name).toBe("approved_trusted");
      const rows = ledger(s.db).length;
      expect(undoTurn(s.db, atButton, s.turn_id), name).toMatchObject({ ok: false, code: "moved_on", kept: [{ why: expect.stringContaining(why) }] });
      expect(entry(s.db), name).toEqual(approved);
      expect(ledger(s.db), name).toHaveLength(rows);
    }
  });

  it("stays when the entry was sent for review since", async () => {
    const s = setup("approved_trusted");
    await run(s.db, "library_entry_edit", s.asAsk, save);
    await run(s.db, "library_entry_review_link", NEIL, { content_item_id: "ci-policy", reviewer_person_id: "p-xena", requested_action: null, due_at: null });
    expect(undoTurn(s.db, atButton, s.turn_id)).toMatchObject({ ok: false, kept: [{ why: expect.stringMatching(/since, so it stays/) }] });
    expect(entry(s.db)).toMatchObject({ trust_status: "review_needed", version: 2 });
  });

  it("stays when an agent or the CRM wrote on the entry since, as for a person (D-447)", async () => {
    for (const actor_id of ["agent.bid-assistant", "crm.sync"]) {
      const s = setup("approved_trusted");
      await run(s.db, "library_entry_edit", s.asAsk, save);
      recordEvent(s.db, { correlation_id: `after-${actor_id}`, event_type: "content.retagged", actor_id, related_object_type: "content_item", related_object_id: "ci-policy" });
      expect(undoTurn(s.db, atButton, s.turn_id), actor_id).toMatchObject({ ok: false, kept: [{ why: expect.stringMatching(/^Someone worked on .* since/) }] });
    }
  });
});

describe("the library's link twins (fork 2)", () => {
  const RUNS = [
    ["library_entry_review_link", { content_item_id: "ci-policy", reviewer_person_id: "p-xena", requested_action: "Check the year.", due_at: null }],
    ["library_review_packet_send", { content_item_ids: ["ci-policy"], reviewer_person_id: "p-xena", note: "Still true?", due_at: "2026-11-01" }],
  ] as const;

  it("are confirm acts, separate from the RFP's review-link acts", () => {
    for (const [name] of RUNS) expect(REGISTRY[name].class, name).toBe("confirm");
  });

  it("give the button its link under `path`, and anyone else none", async () => {
    for (const [name, input] of RUNS) {
      const s = setup();
      const button = await run(s.db, name, NEIL, input);
      expect((button as { path?: string }).path, name).toMatch(/^\/r\//);
      const token = (button as { path: string }).path.slice(3);
      const outside = Object.entries(button as object).filter(([k]) => !(TOKEN_KEYS as readonly string[]).includes(k));
      expect(JSON.stringify(outside), name).not.toContain(token);
      for (const via of ["ask", "mcp", "task"] as const) {
        const other = await run(s.db, name, { ...NEIL, via, correlation_id: `c-${via}` }, input);
        expect(JSON.stringify(other), `${name} via ${via}`).not.toContain("/r/");
        for (const key of TOKEN_KEYS) expect(other, `${name} via ${via}`).not.toHaveProperty(key);
      }
      // Each link made is a review request, the button's and the others' alike; none changes trust.
      expect(s.db.select().from(S.review_requests).where(and(eq(S.review_requests.target_type, "content_item"), eq(S.review_requests.target_id, "ci-policy"))).all().length, name).toBeGreaterThan(0);
      expect(entry(s.db).trust_status, name).toBe("review_needed");
    }
  });
});
