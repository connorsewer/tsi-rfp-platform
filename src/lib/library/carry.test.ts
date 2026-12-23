import { recordEvent } from "@/lib/domain/events";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, content_item_versions, content_items, domain_owners, people, practice_rfps, requirements, response_items, rfp_opportunities, submission_receipts, verification_ledger } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { approveResponse } from "@/lib/review/states";
import { ai_runs, workflow_events } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { judgePromptHash } from "@/lib/ai-gateway/judge";
import type { JudgeResult } from "@/lib/ai-gateway/contracts";
import { entryBody, entryTitle } from "./new-entry";
import { carryApprovals, carryLine, confirmApprovals, othersApprovals, takenFromRfps, trustedFor, undoCarry } from "./carry";
import { approvedCandidate, approvedCandidates, decideCandidate, libraryInbox, readInboxMatches, type InboxJudge } from "./inbox";
import { editContentItem } from "./edit";
import { sourceChanges } from "./source-changes";
import { setOneClient } from "./one-client";
import { loopHealth, readContradictions } from "./loop-health";
import { promoteContentItem } from "@/lib/domain/trust";
import { assignContentOwner } from "./owner";
import { suggestionReason, UNDO_REASON } from "./owner-reason";
import { suggestedEntries } from "./owner-suggest";

const MFA = "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using an authenticator app or hardware key.";
const DR = "TSI tests disaster recovery twice a year with a full failover to the secondary data center in Kansas City, and restores critical systems within four hours.";
const REVIEWED = "2026-03-01T00:00:00.000Z";
const APPROVED_AT = "2026-10-20T15:00:00.000Z";

beforeEach(() => {
  // After the start date and the approvals below, so restamped reviews read as newer.
  vi.useFakeTimers({ now: new Date("2026-10-22T09:00:00.000Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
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

  it("counts words sent unchanged beside a graphic as unchanged (D-233)", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(`[[figure:0b9f2c7e-1d3a-4b5c-9e8f-7a6b5c4d3e2f]]\n\n${MFA}`);
    s.ship([a.response_item_id]);
    expect(carryApprovals(db, { rfp_id: s.rfp.rfp_id }).rechecked).toHaveLength(1);
    expect(entryOf(db, s.entry.content_item_id).content_text_or_reference).toBe(MFA);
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

  it("takes an approval only once the package it went out in is recorded (D-566)", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    expect(carryApprovals(db, { response_item_ids: [a.response_item_id] }).rechecked).toHaveLength(0);
    s.ship([a.response_item_id]);
    expect(carryApprovals(db, { response_item_ids: [a.response_item_id] }).rechecked).toHaveLength(1);
  });

  it("leaves receipts from before the start date as they are", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA);
    s.ship([a.response_item_id], "2026-10-01T12:00:00.000Z");
    expect(carryApprovals(db).rechecked).toHaveLength(0);
  });

  it("an approval while drafting never reaches the library; the receipt does (D-566)", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const a = s.answer(MFA, { status: "owner_review", owner_approved_by: null, owner_approved_at: null });
    approveResponse(db, { response_item_id: a.response_item_id, actor_id: "nikki.parker" });
    expect(entryOf(db, s.entry.content_item_id).last_reviewed_at).toBe(REVIEWED);
    s.ship([a.response_item_id]);
    carryApprovals(db, { rfp_id: s.rfp.rfp_id });
    expect(entryOf(db, s.entry.content_item_id).last_reviewed_at! > REVIEWED).toBe(true);
  });

  it("takes only the answers the person was shown, not one approved after the page loaded", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    person(db, "Connor Admin", "connor.admin", "super_admin");
    ensureFts(db);
    reindexAll(db);
    const reused = s.answer(MFA, { owner_approved_by: "neil.writer" });
    s.ship([reused.response_item_id]);
    await readInboxMatches(db, storingJudge(db, 0.95), "t");
    const [shown] = othersApprovals(db, "connor.admin");
    expect(shown.items.map((i) => i.response_item_id)).toEqual([reused.response_item_id]);
    // Neil approves another answer on the same RFP while the page is open.
    const late = s.answer(DR, { owner_approved_by: "neil.writer", created_at: "2026-10-19T09:00:00.000Z" });
    s.ship([reused.response_item_id, late.response_item_id]);
    expect(othersApprovals(db, "connor.admin")[0].items).toHaveLength(2);

    const r = confirmApprovals(db, { person_id: s.neil.person_id, rfp_id: s.rfp.rfp_id, actor_id: "connor.admin", only: shown.items.map((i) => i.response_item_id) });
    expect(r.ok && r.message).toBe("Confirmed. The library took 1 recheck from FAU collections. Each can be taken back under Taken from RFPs.");
    expect(r.ok && r.report.added).toHaveLength(0);
    expect(othersApprovals(db, "connor.admin")[0].items.map((i) => i.response_item_id)).toEqual([late.response_item_id]);
    expect(confirmApprovals(db, { person_id: s.neil.person_id, rfp_id: s.rfp.rfp_id, actor_id: "connor.admin", only: [reused.response_item_id] }).ok).toBe(false);
  });
});

