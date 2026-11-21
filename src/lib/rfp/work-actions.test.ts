import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardViews, mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { matchDecisions, openMatchSuggestions } from "@/lib/crm/match";
import { openDb } from "@/lib/domain/db";
import { recordOutcome } from "@/lib/export/submission";
import * as S from "@/lib/domain/schema";

// The RFP list's and header's acts, and Today's directory acts, as Ask and a button run them.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANA: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "ask", correlation_id: "ask-1" };
const ADMIN: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "button", correlation_id: "b-1" };
const def = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

function setup(rfp: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joana", name: "Joana Neal" },
      { person_id: "p-neil", name: "Neil Brooks" },
      { person_id: "p-walt", name: "Walt Okafor" },
    ])
    .run();
  const row = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", entity: "TSI", submission_deadline: "2026-10-30T22:00:00.000Z", submission_timezone: "America/Chicago", ...rfp })
    .returning()
    .get();
  const rfpOf = (id = row.rfp_id) => db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, id)).get();
  return { db, rfp_id: row.rfp_id, rfpOf };
}

describe("an RFP Ask adds (rfp_create)", () => {
  it("goes on a card that names it, and the press adds exactly that RFP", async () => {
    const { db } = setup();
    const card = await mintCard(db, def("rfp_create"), JOANA, { rfp_name: "Acme Health RFP", issuer_name: "Acme Health", line_of_business: "HCRCM", entity: null, submission_deadline: null, submission_timezone: null });
    expect(card).toMatchObject({ ok: true, says: 'Add "Acme Health RFP" from Acme Health to RFPs' });
    if (!card.ok) return;
    expect(await press(db, JOANA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    const made = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_name, "Acme Health RFP")).get();
    expect(made).toMatchObject({ issuer_name: "Acme Health", line_of_business: "HCRCM", submission_deadline: null });
    const created = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "rfp.created")).get();
    expect(created?.metadata).toMatchObject({ via: "ask" });
  });

  it("refuses a card with no issuer, and says when one with the same name is already on file", async () => {
    const { db } = setup();
    expect(await mintCard(db, def("rfp_create"), JOANA, { rfp_name: "Acme", issuer_name: " ", line_of_business: "HCRCM" })).toMatchObject({ ok: false, message: "Issuer is required." });
    expect(await mintCard(db, def("rfp_create"), JOANA, { rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", line_of_business: "ARM" })).toMatchObject({
      ok: true,
      says: 'Add "WR Berkley RFP" from WR Berkley to RFPs, beside the one already there with the same name and issuer',
    });
  });
});

