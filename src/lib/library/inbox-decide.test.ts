import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, rfp_opportunities, sme_questions, submission_receipts, workflow_events } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { contentHash } from "@/lib/retrieve/import";
import { decideCandidate, decidedIds, libraryInbox } from "./inbox";
import { setRefreshScheduler, type Step } from "./held-matches";
import { decideCandidates, undoCandidateBatch } from "./inbox-decide";

/**
 * D-566. Many From RFPs answers decided at once, and the Undo that takes a decision back, alone or in a batch. Also
 * where Ask's Undo this turn is verified for library_inbox_decide and library_inbox_decide_many (`undo.test.ts`).
 */

const MFA = "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using an authenticator app or hardware key.";
const MFA_NEWER =
  "TSI requires multi-factor authentication for every workforce login, including remote access, privileged accounts and all client-facing systems, using phishing-resistant FIDO2 hardware keys since January 2026.";
const DR = "TSI tests disaster recovery twice a year with a full failover to the secondary data center in Kansas City, and restores critical systems within four hours.";
const SITE = "Our secondary data center is in Kansas City, Missouri, 180 miles from the primary site.";

const WRITER: Principal = { person_id: "p-writer", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "undo-1" };

function seed(db: Db) {
  db.insert(people).values({ person_id: WRITER.actor_id, name: "Writer One" }).run();
  const entry = db
    .insert(content_items)
    .values({ title: "Do you require multi-factor authentication?", content_type: "atomic_answer", content_text_or_reference: MFA, content_hash: contentHash("mfa", MFA), origin: "responsive_export", trust_status: "approved_trusted", domain_tags: ["information_security"] })
    .returning()
    .get();
  ensureFts(db);
  reindexAll(db);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Riverbend collections", issuer_name: "Riverbend Authority", line_of_business: "ARM" }).returning().get();
  const q = (i: number, text: string) =>
    db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "security", source_label: `3.${i + 1}` }).returning().get();
  const answer = (req: { requirement_id: string }, text: string) =>
    db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: text, status: "approved", owner_approved_by: "writer.one", owner_approved_at: "2026-09-20T15:00:00Z", source_content_item_ids: [entry.content_item_id] }).returning().get();
  const newer = answer(q(0, "Do you enforce multi-factor authentication for remote access?"), MFA_NEWER);
  // Names the client, so a bulk Add leaves it for a look.
  const dr = answer(q(1, "How often do you test disaster recovery?"), `${DR} Riverbend data is included in every test.`);
  const qSme = q(2, "Where is your secondary data center?");
  const sme = db.insert(people).values({ name: "Expert One" }).returning().get();
  const smeQ = db
    .insert(sme_questions)
    .values({ rfp_id: rfp.rfp_id, requirement_id: qSme.requirement_id, domain: "information_security", sme_person_id: sme.person_id, subject: "Secondary site", body: "Where?", status: "answered", answer_text: SITE, answered_at: "2026-09-21T10:00:00Z" })
    .returning()
    .get();
  db.insert(submission_receipts)
    .values({ rfp_id: rfp.rfp_id, submitted_at: "2026-09-22T12:00:00.000Z", submission_method: "portal", submitted_by: "writer.one", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: [newer.response_item_id, dr.response_item_id], delivery_status: "submitted" })
    .run();
  return {
    entry,
    rfp,
    ids: { newer: `response_item:${newer.response_item_id}`, dr: `response_item:${dr.response_item_id}`, sme: `sme_question:${smeQ.sme_question_id}` },
  };
}