const MFA_NEWER =
  "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using phishing-resistant FIDO2 hardware keys since January 2026.";

/** A Jev stand-in that stores its read the way the real adapter does, so the Inbox finds it. */
const storingJudge =
  (db: Db, p: number): InboxJudge =>
  async (state, questions): Promise<JudgeResult> => {
    const answers = questions.map((q) => ({ kind: "noul" as const, id: q.id, probability: p }));
    db.insert(ai_runs)
      .values({ correlation_id: "c", task_id: "JUDGE", task_version: "1", kind: "judge", provider: "openai", model_id: "jev", judge_adapter: "typesafe", prompt_hash: judgePromptHash(state, questions), schema_version: "1", status: "ok", output: { answers } })
      .run();
    return { adapter: "typesafe", calibrated: true, ai_run_id: "r", usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 1 }, answers };
  };

/** An improved answer drafted from the entry, approved and sent, with Jev's read of the pair stored. */
async function improved(db: Db, opts: { p?: number; text?: string; by?: string; read?: boolean } = {}) {
  const s = seed(db);
  ensureFts(db);
  reindexAll(db);
  const a = s.answer(opts.text ?? MFA_NEWER, { owner_approved_by: opts.by ?? "nikki.parker", created_at: "2026-10-19T09:00:00.000Z" });
  // D-566: only a sent answer is read and offered, so the package goes out first.
  s.ship([a.response_item_id]);
  if (opts.read !== false) await readInboxMatches(db, storingJudge(db, opts.p ?? 0.95), "t");
  return { ...s, a };
}

describe("carryApprovals: approved words become the next version (D-226)", () => {
  it("writes the entry's next version and keeps its approval, now the approver's", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    s.ship([s.a.response_item_id]);
    const r = carryApprovals(db);
    expect(r.revised).toEqual([{ content_item_id: s.entry.content_item_id, response_item_id: s.a.response_item_id, actor_id: "nikki.parker", version: 2 }]);
    const after = entryOf(db, s.entry.content_item_id);
    expect(after).toMatchObject({ content_text_or_reference: MFA_NEWER, version: 2, trust_status: "approved_trusted", approver_id: "nikki.parker" });
    const ledger = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, s.entry.content_item_id)).all();
    expect(ledger.map((l) => l.to_trust_status)).toEqual(["approved_trusted"]);
    expect(ledger[0].note).toContain("Version 2 approved as 3.1 in FAU collections");
    expect(db.select().from(content_item_versions).all().find((v) => v.version === 2)).toMatchObject({ actor_id: "nikki.parker", related_object_id: s.a.response_item_id });
    // The Inbox doesn't offer it again, and a second run changes nothing.
    expect(libraryInbox(db).open.find((c) => c.id === `response_item:${s.a.response_item_id}`)).toBeUndefined();
    expect(carryApprovals(db).revised).toHaveLength(0);
    // The answer that gave the words isn't told its cited entry changed: the change is its own words.
    expect(sourceChanges(db).filter((c) => c.response_item_id === s.a.response_item_id)).toEqual([]);
  });

  it("never carries a graphic: the next version is the answer's words alone (D-233)", async () => {
    const db = openDb(":memory:");
    const figure = "[[figure:0b9f2c7e-1d3a-4b5c-9e8f-7a6b5c4d3e2f]]";
    const s = await improved(db, { text: `${MFA_NEWER}\n\n${figure}` });
    s.ship([s.a.response_item_id]);
    expect(carryApprovals(db).revised).toHaveLength(1);
    const after = entryOf(db, s.entry.content_item_id);
    expect(after.content_text_or_reference).toBe(MFA_NEWER);
    expect(after.content_text_or_reference).not.toContain("[[figure:");
  });

  it("leaves it in the Inbox when Jev hasn't read the pair, read it as different, or someone else approved it", async () => {
    for (const opts of [{ read: false }, { p: 0.3 }, { by: "neil.writer" }]) {
      const db = openDb(":memory:");
      const s = await improved(db, opts);
      s.ship([s.a.response_item_id]);
      expect(carryApprovals(db).revised).toHaveLength(0);
      expect(entryOf(db, s.entry.content_item_id).version).toBe(s.entry.version);
    }
  });

  it("carries the general change and leaves the client's lines on the RFP (step 3)", async () => {
    const db = openDb(":memory:");
    const s = await improved(db, { text: `${MFA_NEWER} Florida Atlantic University staff use the same keys.` });
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "will_take", version: 2, client: "Florida Atlantic University" });
    s.ship([s.a.response_item_id]);
    expect(carryApprovals(db).revised).toHaveLength(1);
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ content_text_or_reference: MFA_NEWER, version: 2, trust_status: "approved_trusted" });
    const v2 = db.select().from(content_item_versions).all().find((v) => v.version === 2);
    expect(v2?.note).toContain("The lines naming Florida Atlantic University stayed on the RFP.");
    expect(takenFromRfps(db)[0].client).toBe("Florida Atlantic University");
  });

  it("finds the client by its short name too", async () => {
    const db = openDb(":memory:");
    const s = await improved(db, { text: `${MFA_NEWER} FAU staff use the same keys today.` });
    db.update(rfp_opportunities).set({ client_short_name: "FAU" }).where(eq(rfp_opportunities.rfp_id, s.rfp.rfp_id)).run();
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "will_take", client: "FAU" });
    s.ship([s.a.response_item_id]);
    carryApprovals(db);
    expect(entryOf(db, s.entry.content_item_id).content_text_or_reference).toBe(MFA_NEWER);
    expect(takenFromRfps(db)[0].client).toBe("FAU");
  });

  it("holds an answer written for the client throughout, and an entry written for one client", async () => {
    const db = openDb(":memory:");
    const s = await improved(db, { text: MFA_NEWER.replace("TSI requires", "For Florida Atlantic University, TSI requires") });
    s.ship([s.a.response_item_id]);
    expect(carryLine(db, s.a.response_item_id)).toBeNull();
    expect(carryApprovals(db).revised).toHaveLength(0);

    const db2 = openDb(":memory:");
    const t = await improved(db2, { text: `${MFA_NEWER} Florida Atlantic University staff use the same keys.` });
    setOneClient(db2, { content_item_id: t.entry.content_item_id, one_client: true, actor_id: "nikki.parker" });
    t.ship([t.a.response_item_id]);
    expect(carryApprovals(db2).revised).toHaveLength(0);
  });

  it("leaves it in the Inbox when the entry changed after it was drafted", async () => {
    const db2 = openDb(":memory:");
    const t = await improved(db2);
    editContentItem(db2, { content_item_id: t.entry.content_item_id, body: `${MFA} Reviewed yearly.`, actor_id: "nikki.parker" });
    t.ship([t.a.response_item_id]);
    expect(carryApprovals(db2).revised).toHaveLength(0);
  });

  it("respects Keep for this RFP only: a dismissed answer stays on its RFP", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    decideCandidate(db, { candidate_id: `response_item:${s.a.response_item_id}`, decision: { as: "dismiss" }, actor_id: "nikki.parker" });
    s.ship([s.a.response_item_id]);
    expect(carryApprovals(db).revised).toHaveLength(0);
    expect(db.select().from(workflow_events).all().some((e) => e.event_type === "content.edited")).toBe(false);
  });
});


