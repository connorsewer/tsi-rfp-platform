import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policy } from "@/config/policy";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, content_item_versions, content_items, domain_owners, people, practice_rfps, requirements, response_items, rfp_opportunities, submission_receipts, verification_ledger } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { approveResponse } from "@/lib/review/states";
import { carryApprovals, trustedFor } from "./carry";

const MFA = "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using an authenticator app or hardware key.";
const DR = "TSI tests disaster recovery twice a year with a full failover to the secondary data center in Kansas City, and restores critical systems within four hours.";
const REVIEWED = "2026-03-01T00:00:00.000Z";
const APPROVED_AT = "2026-10-20T15:00:00.000Z";

const initial = policy.library.carry_rfp_approvals.value;
beforeEach(() => {
  // After the start date and the approvals below, so restamped reviews read as newer.
  vi.useFakeTimers({ now: new Date("2026-10-22T09:00:00.000Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  policy.library.carry_rfp_approvals.value = initial;
});

function person(db: Db, name: string, actor_id: string, role: "super_admin" | "writer" = "writer") {
  const p = db.insert(people).values({ name }).returning().get();
  db.insert(accounts).values({ person_id: p.person_id, actor_id, role }).run();
  return p;
}

function seed(db: Db, entryExtra: Partial<typeof content_items.$inferInsert> = {}) {
  const nikki = person(db, "Nikki Parker", "nikki.parker");
  const neil = person(db, "Neil Writer", "neil.writer");
  const entry = db
    .insert(content_items)
    .values({
      title: "Do you require multi-factor authentication?",
      content_type: "atomic_answer",
      content_text_or_reference: MFA,
      content_hash: contentHash("mfa", MFA),
      origin: "responsive_export",
      trust_status: "approved_trusted",
      domain_tags: ["information_security"],
      owner_id: nikki.person_id,
      last_reviewed_at: REVIEWED,
      ...entryExtra,
    })
    .returning()
    .get();
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "FAU collections", issuer_name: "Florida Atlantic University", line_of_business: "ARM" }).returning().get();
  let n = 0;
  const answer = (text: string, extra: Partial<typeof response_items.$inferInsert> = {}) => {
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: n, requirement_text: `Question ${n}`, normalized_requirement: `question ${n}`, category: "security", source_label: `3.${++n}` }).returning().get();
    return db
      .insert(response_items)
      .values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: text, status: "approved", owner_approved_by: "nikki.parker", owner_approved_at: APPROVED_AT, source_content_item_ids: [entry.content_item_id], ...extra })
      .returning()
      .get();
  };
  const ship = (ids: string[], submitted_at = "2026-10-21T12:00:00.000Z") =>
    db.insert(submission_receipts).values({ rfp_id: rfp.rfp_id, submitted_at, submission_method: "portal", submitted_by: "nikki.parker", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: ids, delivery_status: "submitted" }).run();
  return { nikki, neil, entry, rfp, answer, ship };
}

const entryOf = (db: Db, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;

describe("trustedFor", () => {
  it("counts the entry's owner, an owner of its subject area and a super admin, and no one else", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const expert = person(db, "Dana Expert", "dana.expert");
    person(db, "Connor Admin", "connor.admin", "super_admin");
    db.insert(domain_owners).values({ person_id: expert.person_id, domain: "information_security", role_type: "backup" }).run();
    expect(trustedFor(db, "nikki.parker", s.entry)).toBe(true);
    expect(trustedFor(db, "dana.expert", s.entry)).toBe(true);
    expect(trustedFor(db, "connor.admin", s.entry)).toBe(true);
    expect(trustedFor(db, "neil.writer", s.entry)).toBe(false);
    expect(trustedFor(db, "someone.unknown", s.entry)).toBe(false);
  });

  it("drops an owner whose time on the subject area ended, and a contributor", () => {
    const db = openDb(":memory:");
    const s = seed(db, { owner_id: null });
    const left = person(db, "Former Owner", "former.owner");
    const helper = person(db, "Helper", "helper.person");
    db.insert(domain_owners).values({ person_id: left.person_id, domain: "information_security", role_type: "primary", effective_to: "2026-01-01T00:00:00.000Z" }).run();
    db.insert(domain_owners).values({ person_id: helper.person_id, domain: "information_security", role_type: "contributor" }).run();
    expect(trustedFor(db, "former.owner", s.entry, "2026-10-20T00:00:00.000Z")).toBe(false);
    expect(trustedFor(db, "helper.person", s.entry)).toBe(false);
  });
});