const offered = (db: Db) => libraryInbox(db).open.map((c) => c.id).sort();
const item = (db: Db, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get();

describe("decideCandidates", () => {
  it.each(["sme", "newer"] as const)("after Undo the page offers the %s answer at once, before the background pass has run", async (which) => {
    const db = openDb(":memory:");
    const id = seed(db).ids[which];
    const r = await decideCandidates(db, { ids: [id], as: "add", actor_id: "writer.one", anyway: true });
    // The pass works the answer's match out against the library with the add in it.
    expect(offered(db)).not.toContain(id);
    const restore = setRefreshScheduler(() => {});
    try {
      undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" });
      expect(offered(db)).toContain(id);
    } finally {
      setRefreshScheduler(restore);
    }
  });

  it("after Undo the page offers an answer in the same words, also when the background pass had matched it with the add in it", async () => {
    const db = openDb(":memory:");
    const { entry, rfp, ids } = seed(db);
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 9, requirement_text: "Where is your secondary data center located?", normalized_requirement: "where", category: "security", source_label: "3.9" }).returning().get();
    const twin = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: SITE, status: "approved", owner_approved_by: "writer.one", owner_approved_at: "2026-09-20T15:00:00Z", source_content_item_ids: [] }).returning().get();
    const receipt = db.select().from(submission_receipts).get()!;
    db.update(submission_receipts).set({ shipped_response_item_ids: [...(receipt.shipped_response_item_ids ?? []), twin.response_item_id] }).run();
    const twinId = `response_item:${twin.response_item_id}`;
    expect(offered(db)).toContain(twinId);
    const steps: Step[] = [];
    const restore = setRefreshScheduler((step) => steps.push(step));
    try {
      // Another change starts a pass, and the add comes before the pass has run.
      db.update(content_items).set({ title: "Is multi-factor authentication required?" }).where(eq(content_items.content_item_id, entry.content_item_id)).run();
      offered(db);
      const r = decideCandidate(db, { candidate_id: ids.sme, decision: { as: "new" }, actor_id: "writer.one" });
      expect(r.ok).toBe(true);
      steps.shift()!();
      undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" });
      expect(offered(db)).toContain(twinId);
    } finally {
      setRefreshScheduler(restore);
    }
  });

  it("never offers an answer as the next version of an entry that has left the library", () => {
    const db = openDb(":memory:");
    const { entry, ids } = seed(db);
    const candidate = () => libraryInbox(db).open.find((c) => c.id === ids.newer);
    expect(candidate()?.kind).toBe("revise");
    const restore = setRefreshScheduler(() => {});
    try {
      db.update(content_items).set({ trust_status: "archived" }).where(eq(content_items.content_item_id, entry.content_item_id)).run();
      expect(candidate()).toMatchObject({ kind: "create", match: null });
    } finally {
      setRefreshScheduler(restore);
    }
  });

  it("rejects many in one batch, says where they stay, and one Undo offers them all again", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const all = offered(db);
    expect(all).toEqual(Object.values(s.ids).sort());

    const r = await decideCandidates(db, { ids: all, as: "reject", note: "Not worth reusing", actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, changed: 3, held: [], message: "Rejected 3 answers from Riverbend collections. They stay on the RFP." });
    expect(offered(db)).toEqual([]);
    const events = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.candidate_dismissed")).all();
    expect(events).toHaveLength(3);
    // One batch, the reason on each, and no RFP of its own, so a closed bid never holds its Undo.
    expect(new Set(events.map((e) => e.correlation_id))).toEqual(new Set([r.ok ? r.batch_id : ""]));
    expect(events.every((e) => e.reason === "Not worth reusing" && e.rfp_id === null)).toBe(true);

    const back = undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" });
    expect(back).toMatchObject({ ok: true, back: 3, kept: 0, message: "Put back 3 answers in From RFPs." });
    expect(offered(db)).toEqual(all);
    expect(undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" })).toMatchObject({ ok: false, message: "That change was already undone." });
  });

  it("adds many, holds the ones to look at with why, and an update added anyway is the entry's next version", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = await decideCandidates(db, { ids: offered(db), as: "add", actor_id: "writer.one" });
    expect(r).toMatchObject({
      ok: true,
      changed: 1,
      held: expect.arrayContaining([
        { id: s.ids.dr, why: "It names Riverbend Authority." },
        { id: s.ids.newer, why: 'Nobody has read whether it is the same answer as "Do you require multi-factor authentication?".' },
      ]),
      message: "Added 1. It is in To review. 2 need a look first.",
    });
    const created = db.select().from(content_items).where(eq(content_items.content_text_or_reference, SITE)).get()!;
    expect(created.trust_status).toBe("imported_unreviewed");
    expect(offered(db)).toEqual([s.ids.newer, s.ids.dr].sort());

    const anyway = await decideCandidates(db, { ids: [s.ids.newer], as: "add", anyway: true, actor_id: "writer.one" });
    expect(anyway).toMatchObject({ ok: true, changed: 1, message: "Saved 1 as a new version. It is in To review." });
    expect(item(db, s.entry.content_item_id)).toMatchObject({ version: 2, content_text_or_reference: MFA_NEWER, trust_status: "review_needed" });

    // Each batch has its own Undo: the entry gets its words and its trust back as a new version; the added entry is gone.
    expect(undoCandidateBatch(db, WRITER, { batch_id: anyway.ok ? anyway.batch_id : "" })).toMatchObject({ ok: true, back: 1, kept: 0 });
    expect(item(db, s.entry.content_item_id)).toMatchObject({ version: 3, content_text_or_reference: MFA, trust_status: "approved_trusted" });
    expect(undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" })).toMatchObject({ ok: true, back: 1, kept: 0 });
    expect(item(db, created.content_item_id)).toBeUndefined();
    expect(offered(db)).toEqual(Object.values(s.ids).sort());
    // The content.deleted it wrote carries no origin, so no later import erases the same answer again.
    const deleted = db.select().from(workflow_events).where(eq(workflow_events.event_type, "content.deleted")).get()!;
    expect(deleted.metadata).not.toHaveProperty("origin");
  });

  it("adds a held answer anyway, and records the vouch on a flagged claim", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = await decideCandidates(db, { ids: [s.ids.dr], as: "add", anyway: true, actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, changed: 1, held: [], message: "Added 1. It is in To review." });
    expect(offered(db)).not.toContain(s.ids.dr);
  });

  it("only holds answers, never refuses: a pick that is all held still says why", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = await decideCandidates(db, { ids: [s.ids.dr], as: "add", actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, changed: 0, held: [{ id: s.ids.dr }], message: "1 needs a look first." });
  });

  it("says which picks someone else decided first", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    expect(decideCandidate(db, { candidate_id: s.ids.sme, decision: { as: "dismiss" }, actor_id: "writer.one" }).ok).toBe(true);
    const r = await decideCandidates(db, { ids: [s.ids.sme, s.ids.newer], as: "reject", actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, changed: 1, already: 1, message: "Rejected 1 answer from Riverbend collections. It stays on the RFP. 1 was already decided." });
  });

  it("leaves an added entry an answer cited since, and says why, while the rest come back", async () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = await decideCandidates(db, { ids: [s.ids.sme, s.ids.newer], as: "add", anyway: true, actor_id: "writer.one" });
    const created = db.select().from(content_items).where(eq(content_items.content_text_or_reference, SITE)).get()!;
    db.update(response_items).set({ source_content_item_ids: [created.content_item_id] }).where(eq(response_items.response_text, MFA_NEWER)).run();
    const back = undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" });
    expect(back).toMatchObject({ ok: true, back: 1, kept: 1, message: "Put back 1 answer in From RFPs. 1 stays: an answer cited it." });
    expect(item(db, s.entry.content_item_id)).toMatchObject({ version: 3, content_text_or_reference: MFA });
    expect(item(db, created.content_item_id)).toBeDefined();
    expect(offered(db)).toContain(s.ids.newer);
  });
});

describe("decideCandidate", () => {
  it("is a batch of one, so a single decision has Undo, and an undone decision no longer counts as decided", () => {
    const db = openDb(":memory:");
    const s = seed(db);
    const r = decideCandidate(db, { candidate_id: s.ids.sme, decision: { as: "dismiss", note: "Already in the library" }, actor_id: "writer.one" });
    expect(r).toMatchObject({ ok: true, message: "Rejected. The library is unchanged." });
    expect(decidedIds(db).has(s.ids.sme)).toBe(true);
    expect(undoCandidateBatch(db, WRITER, { batch_id: r.ok ? r.batch_id : "" })).toMatchObject({ ok: true, message: "Put back 1 answer in From RFPs." });
    expect(decidedIds(db).has(s.ids.sme)).toBe(false);
    expect(offered(db)).toContain(s.ids.sme);
  });
});