describe("takenFromRfps and undoCarry", () => {
  it("lists what the library took, and the entry's owner can take it back as a new version", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    s.ship([s.a.response_item_id]);
    carryApprovals(db);
    const [t] = takenFromRfps(db);
    expect(t).toMatchObject({ content_item_id: s.entry.content_item_id, version: 2, rfp_name: "FAU collections", label: "3.1", by: "Nikki Parker", current: true });
    expect(t.parts.some((p) => p.kind === "add")).toBe(true);

    expect(undoCarry(db, { content_item_id: s.entry.content_item_id, version: 2, actor_id: "neil.writer" }).ok).toBe(false);
    expect(undoCarry(db, { content_item_id: s.entry.content_item_id, version: 2, actor_id: "nikki.parker" })).toEqual({ ok: true, message: "Took it back. Version 3 has the words from before." });
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ version: 3, content_text_or_reference: MFA, trust_status: "approved_trusted" });
    expect(takenFromRfps(db)[0].current).toBe(false);
    expect(undoCarry(db, { content_item_id: s.entry.content_item_id, version: 2, actor_id: "nikki.parker" }).ok).toBe(false);
    // Taking it back doesn't make the library take it again.
    expect(carryApprovals(db).revised).toHaveLength(0);
  });
});

describe("carryLine", () => {
  it("says the library will take the words, then that it took them; a kept answer says so", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "will_take", content_item_id: s.entry.content_item_id, version: 2, sent: true });
    s.ship([s.a.response_item_id]);
    carryApprovals(db);
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "took", version: 2 });

    const db2 = openDb(":memory:");
    const t = await improved(db2);
    decideCandidate(db2, { candidate_id: `response_item:${t.a.response_item_id}`, decision: { as: "dismiss", note: "Kept for this RFP only." }, actor_id: "nikki.parker" });
    expect(carryLine(db2, t.a.response_item_id)).toEqual({ state: "kept", candidate_id: `response_item:${t.a.response_item_id}` });
    expect(carryLine(db2, t.answer("Unrelated words about onboarding.").response_item_id)).toBeNull();
  });

  it("an answer added from the Inbox as a new entry says the library took it as that entry's first version", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    decideCandidate(db, { candidate_id: `response_item:${s.a.response_item_id}`, decision: { as: "new" }, actor_id: "nikki.parker" });
    const line = carryLine(db, s.a.response_item_id);
    expect(line).toMatchObject({ state: "took", version: 1, changed: false });
    expect(line && "content_item_id" in line && line.content_item_id).not.toBe(s.entry.content_item_id);
  });
});

