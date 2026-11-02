import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard, press } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { deleteRfp } from "@/lib/rfp/delete";

// People's roster and subject-area acts, a super admin's, and the CRM's cards.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "super_admin", via: "ask", correlation_id: "ask-1" };
const JOANNA: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask-2" };
const def = (name: keyof typeof REGISTRY) => REGISTRY[name] as unknown as ActionDef;

function setup() {
  const db = openDb(":memory:");
  db.insert(S.people)
    .values([
      { person_id: "p-nikki", name: "Nikki Parker" },
      { person_id: "p-neil", name: "Neil Brooks" },
      { person_id: "p-walt", name: "Walt Okafor" },
    ])
    .run();
  db.insert(S.domain_owners).values({ person_id: "p-neil", domain: "claims", subdomain: "Medical billing", role_type: "primary" }).run();
  return { db };
}

describe("People's acts on a card", () => {
  it("adds a subject area with its owner on a press, and only for a super admin", async () => {
    const { db } = setup();
    const input = { domain: "compliance", subject: "Dental claims", line_of_business: null, owner_id: "p-walt", backup_id: "p-neil" };
    expect(await mintCard(db, def("area_create"), JOANNA, input)).toMatchObject({ ok: false, code: "not_allowed" });
    const card = await mintCard(db, def("area_create"), NIKKI, input);
    expect(card).toMatchObject({ ok: true, says: 'Add the subject area "Dental claims" under compliance, owned by Walt Okafor with Neil Brooks as backup' });
    if (!card.ok) return;
    expect(await press(db, { ...NIKKI, via: "button" }, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    expect(db.select().from(S.domain_owners).where(eq(S.domain_owners.subdomain, "Dental claims")).all().map((r) => [r.person_id, r.role_type]).sort()).toEqual([["p-neil", "backup"], ["p-walt", "primary"]]);
  });

  it("refuses an area that is not there, a person who is not, and a change that changes nothing", async () => {
    const { db } = setup();
    expect(await mintCard(db, def("area_remove"), NIKKI, { domain: "claims", subject: "Dental", line_of_business: null })).toMatchObject({ ok: false, message: expect.stringContaining("is not on People any more") });
    expect(await mintCard(db, def("area_set_cover"), NIKKI, { domain: "claims", subject: "Medical billing", line_of_business: null, role: "backup", person_id: "p-nobody" })).toMatchObject({ ok: false, message: expect.stringContaining("is not on People") });
    expect(await mintCard(db, def("area_set_cover"), NIKKI, { domain: "claims", subject: "Medical billing", line_of_business: null, role: "primary", person_id: "p-neil" })).toMatchObject({ ok: false, message: "Neil Brooks already owns Medical billing." });
    expect(await mintCard(db, def("person_add"), NIKKI, { name: "Neil Brooks" })).toMatchObject({ ok: false, message: "Neil Brooks is already on the list." });
  });

  it("hands the new person's id back to the picker that named them", async () => {
    const { db } = setup();
    const r = await runAction(def("person_add"), { ...NIKKI, via: "button" }, { name: "Pat Lee" }, { db });
    expect(r).toMatchObject({ ok: true, person_id: expect.any(String) });
  });
});

describe("the CRM's cards", () => {
  it("makes no card to add a record while writing to the CRM is off", async () => {
    vi.stubEnv("CRM_WRITE", "off");
    const { db } = setup();
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Acme Health RFP", issuer_name: "Acme Health", lifecycle_state: "drafting" }).returning().get();
    expect(await mintCard(db, def("crm_create_record"), JOANNA, { rfp_id: rfp.rfp_id, new_account: "Acme Health", contact_last_name: "Rivera" })).toMatchObject({ ok: false, message: expect.stringContaining("Writing to the CRM is off") });
  });

  it("adds a deleted RFP again from the CRM by its record or its name, and never undoes a later delete (D-346)", async () => {
    const { db } = setup();
    const removed = (name: string, record: string) => {
      const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: "Maryland Transportation Authority", zoho_rfp_record_id: record, lifecycle_state: "decision_pending" }).returning().get();
      expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    };
    removed("MTA Collection Services", "7171038000002334101");
    removed("MTA Toll Violations", "7171038000002334102");
    const act = def("crm_record_release");
    expect(await mintCard(db, act, JOANNA, { crm_record_id: "abc" })).toMatchObject({ ok: false, message: "That is not a CRM record." });
    expect(await mintCard(db, act, JOANNA, { crm_record_id: "7171038000000000000" })).toMatchObject({ ok: false, message: expect.stringContaining("No RFP was deleted here") });
    expect(await mintCard(db, act, JOANNA, { deleted_rfp_name: "mta" })).toMatchObject({ ok: false, message: expect.stringContaining("Several deleted RFPs") });
    expect(await mintCard(db, act, JOANNA, { deleted_rfp_name: "harborview" })).toMatchObject({ ok: false, message: expect.stringContaining("No deleted RFP") });

    const card = await mintCard(db, act, JOANNA, { deleted_rfp_name: "mta collection" });
    expect(card).toMatchObject({ ok: true, says: 'Add "MTA Collection Services" again from the CRM, as a new RFP' });
    // A second card for the same record, pressed after the record was let in and deleted again, is stale.
    const old = await mintCard(db, act, JOANNA, { crm_record_id: "7171038000002334101" });
    if (!card.ok || !old.ok) return;
    expect(await press(db, { ...JOANNA, via: "button" }, { card_id: card.card_id, decision: "accepted" })).toMatchObject({ ok: true });
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "crm.deleted_released")).all()).toHaveLength(1);
    expect(await mintCard(db, act, JOANNA, { crm_record_id: "7171038000002334101" })).toMatchObject({ ok: false, message: expect.stringContaining("already let in") });
    removed("MTA Collection Services", "7171038000002334101");
    expect(await press(db, { ...JOANNA, via: "button" }, { card_id: old.card_id, decision: "accepted" })).toMatchObject({ ok: false });
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "crm.deleted_released")).all()).toHaveLength(1);

    // A card drawn by name, pressed once the name finds a different record, is stale.
    const byName = await mintCard(db, act, JOANNA, { deleted_rfp_name: "toll violations" });
    if (!byName.ok) throw new Error("no card");
    removed("MTA Toll Violations", "7171038000002334103");
    expect(await press(db, { ...JOANNA, via: "button" }, { card_id: byName.card_id, decision: "accepted" })).toMatchObject({ ok: false });
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "crm.deleted_released")).all()).toHaveLength(1);
  });

  it("makes no card to sync while the CRM is not connected", async () => {
    vi.stubEnv("ZOHO_CLIENT_ID", "");
    const { db } = setup();
    expect(await mintCard(db, def("crm_sync"), JOANNA, {})).toMatchObject({ ok: false, message: "The CRM connection is not set up." });
  });
});