describe("carryApprovals: reuse counts as a recheck (D-226)", () => {
  it("restamps the entry when its words went out unchanged, under the approver's name", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    s.ship([a.response_item_id]);
    const r = carryApprovals(db, { rfp_id: s.rfp.rfp_id });
    expect(r.rechecked).toEqual([{ content_item_id: s.entry.content_item_id, response_item_id: a.response_item_id, actor_id: "nikki.parker" }]);
    const after = entryOf(db, s.entry.content_item_id);
    expect(after.trust_status).toBe("approved_trusted");
    expect(after.last_reviewed_at! > REVIEWED).toBe(true);
    expect(after.next_review_due_at).not.toBeNull();
    const ledger = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, s.entry.content_item_id)).all();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ actor_id: "nikki.parker", from_trust_status: "approved_trusted", to_trust_status: "approved_trusted" });
    expect(ledger[0].note).toContain("3.1 in FAU collections");
  });

  it("is safe to run again: an entry reviewed since the approval is left alone", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    s.ship([a.response_item_id]);
    carryApprovals(db, { rfp_id: s.rfp.rfp_id });
    expect(carryApprovals(db).rechecked).toHaveLength(0);
    expect(db.select().from(verification_ledger).all()).toHaveLength(1);
  });

  it("leaves an entry someone saved a version of after the approval for a person", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    db.insert(content_item_versions).values({ content_item_id: s.entry.content_item_id, version: 2, title: s.entry.title, body: MFA, content_hash: s.entry.content_hash, actor_id: "neil.writer", via: "app", created_at: "2026-10-20T18:00:00.000Z" }).run();
    s.ship([a.response_item_id]);
    expect(carryApprovals(db, { rfp_id: s.rfp.rfp_id }).rechecked).toHaveLength(0);
  });

  it("leaves reworded answers, other people's approvals, unshipped answers and practice RFPs alone", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const reworded = s.answer(`${DR} ${MFA.slice(0, 60)}`);
    const byNeil = s.answer(MFA, { owner_approved_by: "neil.writer" });
    s.answer(MFA); // approved, never shipped
    s.ship([reworded.response_item_id, byNeil.response_item_id]);
    expect(carryApprovals(db).rechecked).toHaveLength(0);

    db.insert(practice_rfps).values({ rfp_id: s.rfp.rfp_id, actor_id: "nikki.parker" }).run();
    const shipped = s.answer(MFA);
    s.ship([shipped.response_item_id]);
    expect(carryApprovals(db).rechecked).toHaveLength(0);
  });

  it("keeps an entry's conditions on the record, and skips one an expert said they can't support", () => {
    const db = openDb(":memory:");
    const s = seed(db, { trust_status: "approved_with_conditions" });
    db.insert(verification_ledger).values({ content_item_id: s.entry.content_item_id, from_trust_status: "review_needed", to_trust_status: "approved_with_conditions", actor_id: "nikki.parker", note: "Checked.\nConditions: Only for US clients.", at: REVIEWED }).run();
    const a = s.answer(MFA);
    s.ship([a.response_item_id]);
    carryApprovals(db);
    const notes = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, s.entry.content_item_id)).all().map((l) => l.note);
    expect(notes.at(-1)).toContain("Conditions: Only for US clients.");

    const db2 = openDb(":memory:");
    const held = seed(db2, { metadata: { expert_hold: { by: "dana.expert" } } });
    held.ship([held.answer(MFA).response_item_id]);
    expect(carryApprovals(db2).rechecked).toHaveLength(0);
  });

  it("waits for the package by default, and takes approvals as they happen when the setting says so", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    expect(carryApprovals(db, { response_item_ids: [a.response_item_id] }).rechecked).toHaveLength(0);
    policy.library.carry_rfp_approvals.value = "approved";
    expect(carryApprovals(db, { response_item_ids: [a.response_item_id] }).rechecked).toHaveLength(1);
  });

  it("leaves receipts and approvals from before the start date as they are", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    s.ship([a.response_item_id], "2026-10-01T12:00:00.000Z");
    expect(carryApprovals(db).rechecked).toHaveLength(0);
    policy.library.carry_rfp_approvals.value = "approved";
    const early = s.answer(MFA, { owner_approved_at: "2026-10-01T12:00:00.000Z" });
    expect(carryApprovals(db, { response_item_ids: [early.response_item_id] }).rechecked).toHaveLength(0);
  });

  it("an approval reaches the library the moment it is made when the setting says so", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA, { status: "owner_review", owner_approved_by: null, owner_approved_at: null });
    approveResponse(db, { response_item_id: a.response_item_id, actor_id: "nikki.parker" });
    expect(entryOf(db, s.entry.content_item_id).last_reviewed_at).toBe(REVIEWED);
    const b = s.answer(MFA, { status: "owner_review", owner_approved_by: null, owner_approved_at: null });
    policy.library.carry_rfp_approvals.value = "approved";
    approveResponse(db, { response_item_id: b.response_item_id, actor_id: "nikki.parker" });
    expect(entryOf(db, s.entry.content_item_id).last_reviewed_at! > REVIEWED).toBe(true);
  });
});