describe("carryApprovals: new answers become entries (D-226 step 4)", () => {
  /** A new answer, with nothing close in the library, approved by a super admin and sent. */
  async function fresh(db: Db, opts: { text?: string; by?: string; question?: string } = {}) {
    const s = seed(db);
    person(db, "Connor Admin", "connor.admin", "super_admin");
    ensureFts(db);
    reindexAll(db);
    const a = s.answer(opts.text ?? DR, { owner_approved_by: opts.by ?? "connor.admin", created_at: "2026-10-19T09:00:00.000Z" });
    if (opts.question) db.update(requirements).set({ requirement_text: opts.question, normalized_requirement: opts.question.toLowerCase() }).where(eq(requirements.requirement_id, a.requirement_id)).run();
    s.ship([a.response_item_id]);
    await readInboxMatches(db, storingJudge(db, 0.95), "t");
    return { ...s, a };
  }

  it("adds the words as a new entry, approved on the condition that it was first used for this RFP", async () => {
    const db = openDb(":memory:");
    const s = await fresh(db, { question: "How often do you test disaster recovery?" });
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "will_add", title: "How often do you test disaster recovery?", sent: true, client: null, condition: "First used for FAU collections. Check it fits before reusing it." });
    s.ship([s.a.response_item_id]);
    const r = carryApprovals(db);
    expect(r.added).toHaveLength(1);
    expect(r.revised).toHaveLength(0);
    const added = entryOf(db, r.added[0].content_item_id);
    expect(added).toMatchObject({ title: "How often do you test disaster recovery?", content_text_or_reference: DR, version: 1, trust_status: "approved_with_conditions", origin: "rfp_answer", approver_id: "connor.admin" });
    const [ledger] = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, added.content_item_id)).all();
    expect(ledger.note).toContain("Approved as 3.1 in FAU collections by this person.");
    expect(ledger.note).toContain("Conditions: First used for FAU collections. Check it fits before reusing it.");
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "took", content_item_id: added.content_item_id, version: 1 });
    expect(libraryInbox(db).open.find((c) => c.id === `response_item:${s.a.response_item_id}`)).toBeUndefined();
    expect(carryApprovals(db).added).toHaveLength(0);
  });

  it("never adds a kept best guess, even filled in, nor an answer with a blank left: a person adds those (D-423)", async () => {
    const db = openDb(":memory:");
    const s = await fresh(db, { question: "How often do you test disaster recovery?" });
    const run = db
      .insert(ai_runs)
      .values({ correlation_id: "c", task_id: "AI-TASK-047", task_version: "1.0.0", kind: "generate", provider: "openai", model_id: "m", prompt_hash: "h", schema_version: "1", status: "ok" })
      .returning()
      .get();
    db.update(response_items).set({ ai_run_id: run.ai_run_id }).where(eq(response_items.response_item_id, s.a.response_item_id)).run();
    expect(carryLine(db, s.a.response_item_id)).toBeNull();
    db.update(response_items).set({ ai_run_id: null, response_text: `${DR} Restore time: [To confirm: How long does a restore take?]` }).where(eq(response_items.response_item_id, s.a.response_item_id)).run();
    expect(carryLine(db, s.a.response_item_id)).toBeNull();
    s.ship([s.a.response_item_id]);
    expect(carryApprovals(db).added).toHaveLength(0);
  });

  it("never adds an answer that still holds words a person added through Ask with no source (D-540)", async () => {
    const db = openDb(":memory:");
    const s = await fresh(db, { question: "How often do you test disaster recovery?" });
    const a = db.select().from(response_items).where(eq(response_items.response_item_id, s.a.response_item_id)).get()!;
    const words = DR.split(". ")[0];
    recordEvent(db, { correlation_id: "t", rfp_id: a.rfp_id, event_type: "response_item.edited", actor_type: "user", actor_id: "nikki.parker", related_object_type: "response_item", related_object_id: a.response_item_id, metadata: { requirement_id: a.requirement_id, version: a.version, added_words: { by: "Nikki Parker", words, heading: null } } });
    expect(carryLine(db, s.a.response_item_id)).toBeNull();
    s.ship([s.a.response_item_id]);
    expect(carryApprovals(db).added).toHaveLength(0);
  });

  it("adds an answer Jev read as different from the closest entry", async () => {
    const db = openDb(":memory:");
    person(db, "Connor Admin", "connor.admin", "super_admin");
    const s = await improved(db, { p: 0.3, by: "connor.admin" });
    s.ship([s.a.response_item_id]);
    const r = carryApprovals(db);
    expect(r.added).toHaveLength(1);
    expect(entryOf(db, s.entry.content_item_id).version).toBe(s.entry.version);
  });

  it("leaves it in the Inbox for a person when Jev hasn't read a close entry, the approver doesn't own the subject, or the question names the client", async () => {
    const unread = openDb(":memory:");
    person(unread, "Connor Admin", "connor.admin", "super_admin");
    const u = await improved(unread, { read: false, by: "connor.admin" });
    expect(carryLine(unread, u.a.response_item_id)).toBeNull();

    const writer = openDb(":memory:");
    const w = await fresh(writer, { by: "neil.writer" });
    w.ship([w.a.response_item_id]);
    expect(carryLine(writer, w.a.response_item_id)).toBeNull();
    expect(carryApprovals(writer).added).toHaveLength(0);

    const named = openDb(":memory:");
    const n = await fresh(named, { question: "How often does Florida Atlantic University's provider test disaster recovery?" });
    n.ship([n.a.response_item_id]);
    expect(carryApprovals(named).added).toHaveLength(0);
  });

  it("leaves the client's lines on the RFP, and holds an answer written for the client throughout", async () => {
    const db = openDb(":memory:");
    const s = await fresh(db, { text: `${DR} Florida Atlantic University joins the yearly test.` });
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "will_add", client: "Florida Atlantic University" });
    s.ship([s.a.response_item_id]);
    const [a] = carryApprovals(db).added;
    expect(entryOf(db, a.content_item_id).content_text_or_reference).toBe(DR);

    const db2 = openDb(":memory:");
    const t = await fresh(db2, { text: DR.replace("TSI tests", "For Florida Atlantic University, TSI tests") });
    t.ship([t.a.response_item_id]);
    expect(carryLine(db2, t.a.response_item_id)).toBeNull();
    expect(carryApprovals(db2).added).toHaveLength(0);
  });

  it("lists the added entry with what the library took, and taking it back archives it", async () => {
    const db = openDb(":memory:");
    const s = await fresh(db);
    s.ship([s.a.response_item_id]);
    const [a] = carryApprovals(db).added;
    const [t] = takenFromRfps(db);
    expect(t).toMatchObject({ content_item_id: a.content_item_id, version: 1, added: true, current: true, by: "Connor Admin", condition: "First used for FAU collections. Check it fits before reusing it." });
    expect(t.parts.every((p) => p.kind === "add")).toBe(true);
    expect(undoCarry(db, { content_item_id: a.content_item_id, version: 1, actor_id: "neil.writer" }).ok).toBe(false);
    expect(undoCarry(db, { content_item_id: a.content_item_id, version: 1, actor_id: "connor.admin" })).toEqual({ ok: true, message: "Took it back. The entry is archived, so drafting no longer uses it." });
    expect(entryOf(db, a.content_item_id)).toMatchObject({ trust_status: "archived", content_text_or_reference: DR });
    expect(takenFromRfps(db)[0].current).toBe(false);
    expect(carryLine(db, s.a.response_item_id)).toMatchObject({ state: "took", version: 1, archived: true });
    expect(carryApprovals(db).added).toHaveLength(0);
  });
});