describe("closing and reopening an RFP by hand (any writer's word, D-545)", () => {
  it("closes as withdrawn, refuses a second close, and reopens the closed RFP at its stage", async () => {
    const { db, rfp_id, rfpOf } = setup();
    expect(await runAction(def("rfp_close"), { ...ADMIN, role: "viewer" }, { rfp_id, reason: "withdrawn", note: "Out of scope." }, { db })).toMatchObject({ ok: false });
    expect(await runAction(def("rfp_close"), { ...ADMIN, role: "writer" }, { rfp_id, reason: "withdrawn", note: "Out of scope." }, { db })).toMatchObject({ ok: true });
    expect(rfpOf()?.lifecycle_state).toBe("withdrawn_closed");
    expect(await runAction(def("rfp_close"), ADMIN, { rfp_id, reason: "withdrawn", note: "Again." }, { db })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(await runAction(def("rfp_reopen"), { ...ADMIN, role: "writer" }, { rfp_id }, { db })).toMatchObject({ ok: true });
    expect(rfpOf()?.lifecycle_state).toBe("drafting");
  });

  it("reopens an RFP closed by its outcome where it was, keeping the outcome on the record (D-545)", async () => {
    const { db, rfp_id, rfpOf } = setup({ lifecycle_state: "awaiting_outcome", submission_state: "confirmed" });
    expect(recordOutcome(db, { rfp_id, deal_status: "Lost", final_outcome: "lost", outcome_reason: "Price.", confirmed_by: "nikki.parker" }).ok).toBe(true);
    expect(rfpOf()?.lifecycle_state).toBe("lost_closed");
    expect(await runAction(def("rfp_reopen"), { ...ADMIN, role: "writer" }, { rfp_id }, { db })).toMatchObject({ ok: true, message: "Reopened where it left off. The outcome stays on the record." });
    expect(rfpOf()?.lifecycle_state).toBe("awaiting_outcome");
    expect(recordOutcome(db, { rfp_id, deal_status: "Won", final_outcome: "won", confirmed_by: "nikki.parker" }).ok).toBe(true);
    expect(rfpOf()?.lifecycle_state).toBe("won_closed");
  });

  it("reopens an RFP the CRM import closed at a stated stage, since nothing records where it was (D-545)", async () => {
    const won = setup({ lifecycle_state: "won_closed", submission_state: "confirmed" });
    expect(await def("rfp_reopen").preview!({ rfp_id: won.rfp_id }, { db: won.db, principal: ADMIN })).toMatchObject({ says: expect.stringMatching(/at awaiting.*no record of where it was\.$/i) });
    expect(await runAction(def("rfp_reopen"), { ...ADMIN, role: "writer" }, { rfp_id: won.rfp_id }, { db: won.db })).toMatchObject({ ok: true, message: expect.stringMatching(/^Signet has no record of where this was, so it reopened at /) });
    expect(won.rfpOf()?.lifecycle_state).toBe("awaiting_outcome");
    const passed = setup({ lifecycle_state: "no_pursue_closed" });
    expect(await runAction(def("rfp_reopen"), { ...ADMIN, role: "writer" }, { rfp_id: passed.rfp_id }, { db: passed.db })).toMatchObject({ ok: true });
    expect(passed.rfpOf()?.lifecycle_state).toBe("decision_pending");
  });

  it("asks why it closes, and never takes a reason it does not know", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(def("rfp_close"), ADMIN, { rfp_id, reason: "lost", note: "x" }, { db })).toMatchObject({ ok: false, code: "invalid_input", message: "Choose why it is closing." });
  });

  it("settles a deadline only once it has passed", async () => {
    const { db, rfp_id } = setup({ submission_deadline: "2099-01-01T00:00:00.000Z" });
    const preview = await def("rfp_settle_past_deadline").preview!({ rfp_id, choice: "sent", note: "" }, { db, principal: ADMIN });
    expect(preview).toMatchObject({ ok: false, message: "WR Berkley RFP's deadline has not passed." });
  });
});

