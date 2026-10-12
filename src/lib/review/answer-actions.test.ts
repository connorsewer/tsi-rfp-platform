import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { actWay } from "@/lib/ask/acts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { CHECKS_KIND } from "@/lib/draft/check-answer";

// Conversion slice A: an answer's acts on Answers and Today, defined once for the buttons and for Ask.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer" } as const;
const atButton: Principal = { ...JOANNA, via: "button", correlation_id: "b-1" };
const asAsk: Principal = { ...JOANNA, via: "ask", correlation_id: "turn-7", turn_id: "turn-7" };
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
  db.insert(S.people).values({ person_id: "p-joanna", name: "Joanna Neal" }).run();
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
  it("sort as the note sorted them: restore runs, send back goes on a card, approve, edit and write are the person's", () => {
    expect(actWay(act("answer_restore"))).toBe("runs");
    expect(actWay(act("answer_send_back"))).toBe("card");
    for (const name of ["answer_approve", "answer_edit", "answer_write"] as const) expect(actWay(act(name)), name).toBeNull();
  });

  it("bring an earlier version's words back as the next version, checked and charged to whoever pressed", async () => {
    const s = setup();
    expect(await runAction(act("answer_restore"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 1 }, { db: s.db, gateway })).toEqual({ ok: true, message: "Version 1 restored as version 3. Checking it now." });
    expect(versions(s).at(-1)).toMatchObject({ version: 3, text: "Acme, Globex and Initech." });
    expect(s.db.select().from(S.jobs).where(eq(S.jobs.kind, CHECKS_KIND)).all().map((j) => j.payload)).toEqual([{ response_item_id: expect.any(String), spend_owner: "joanna.neal", via: "button" }]);
  });

  it("refuse to bring back the newest version, or words the newest already has", async () => {
    const s = setup();
    const restore = act("answer_restore");
    expect(await runAction(restore, asAsk, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2 }, { db: s.db, gateway })).toMatchObject({ ok: false, message: "Version 2 is already the newest of 4.2." });
    s.db.update(S.response_items).set({ response_text: "Acme, Globex and Initech." }).where(eq(S.response_items.version, 2)).run();
    expect(await restore.preview!({ rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 1 }, { db: s.db, principal: asAsk })).toMatchObject({ ok: false, message: "Version 2 of 4.2 already has version 1's words." });
    expect(versions(s)).toHaveLength(2);
  });

  // H2: the version the button or the card read, or the newest for null; one saved since refuses as stale.
  it("send back only the version the person read, with their reason, and refuse one a newer version replaced", async () => {
    const s = setup();
    const back = act("answer_send_back");
    const input = { rfp_id: s.rfp_id, requirement_id: s.requirement_id, reason: "Name the carriers' lines of business." };
    expect(await runAction(back, atButton, { ...input, version: 1 }, { db: s.db })).toMatchObject({ ok: false, message: "Version 2 of 4.2 was saved since. Read it first." });
    expect(await back.preview!({ ...input, version: null }, { db: s.db, principal: asAsk })).toMatchObject({ says: "Send 4.2 back to drafting: “Name the carriers' lines of business.”" });
    const card = (await back.preview!({ ...input, version: 2 }, { db: s.db, principal: asAsk })) as { versions: Record<string, string> };
    expect(await runAction(back, atButton, { ...input, version: 2 }, { db: s.db })).toEqual({ ok: true, message: "Sent back to drafting." });
    const event = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.sent_back")).get()!;
    expect(event).toMatchObject({ actor_id: "joanna.neal", reason: "Name the carriers' lines of business." });
    // The card a press would read has moved on.
    const now = await back.preview!({ ...input, version: null }, { db: s.db, principal: asAsk });
    expect("versions" in now ? now.versions : null).not.toEqual(card.versions);
  });

  it("refuse a send back with no reason, in words the drafter's page shows", async () => {
    const s = setup();
    expect(await runAction(act("answer_send_back"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, reason: "  " }, { db: s.db })).toMatchObject({ ok: false, message: expect.stringContaining("Say what's missing first; the drafter reads it.") });
  });

  it("approve only words the checks have read", async () => {
    const s = setup();
    expect(await runAction(act("answer_approve"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, override_reason: null }, { db: s.db })).toEqual({
      ok: false,
      message: "The checks haven't run on this version, so it can't be approved yet. Run checks, then approve.",
    });
    expect(versions(s).every((v) => v.status === "drafted")).toBe(true);
  });

  it("save a person's own words as the next version, or as version 1, and check them", async () => {
    const s = setup();
    expect(await runAction(act("answer_edit"), atButton, { rfp_id: s.rfp_id, requirement_id: s.requirement_id, version: 2, response_text: "Acme, Globex and Initech, all carriers." }, { db: s.db, gateway })).toEqual({
      ok: true,
      message: "Saved as version 3. Checking the new words now.",
    });
    const q = s.db.insert(S.requirements).values({ rfp_id: s.rfp_id, ordinal: 1, requirement_text: "Give your fees.", normalized_requirement: "give your fees.", category: "pricing", kind: "question", source_label: "4.3" }).returning().get();
    expect(await runAction(act("answer_write"), atButton, { rfp_id: s.rfp_id, requirement_id: q.requirement_id, response_text: "Contingency, 18%." }, { db: s.db, gateway })).toEqual({ ok: true, message: "Saved as version 1. Checking it now." });
    // The checks after each are charged to whoever saved the words.
    expect(s.db.select().from(S.jobs).where(eq(S.jobs.kind, CHECKS_KIND)).all().map((j) => j.payload)).toEqual([
      { response_item_id: expect.any(String), spend_owner: "joanna.neal", via: "button" },
      { response_item_id: expect.any(String), spend_owner: "joanna.neal", via: "button" },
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
      expect(await runAction(act(name), atButton, { ...gone, ...more }, { db: s.db, gateway }), name).toMatchObject({ ok: false, message: expect.stringContaining("That question isn't on this RFP.") });
    }
  });
});