describe("an owner for an entry the library added (D-226)", () => {
  it("suggests who answered it on the RFP, then who approved it, when the expert map has them for its topic; else the map", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    person(db, "Connor Admin", "connor.admin", "super_admin");
    const dana = person(db, "Dana Expert", "dana.expert");
    const pat = person(db, "Pat Answerer", "pat.answerer");
    ensureFts(db);
    reindexAll(db);
    const a = s.answer(DR, { owner_approved_by: "connor.admin", created_at: "2026-10-19T09:00:00.000Z" });
    s.ship([a.response_item_id]);
    await readInboxMatches(db, storingJudge(db, 0.95), "t");
    const [added] = carryApprovals(db).added;
    const entry = entryOf(db, added.content_item_id);
    const topic = entry.domain_tags![0];
    const row = () => takenFromRfps(db).find((t) => t.content_item_id === added.content_item_id)!;
    // Nobody on the map for its topic: the row says it has no owner, with nobody to suggest.
    expect(row().unowned).toEqual({ suggestion: null });
    // The map's owner for the topic.
    db.insert(domain_owners).values({ person_id: dana.person_id, domain: topic, role_type: "primary" }).run();
    expect(row().unowned?.suggestion).toMatchObject({ name: "Dana Expert", basis: "topic" });
    // A writer who owned the question isn't on the map: still the map's owner (D-042).
    db.update(requirements).set({ proposed_domain_owner_id: s.neil.person_id }).where(eq(requirements.requirement_id, a.requirement_id)).run();
    expect(row().unowned?.suggestion?.name).toBe("Dana Expert");
    // Whoever owned the question and is on the map for its topic comes first.
    db.insert(domain_owners).values({ person_id: pat.person_id, domain: topic, role_type: "backup" }).run();
    db.update(requirements).set({ proposed_domain_owner_id: pat.person_id }).where(eq(requirements.requirement_id, a.requirement_id)).run();
    const lead = row().unowned!.suggestion!;
    expect(lead).toMatchObject({ name: "Pat Answerer", basis: "rfp", rfp: { name: "FAU collections", how: "answered" } });
    expect(suggestedEntries(db, pat.person_id).map((e) => e.id)).toEqual([added.content_item_id]);
    // Make owner: the usual assignment, with the reason saying where the suggestion came from.
    expect(assignContentOwner(db, { content_item_id: added.content_item_id, owner_id: lead.person_id, actor_id: "connor.admin", reason: suggestionReason(lead) }).ok).toBe(true);
    expect(entryOf(db, added.content_item_id).owner_id).toBe(pat.person_id);
    expect(row().unowned).toBeNull();
    const [ev] = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.owner_assigned")).all();
    expect(JSON.stringify(ev)).toContain("Suggested from FAU collections: they answered it there");
    // The toast's Undo clears the owner again, and the row offers the same person.
    expect(assignContentOwner(db, { content_item_id: added.content_item_id, owner_id: null, actor_id: "connor.admin", reason: UNDO_REASON }).ok).toBe(true);
    expect(entryOf(db, added.content_item_id).owner_id).toBeNull();
    expect(row().unowned?.suggestion).toMatchObject({ person_id: pat.person_id, basis: "rfp" });
  });

  it("suggests the approver when they're on the map and the question's owner isn't", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const dana = person(db, "Dana Expert", "dana.expert");
    ensureFts(db);
    reindexAll(db);
    const a = s.answer(DR, { owner_approved_by: "dana.expert", created_at: "2026-10-19T09:00:00.000Z" });
    s.ship([a.response_item_id]);
    await readInboxMatches(db, storingJudge(db, 0.95), "t");
    const domain = libraryInbox(db).open.find((c) => c.id === `response_item:${a.response_item_id}`)!.domains[0];
    db.insert(domain_owners).values({ person_id: dana.person_id, domain, role_type: "approver" }).run();
    const [added] = carryApprovals(db).added;
    expect(takenFromRfps(db).find((t) => t.content_item_id === added.content_item_id)!.unowned?.suggestion).toMatchObject({ name: "Dana Expert", basis: "rfp", rfp: { how: "approved" } });
  });
});

