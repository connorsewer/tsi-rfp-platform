import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { matchDecisions, openMatchSuggestions } from "@/lib/crm/match";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";

// WO-ask, conversion slice D: the RFP list's and header's acts, and Today's directory acts, as Ask and a button run them.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask-1" };
const ADMIN: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "button", correlation_id: "b-1" };
const def = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

function setup(rfp: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-joanna", name: "Joanna Neal" },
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
    const card = await mintCard(db, def("rfp_create"), JOANNA, { rfp_name: "Acme Health RFP", issuer_name: "Acme Health", line_of_business: "HCRCM", entity: null, submission_deadline: null, submission_timezone: null });
    expect(card).toMatchObject({ ok: true, says: 'Add "Acme Health RFP" from Acme Health to RFPs' });
    if (!card.ok) return;
    expect(await press(db, JOANNA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    const made = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_name, "Acme Health RFP")).get();
    expect(made).toMatchObject({ issuer_name: "Acme Health", line_of_business: "HCRCM", submission_deadline: null });
    const created = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "rfp.created")).get();
    expect(created?.metadata).toMatchObject({ via: "ask" });
  });

  it("refuses a card with no issuer, and says when one with the same name is already on file", async () => {
    const { db } = setup();
    expect(await mintCard(db, def("rfp_create"), JOANNA, { rfp_name: "Acme", issuer_name: " ", line_of_business: "HCRCM" })).toMatchObject({ ok: false, message: "Issuer is required." });
    expect(await mintCard(db, def("rfp_create"), JOANNA, { rfp_name: "WR Berkley RFP", issuer_name: "WR Berkley", line_of_business: "ARM" })).toMatchObject({
      ok: true,
      says: 'Add "WR Berkley RFP" from WR Berkley to RFPs, beside the one already there with the same name and issuer',
    });
  });
});

describe("closing and reopening an RFP by hand (a super admin's word)", () => {
  it("closes as withdrawn, refuses a second close, and reopens the closed RFP at its stage", async () => {
    const { db, rfp_id, rfpOf } = setup();
    expect(await runAction(def("rfp_close"), { ...ADMIN, role: "writer" }, { rfp_id, reason: "withdrawn", note: "Out of scope." }, { db })).toMatchObject({ ok: false, code: "not_allowed" });
    expect(await runAction(def("rfp_close"), ADMIN, { rfp_id, reason: "withdrawn", note: "Out of scope." }, { db })).toMatchObject({ ok: true });
    expect(rfpOf()?.lifecycle_state).toBe("withdrawn_closed");
    expect(await runAction(def("rfp_close"), ADMIN, { rfp_id, reason: "withdrawn", note: "Again." }, { db })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(await runAction(def("rfp_reopen"), ADMIN, { rfp_id }, { db })).toMatchObject({ ok: true });
    expect(rfpOf()?.lifecycle_state).toBe("drafting");
  });

  it("asks why it closes, and never takes a reason it doesn't know", async () => {
    const { db, rfp_id } = setup();
    expect(await runAction(def("rfp_close"), ADMIN, { rfp_id, reason: "lost", note: "x" }, { db })).toMatchObject({ ok: false, code: "invalid_input", message: "Pick why it's closing." });
  });

  it("settles a deadline only once it has passed", async () => {
    const { db, rfp_id } = setup({ submission_deadline: "2099-01-01T00:00:00.000Z" });
    const preview = await def("rfp_settle_past_deadline").preview!({ rfp_id, choice: "sent", note: "" }, { db, principal: ADMIN });
    expect(preview).toMatchObject({ ok: false, message: "WR Berkley RFP's deadline hasn't passed." });
  });
});

describe("Today's directory acts", () => {
  it("puts a leaver's questions on a card naming who takes them, and the press moves them", async () => {
    const { db, rfp_id } = setup();
    // Walt left the claims area; Neil covers it now. One question of Walt's is still open.
    db.insert(S.domain_owners).values({ person_id: "p-walt", domain: "claims", role_type: "primary", effective_to: "2026-10-01T00:00:00.000Z" }).run();
    db.insert(S.domain_owners).values({ person_id: "p-neil", domain: "claims", role_type: "primary" }).run();
    const q = db.insert(S.requirements).values({ rfp_id, requirement_text: "Describe your claims process.", normalized_requirement: "describe your claims process", category: "other", ordinal: 1, kind: "question", proposed_domain_owner_id: "p-walt" }).returning().get();
    const card = await mintCard(db, def("people_move_leaver_work"), JOANNA, { person_id: "p-walt" });
    expect(card).toMatchObject({ ok: true, says: "Give 1 question of Walt Okafor's to Neil Brooks across 1 RFP" });
    if (!card.ok) return;
    expect(await press(db, JOANNA, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    expect(db.select().from(S.requirements).where(eq(S.requirements.requirement_id, q.requirement_id)).get()?.proposed_domain_owner_id).toBe("p-neil");
  });

  it("refuses a person who isn't on People, and a recheck link nobody is due for", async () => {
    const { db } = setup();
    expect(await runAction(def("person_set_away"), JOANNA, { person_id: "p-nobody", until: null }, { db })).toMatchObject({ ok: false });
    expect(await def("person_set_away").preview!({ person_id: "p-nobody", until: null }, { db, principal: JOANNA })).toMatchObject({ ok: false, message: expect.stringContaining("isn't on People") });
    expect(await def("recheck_packet_make").preview!({ owner_id: "p-neil" }, { db, principal: JOANNA })).toMatchObject({ ok: false, message: "Nothing of theirs is due for a recheck, or it's already out on a link." });
  });
});

describe("a CRM match (crm_match_decide)", () => {
  it("refuses a card when no question is waiting", async () => {
    const { db, rfp_id } = setup();
    expect(await mintCard(db, def("crm_match_decide"), JOANNA, { rfp_id, zoho_record_id: "123456", same: true })).toMatchObject({ ok: false, message: "That question was already answered, or one of the two RFPs has closed." });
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