describe("a hand close and a passed deadline on Ask's always-human card (WO-ask step 3, 2b)", () => {
  const asAsk: Principal = { ...ADMIN, via: "ask", correlation_id: "ask.nikki.t1" };
  /** Nikki at her own card: the press route gives each press its own correlation id. */
  const maker: Principal = { ...ADMIN, via: "button", correlation_id: "press-1" };
  const close = def("rfp_close");
  const settle = def("rfp_settle_past_deadline");
  const minted = async (s: ReturnType<typeof setup>, act: ActionDef) => {
    const r = await mintCard(s.db, act, asAsk, { rfp_id: s.rfp_id });
    if (!r.ok) throw new Error(r.message);
    return r.card_id;
  };
  /** Another RFP from the same buyer, which the header's Close form offers as the one a duplicate copies. */
  const another = (s: ReturnType<typeof setup>, more: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) =>
    s.db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley TPA RFP", issuer_name: "WR Berkley", lifecycle_state: "drafting", ...more }).returning().get().rfp_id;
  /** What the act wrote as Nikki, past the card's own events. */
  const byNikki = (s: ReturnType<typeof setup>) =>
    s.db
      .select()
      .from(S.workflow_events)
      .where(eq(S.workflow_events.actor_id, "nikki.parker"))
      .all()
      .filter((e) => !e.event_type.startsWith("proposed_change."));

  it("draws a close from the RFP alone, offering as the copy only the RFPs the Close form offers, and refuses a closed RFP", async () => {
    const s = setup();
    const ctx = { db: s.db, principal: asAsk };
    const drawn = await close.preview!({ rfp_id: s.rfp_id }, ctx);
    expect(drawn).toMatchObject({ says: "Close WR Berkley RFP by hand", offers: { keep_rfp_id: { asked: false } } });
    expect(Object.keys("versions" in drawn ? drawn.versions : {}).sort()).toEqual([`rfp_duplicates:${s.rfp_id}`, `rfp_state:${s.rfp_id}`]);
    const kept = another(s, { zoho_rfp_record_id: "z-1" });
    expect(await close.preview!({ rfp_id: s.rfp_id }, ctx)).toMatchObject({ offers: { keep_rfp_id: { options: [{ value: kept, label: "WR Berkley TPA RFP · in the CRM" }] } } });
    expect(await close.preview!({ rfp_id: "gone" }, ctx)).toMatchObject({ ok: false, code: "invalid_input" });
    s.db.update(S.rfp_opportunities).set({ lifecycle_state: "withdrawn_closed" }).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).run();
    expect(await close.preview!({ rfp_id: s.rfp_id }, ctx)).toMatchObject({ ok: false, code: "invalid_input", message: "This RFP is already closed." });
  });

  it("makes a close card with the person's fields empty, the Close form's choices and words, and refuses a reason Ask picks", async () => {
    const s = setup();
    const kept = another(s);
    expect(await mintCard(s.db, close, asAsk, { rfp_id: s.rfp_id, reason: "withdrawn" })).toMatchObject({ ok: false, message: expect.stringMatching(/is the person's to fill on the card/) });
    const id = await minted(s, close);
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()?.action_input).toEqual({ rfp_id: s.rfp_id });
    const view = (await cardViews(s.db, asAsk, [asAsk.correlation_id]))[id];
    expect(view.person?.map((f) => [f.name, f.label, f.kind, f.required, f.when ?? null])).toEqual([
      ["reason", "Why it is closing", "choice", true, null],
      ["note", "Why, for the record", "line", false, null],
      ["keep_rfp_id", "Keep this one instead", "choice", true, { field: "reason", is: ["duplicate"] }],
    ]);
    expect(view.person?.[0].options).toEqual([
      { value: "withdrawn", label: "We withdrew" },
      { value: "cancelled", label: "The issuer cancelled it" },
      { value: "duplicate", label: "This is a duplicate", hint: "It will not count as a bid." },
    ]);
    expect(view.person?.[2].options).toEqual([{ value: kept, label: "WR Berkley TPA RFP" }]);
    // With no other RFP to keep, the card doesn't ask, as the form doesn't.
    const alone = setup();
    const lone = await minted(alone, close);
    expect((await cardViews(alone.db, asAsk, [asAsk.correlation_id]))[lone].person?.map((f) => f.name)).toEqual(["reason", "note"]);
  });

  it("closes as the person says, via Ask, refusing a press with no reason or a reason the form does not offer; the line is optional (D-545)", async () => {
    const s = setup();
    const id = await minted(s, close);
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { note: "Out of scope." } })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Why it is closing". Choose one and press again.' });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { reason: "lost", note: "Out of scope." } })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { reason: "withdrawn", note: "Out of scope." } })).toMatchObject({ ok: true });
    expect(s.rfpOf()?.lifecycle_state).toBe("withdrawn_closed");
    expect(byNikki(s).length).toBeGreaterThan(0);
    for (const e of byNikki(s)) expect(e.metadata, e.event_type).toMatchObject({ via: "ask", turn_id: asAsk.correlation_id, rationale_from: "typed" });
  });

  it("asks which RFP a duplicate copies only once the person picks duplicate, from those offered, and sends it for nothing else", async () => {
    const s = setup();
    const kept = another(s);
    const id = await minted(s, close);
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { reason: "duplicate" } })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "Keep this one instead". Choose one and press again.' });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { reason: "duplicate", keep_rfp_id: s.rfp_id } })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    // Not a duplicate: the RFP picked earlier isn't asked, so it isn't sent.
    const ran: Record<string, unknown>[] = [];
    const watching = (name: string) => (name === "rfp_close" ? { ...close, run: (i: Record<string, unknown>, ctx: Parameters<ActionDef["run"]>[1]) => (ran.push(i), close.run(i, ctx)) } : def(name as keyof typeof REGISTRY));
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { reason: "cancelled", note: "The buyer pulled it.", keep_rfp_id: kept } }, watching)).toMatchObject({ ok: true });
    expect(ran).toEqual([expect.not.objectContaining({ keep_rfp_id: kept })]);
    expect(s.rfpOf()?.lifecycle_state).toBe("cancelled_closed");
  });

  it("closes a duplicate as the copy of the RFP the person picks", async () => {
    const s = setup();
    const kept = another(s);
    const id = await minted(s, close);
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { reason: "duplicate", keep_rfp_id: kept } })).toMatchObject({ ok: true });
    expect(s.rfpOf()?.lifecycle_state).toBe("cancelled_closed");
    expect(s.rfpOf(kept)?.lifecycle_state).toBe("drafting");
  });

  it("draws what happened after a deadline from the RFP alone, only once the deadline has passed on an RFP still open", async () => {
    const s = setup({ submission_deadline: "2020-01-01T00:00:00.000Z" });
    const ctx = { db: s.db, principal: asAsk };
    const drawn = await settle.preview!({ rfp_id: s.rfp_id }, ctx);
    expect(drawn).toMatchObject({ says: "Record what happened to WR Berkley RFP after its deadline, under your name" });
    expect(Object.keys("versions" in drawn ? drawn.versions : {})).toEqual([`rfp_state:${s.rfp_id}`]);
    s.db.update(S.rfp_opportunities).set({ lifecycle_state: "awaiting_outcome" }).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).run();
    expect(await settle.preview!({ rfp_id: s.rfp_id }, ctx)).toMatchObject({ ok: false, message: "This RFP is already sent or closed." });
  });

  it("records what happened as the person says, via Ask, refusing a press with nothing picked or a choice Today does not offer", async () => {
    const s = setup({ submission_deadline: "2020-01-01T00:00:00.000Z" });
    expect(await mintCard(s.db, settle, asAsk, { rfp_id: s.rfp_id, choice: "sent" })).toMatchObject({ ok: false, message: expect.stringMatching(/is the person's to fill on the card/) });
    const id = await minted(s, settle);
    const view = (await cardViews(s.db, asAsk, [asAsk.correlation_id]))[id];
    expect(view.person?.map((f) => [f.name, f.label, f.kind, f.required])).toEqual([
      ["choice", "What happened", "choice", true],
      ["note", "Note", "line", false],
    ]);
    expect(view.person?.[0].options.map((o) => o.label)).toEqual(["It went out", "We withdrew", "We did not bid"]);
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { note: "Sent on the 14th." } })).toMatchObject({ ok: false, message: 'Nothing was recorded: nothing is picked for "What happened". Choose one and press again.' });
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { choice: "lost" } })).toMatchObject({ ok: false, message: expect.stringMatching(/the card does not offer that change/) });
    expect(s.rfpOf()?.lifecycle_state).toBe("drafting");
    expect(await press(s.db, maker, { card_id: id, decision: "accepted", edits: { choice: "sent", note: "Sent through the portal on the 14th." } })).toMatchObject({ ok: true });
    expect(s.rfpOf()?.lifecycle_state).toBe("awaiting_outcome");
    expect(byNikki(s).length).toBeGreaterThan(0);
    for (const e of byNikki(s)) expect(e.metadata, e.event_type).toMatchObject({ via: "ask", turn_id: asAsk.correlation_id, rationale_from: "typed" });
  });
});