describe("othersApprovals and confirmApprovals: other people's approvals as one batch (D-226 step 5)", () => {
  it("offers a writer's approvals to the entry's owner as one batch, and confirming takes them under the owner's name", async () => {
    const db = openDb(":memory:");
    const s = await improved(db, { by: "neil.writer" });
    s.ship([s.a.response_item_id]);
    expect(carryApprovals(db).revised).toHaveLength(0);
    expect(othersApprovals(db, "neil.writer")).toEqual([]);
    const [b] = othersApprovals(db, "nikki.parker");
    expect(b).toMatchObject({ approver_id: "neil.writer", person_id: s.neil.person_id, approver: "Neil Writer", rfp_id: s.rfp.rfp_id, rfp_name: "FAU collections", rfp_short: "FAU collections" });
    expect(b.items).toEqual([{ response_item_id: s.a.response_item_id, requirement_id: s.a.requirement_id, label: "3.1", text: expect.any(String), kind: "revise" }]);
    expect(b.items[0].text).not.toBe("");

    const r = confirmApprovals(db, { person_id: s.neil.person_id, rfp_id: s.rfp.rfp_id, actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "Confirmed. The library took 1 next version from FAU collections. Each can be taken back under Taken from RFPs." });
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ content_text_or_reference: MFA_NEWER, version: 2, trust_status: "approved_trusted", approver_id: "nikki.parker" });
    const [ledger] = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, s.entry.content_item_id)).all();
    expect(ledger).toMatchObject({ actor_id: "nikki.parker" });
    expect(ledger.note).toContain("Version 2 approved as 3.1 in FAU collections by Neil Writer and confirmed by this person.");
    expect(othersApprovals(db, "nikki.parker")).toEqual([]);
    expect(takenFromRfps(db)[0]).toMatchObject({ content_item_id: s.entry.content_item_id, version: 2, by: "Neil Writer and confirmed by Nikki Parker" });
    expect(confirmApprovals(db, { person_id: s.neil.person_id, rfp_id: s.rfp.rfp_id, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("offers each of many answers as it would offer it alone, and an older version of a question not at all", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    const plain = s.answer("TSI trains every collector for two weeks before the first call, then listens to calls each month.");
    const newer = db.insert(response_items).values({ ...plain, response_item_id: undefined, version: 2, response_text: DR }).returning().get();
    const ids = [s.a.response_item_id, plain.response_item_id, newer.response_item_id];
    const many = approvedCandidates(db, ids);
    expect([...many.keys()].sort()).toEqual([s.a.response_item_id, newer.response_item_id].sort());
    for (const id of ids) expect(many.get(id) ?? null).toEqual(approvedCandidate(db, id));
    // Asked alone, the older version still loses to the newer one nobody named.
    expect(approvedCandidate(db, plain.response_item_id)).toBeNull();
  });

  it("shows nobody a batch they couldn't confirm, and skips answers kept for their RFP", async () => {
    const db = openDb(":memory:");
    const s = await improved(db, { by: "neil.writer" });
    person(db, "Dana Writer", "dana.writer");
    s.ship([s.a.response_item_id]);
    expect(othersApprovals(db, "dana.writer")).toEqual([]);
    expect(confirmApprovals(db, { person_id: s.neil.person_id, rfp_id: s.rfp.rfp_id, actor_id: "dana.writer" }).ok).toBe(false);
    expect(entryOf(db, s.entry.content_item_id).version).toBe(s.entry.version);

    decideCandidate(db, { candidate_id: `response_item:${s.a.response_item_id}`, decision: { as: "dismiss", note: "Kept for this RFP only." }, actor_id: "nikki.parker" });
    expect(othersApprovals(db, "nikki.parker")).toEqual([]);
  });

  it("counts new entries and rechecks in the batch too", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    person(db, "Connor Admin", "connor.admin", "super_admin");
    ensureFts(db);
    reindexAll(db);
    const reused = s.answer(MFA, { owner_approved_by: "neil.writer" });
    const fresh = s.answer(DR, { owner_approved_by: "neil.writer", created_at: "2026-10-19T09:00:00.000Z" });
    s.ship([reused.response_item_id, fresh.response_item_id]);
    await readInboxMatches(db, storingJudge(db, 0.95), "t");
    expect(carryApprovals(db)).toMatchObject({ rechecked: [], revised: [], added: [] });
    const [b] = othersApprovals(db, "connor.admin");
    expect(b.items.map((i) => i.kind).sort()).toEqual(["add", "recheck"]);
    const r = confirmApprovals(db, { person_id: s.neil.person_id, rfp_id: s.rfp.rfp_id, actor_id: "connor.admin" });
    expect(r.ok && r.message).toBe("Confirmed. The library took 1 new entry, 1 recheck from FAU collections. Each can be taken back under Taken from RFPs.");
    expect(r.ok && r.report.added).toHaveLength(1);
    expect(entryOf(db, s.entry.content_item_id).last_reviewed_at! > REVIEWED).toBe(true);
  });
});

describe("entryTitle", () => {
  it("drops the RFP's numbering from a question, and nothing else", () => {
    expect(entryTitle("3.2.1 Describe your MFA.")).toBe("Describe your MFA.");
    expect(entryTitle("4. Describe your MFA.")).toBe("Describe your MFA.");
    expect(entryTitle("(b) Describe your MFA.")).toBe("Describe your MFA.");
    expect(entryTitle("2026 plans for MFA")).toBe("2026 plans for MFA");
    expect(entryTitle("24/7 support?")).toBe("24/7 support?");
  });

  it("keeps only the cells with the buyer's words from a spreadsheet row", () => {
    expect(entryTitle("=B18+1\tCompany's community diversity program\tN/A")).toBe("Company's community diversity program");
    expect(entryTitle("12\tYield Definition\tDefine how you calculate yield.\t[Vendor to complete]")).toBe("Yield Definition Define how you calculate yield.");
    expect(entryTitle("1.2\tYes/No\tDo you hold SOC 2?")).toBe("Do you hold SOC 2?");
    expect(entryTitle("Q12\tDescribe your SLA")).toBe("Describe your SLA");
    expect(entryTitle("24\t7\tSupport hours?")).toBe("Support hours?");
  });
});

describe("entryBody", () => {
  it("drops the one checked box the buyer's form drew before the answer, and keeps one inside it", () => {
    expect(entryBody("☒ TSI supports employee participation.")).toBe("TSI supports employee participation.");
    expect(entryBody("<p>[X] TSI supports it.</p>")).toBe("<p>TSI supports it.</p>");
    expect(entryBody("TSI marks ☒ on each form.")).toBe("TSI marks ☒ on each form.");
  });

  it("keeps every box when which one is marked is the answer, or the box is not checked", () => {
    for (const a of ["☐ Yes ☒ No", "<p>☐ Yes ☒ No</p>", "[ ] Yes [x] No", "□ Not applicable", "☒ Yes ☐ No"]) expect(entryBody(a)).toBe(a);
  });
});