describe("Today's directory acts", () => {
  it("puts a leaver's questions on a card naming who takes them, and the press moves them", async () => {
    const { db, rfp_id } = setup();
    // Walt left the claims area; Neil covers it now. One question of Walt's is still open.
    db.insert(S.domain_owners).values({ person_id: "p-walt", domain: "claims", role_type: "primary", effective_to: "2026-10-01T00:00:00.000Z" }).run();
    db.insert(S.domain_owners).values({ person_id: "p-neil", domain: "claims", role_type: "primary" }).run();
    const q = db.insert(S.requirements).values({ rfp_id, requirement_text: "Describe your claims process.", normalized_requirement: "describe your claims process", category: "other", ordinal: 1, kind: "question", proposed_domain_owner_id: "p-walt" }).returning().get();
    // D-302: an expert who covers the area is never a question's Writer.
    expect(await mintCard(db, def("people_move_leaver_work"), JOANA, { person_id: "p-walt" })).toMatchObject({ ok: false, message: expect.stringContaining("need a writer from the writing team") });
    db.insert(S.accounts).values({ person_id: "p-neil", actor_id: "neil.brooks", role: "writer" }).run();
    const card = await mintCard(db, def("people_move_leaver_work"), JOANA, { person_id: "p-walt" });
    expect(card).toMatchObject({ ok: true, says: "Give 1 question of Walt Okafor's to Neil Brooks across 1 RFP" });
    if (!card.ok) return;
    expect(await press(db, JOANA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    expect(db.select().from(S.requirements).where(eq(S.requirements.requirement_id, q.requirement_id)).get()?.proposed_domain_owner_id).toBe("p-neil");
  });

  it("refuses a person who is not on People, and a recheck link nobody is due for", async () => {
    const { db } = setup();
    expect(await runAction(def("person_set_away"), JOANA, { person_id: "p-nobody", until: null }, { db })).toMatchObject({ ok: false });
    expect(await def("person_set_away").preview!({ person_id: "p-nobody", until: null }, { db, principal: JOANA })).toMatchObject({ ok: false, message: expect.stringContaining("is not on People") });
    expect(await def("recheck_packet_make").preview!({ owner_id: "p-neil" }, { db, principal: JOANA })).toMatchObject({ ok: false, message: "Nothing of theirs is due for a recheck, or it is already out on a link." });
  });
});

describe("a CRM match (crm_match_decide)", () => {
  it("refuses a card when no question is waiting", async () => {
    const { db, rfp_id } = setup();
    expect(await mintCard(db, def("crm_match_decide"), JOANA, { rfp_id, zoho_record_id: "123456", same: true })).toMatchObject({ ok: false, message: "That question was already answered, or one of the two RFPs has closed. Reload to see where it stands." });
  });

  it("answers the one question Today shows when Ask sends no record; two records on one RFP are asked one at a time", async () => {
    const { db, rfp_id } = setup();
    const ask = (zoho_record_id: string, crm_name: string) =>
      db.insert(S.workflow_events).values({ correlation_id: rfp_id, rfp_id, event_type: "crm.match_suggested", actor_type: "system", actor_id: "crm.sync", metadata: { zoho_record_id, crm_name, crm_issuer: "WR Berkley" } }).run();
    ask("z1", "WR Berkley RFP");
    ask("z2", "Berkley new line");
    const shown = openMatchSuggestions(db).map((s) => s.zoho_record_id);
    expect(shown).toHaveLength(1);
    expect(await runAction(def("crm_match_decide"), { ...ADMIN, via: "ask" }, { rfp_id, zoho_record_id: null, same: false }, { db })).toMatchObject({ ok: true });
    expect([...matchDecisions(db).keys()]).toEqual(shown);
    expect(openMatchSuggestions(db).map((s) => s.zoho_record_id)).toEqual(["z1", "z2"].filter((z) => z !== shown[0]));
  });
});