describe("watching the loop (D-226 step 6)", () => {
  it("counts what the library took, what people took back and the approvals still made by hand", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    s.ship([s.a.response_item_id]);
    expect(loopHealth(db)).toMatchObject({ taken: { revise: 0, add: 0, recheck: 0 }, taken_back: 0, by_hand: 0 });
    carryApprovals(db);
    expect(loopHealth(db)).toMatchObject({ taken: { revise: 1, add: 0, recheck: 0 }, taken_back: 0, by_hand: 0, conflicts: 0, conflict_id: null });

    expect(undoCarry(db, { content_item_id: s.entry.content_item_id, version: 2, actor_id: "nikki.parker" }).ok).toBe(true);
    const other = db.insert(content_items).values({ title: "Do you test disaster recovery?", content_type: "atomic_answer", content_text_or_reference: DR, content_hash: contentHash("dr", DR), origin: "app", trust_status: "review_needed" }).returning().get();
    promoteContentItem(db, { content_item_id: other.content_item_id, to: "approved_trusted", actor_id: "nikki.parker" });
    // The take-back's own approval isn't one made by hand.
    expect(loopHealth(db)).toMatchObject({ taken: { revise: 1, add: 0, recheck: 0 }, taken_back: 1, by_hand: 1 });
    // A month on, none of it counts.
    expect(loopHealth(db, new Date("2026-12-01T00:00:00.000Z"))).toMatchObject({ taken: { revise: 0, add: 0, recheck: 0 }, taken_back: 0, by_hand: 0 });
  });

  it("has Jev read only the entries the library changed, and flags one that contradicts another", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    s.ship([s.a.response_item_id]);
    carryApprovals(db);
    const OPTIONAL = "Multi-factor authentication is optional for remote staff and is not used on client-facing systems at this time.";
    const rival = db.insert(content_items).values({ title: "Do you require multi-factor authentication?", content_type: "atomic_answer", content_text_or_reference: OPTIONAL, content_hash: contentHash("mfa2", OPTIONAL), origin: "app", trust_status: "approved_trusted" }).returning().get();
    const calls: string[] = [];
    const judge = storingJudge(db, 0.9);
    const read = await readContradictions(db, { judge: async (state, questions, o) => (calls.push(questions[0].id), judge(state, questions, { ...o, cache: true })) }, { since: "2026-10-01T00:00:00.000Z" });
    expect(read).toMatchObject({ entries: 1, judge_calls: 1, conflicts: 1, capped: false, failed: 0 });
    expect(calls).toHaveLength(1);
    const flagged = (id: string) => ((entryOf(db, id).metadata as { refine?: { conflicts_with?: Array<{ id: string }> } }).refine?.conflicts_with ?? []).map((c) => c.id);
    expect(flagged(s.entry.content_item_id)).toEqual([rival.content_item_id]);
    expect(entryOf(db, s.entry.content_item_id).trust_status).toBe("approved_trusted");
    expect(loopHealth(db)).toMatchObject({ conflicts: 1, conflict_id: s.entry.content_item_id });
    // Read again, it costs nothing: the verdict is cached for these words.
    expect((await readContradictions(db, { judge: async () => { throw new Error("no call expected"); } }, { since: "2026-10-01T00:00:00.000Z" })).judge_calls).toBe(0);
    // Nothing taken since: nothing read.
    expect(await readContradictions(db, { judge: async () => { throw new Error("no call expected"); } }, { since: "2026-10-23T00:00:00.000Z" })).toEqual({ entries: 0, judge_calls: 0, conflicts: 0, capped: false, failed: 0 });
  });

  it("says when Jev couldn't read, rather than reading as clean", async () => {
    const db = openDb(":memory:");
    const s = await improved(db);
    s.ship([s.a.response_item_id]);
    carryApprovals(db);
    const OPTIONAL = "Multi-factor authentication is optional for remote staff and is not used on client-facing systems at this time.";
    db.insert(content_items).values({ title: "Do you require multi-factor authentication?", content_type: "atomic_answer", content_text_or_reference: OPTIONAL, content_hash: contentHash("mfa2", OPTIONAL), origin: "app", trust_status: "approved_trusted" }).run();
    const read = await readContradictions(db, { judge: async () => { throw new Error("Jev is down"); } }, { since: "2026-10-01T00:00:00.000Z" });
    expect(read).toMatchObject({ entries: 1, conflicts: 0, failed: 1 });
    expect(read.failed).toBe(read.judge_calls);
  });
});

describe("a taken-back receipt and the entry the carry updated (D-572)", () => {
  it("take back, put back, take back: each take back gives the words before back", async () => {
    const { takeBackReceipt, putBackReceipt } = await import("@/lib/export/receipt-undo");
    const db = openDb(":memory:");
    const s = await improved(db);
    carryApprovals(db);
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ content_text_or_reference: MFA_NEWER, version: 2 });
    const receipt_id = db.select().from(submission_receipts).all()[0].submission_receipt_id;

    expect(takeBackReceipt(db, { receipt_id, actor_id: "connor.admin" })).toMatchObject({ ok: true });
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ content_text_or_reference: MFA, version: 3, trust_status: "approved_trusted" });
    expect(putBackReceipt(db, { receipt_id, actor_id: "connor.admin" })).toMatchObject({ ok: true });
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ content_text_or_reference: MFA_NEWER, version: 4 });
    // Taken from RFPs lists it once, at the put-back version, under the approver the library first took it from.
    const taken = takenFromRfps(db, new Date("2026-11-20T12:00:00.000Z")).filter((t) => t.content_item_id === s.entry.content_item_id);
    expect(taken).toHaveLength(1);
    expect(taken[0]).toMatchObject({ version: 4, current: true });
    expect(taken[0].by).not.toContain("Connor");

    const again = takeBackReceipt(db, { receipt_id, actor_id: "connor.admin" });
    expect(again).toMatchObject({ ok: true });
    expect(again.ok && again.message).toContain("the Library gave back 1 entry.");
    expect(entryOf(db, s.entry.content_item_id)).toMatchObject({ content_text_or_reference: MFA, version: 5, trust_status: "approved_trusted" });
    // The answer leaves From RFPs while the receipt stays taken back.
    expect(libraryInbox(db).open.find((c) => c.id === `response_item:${s.a.response_item_id}`)).toBeUndefined();
  });

  it("names an entry archived since as archived, not edited", async () => {
    const { takeBackReceipt } = await import("@/lib/export/receipt-undo");
    const db = openDb(":memory:");
    const s = await improved(db);
    carryApprovals(db);
    promoteContentItem(db, { content_item_id: s.entry.content_item_id, to: "archived", actor_id: "connor.admin", note: "Old" });
    const receipt_id = db.select().from(submission_receipts).all()[0].submission_receipt_id;
    const r = takeBackReceipt(db, { receipt_id, actor_id: "connor.admin" });
    expect(r.ok && r.message).toContain("stays: it was archived since.");
  });
});
