import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runAction } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, people, requirements, response_items, rfp_opportunities, submission_receipts, verification_ledger } from "@/lib/domain/schema";
import { ensureFts, reindexAll } from "@/lib/retrieve/fts";
import { ONLY_A_PERSON_APPROVES } from "./add-trust";
import { bulkTrustDecision } from "./bulk";
import { libraryInbox } from "./inbox";
import { undoCandidateBatch } from "./inbox-decide";
import { LIBRARY_ACTIONS } from "./library-actions";

/** D-643. A writer's Add approves sent words in the same press, one Undo takes both back, and AI never approves. */

const DR = "TSI tests disaster recovery twice a year with a full failover to the secondary data center in Kansas City, and restores critical systems within four hours.";

const press = (via: Principal["via"]): Principal => ({ person_id: "writer.one", actor_id: "writer.one", role: "writer", via, correlation_id: `c-${via}` });

function seed(db: Db, words = DR) {
  db.insert(people).values({ person_id: "writer.one", name: "Writer One" }).run();
  ensureFts(db);
  reindexAll(db);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Riverbend collections", issuer_name: "Riverbend Authority", line_of_business: "ARM" }).returning().get();
  const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "How often do you test disaster recovery?", normalized_requirement: "how often do you test disaster recovery?", category: "security", source_label: "3.1" }).returning().get();
  const answer = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: words, status: "approved", owner_approved_by: "writer.one", owner_approved_at: "2026-09-20T15:00:00Z" }).returning().get();
  db.insert(submission_receipts)
    .values({ rfp_id: rfp.rfp_id, submitted_at: "2026-09-22T12:00:00.000Z", submission_method: "portal", submitted_by: "writer.one", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: [answer.response_item_id], delivery_status: "submitted" })
    .run();
  return `response_item:${answer.response_item_id}`;
}

const entry = (db: Db, id: string) => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get();

describe("trust at Add (D-643)", () => {
  it("an outside agent never approves: asked to, it is refused and nothing is added; its plain Add stays unreviewed", async () => {
    const db = openDb(":memory:");
    const candidate_id = seed(db);
    const agent = press("mcp");
    const asked = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, agent, { candidate_id, as: "new", trust: "approve_as_sent" }, { db })) as { ok: boolean; message: string };
    expect(asked).toMatchObject({ ok: false, message: "Only a person approves words for the library, with Add on the page. Add them without trust instead." });
    expect(libraryInbox(db).open.map((c) => c.id)).toEqual([candidate_id]);
    const many = (await runAction(LIBRARY_ACTIONS.library_inbox_decide_many, agent, { ids: [candidate_id], as: "add", trust: "approve_as_sent" }, { db })) as { ok: boolean; message: string };
    expect(many).toMatchObject({ ok: false, message: ONLY_A_PERSON_APPROVES });
    expect(libraryInbox(db).open.map((c) => c.id)).toEqual([candidate_id]);

    const plain = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, agent, { candidate_id, as: "new" }, { db })) as { ok: boolean; id?: string };
    expect(plain.ok).toBe(true);
    expect(entry(db, plain.id!)).toMatchObject({ trust_status: "imported_unreviewed", writer_id: null });
    expect(db.select().from(verification_ledger).all()).toHaveLength(0);
  });

  it("a writer's Add approves the words as sent under their name, makes them the writer, and one Undo takes both back", async () => {
    const db = openDb(":memory:");
    const candidate_id = seed(db);
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id, as: "new", trust: "approve_as_sent" }, { db })) as { ok: boolean; id?: string; batch_id?: string; message: string };
    expect(r.ok).toBe(true);
    const row = entry(db, r.id!);
    expect(row).toMatchObject({ trust_status: "approved_with_conditions", approver_id: "writer.one", writer_id: "writer.one" });
    const [ledger] = db.select().from(verification_ledger).where(eq(verification_ledger.content_item_id, r.id!)).all();
    expect(ledger.note).toContain("Conditions: Approved as sent to Riverbend Authority, Sep 22, 2026.");
    expect(r.message).not.toMatch(/owner/);

    const back = undoCandidateBatch(db, press("button"), { batch_id: r.batch_id! });
    expect(back).toMatchObject({ ok: true, back: 1, kept: 0, message: "Put back 1 answer in From RFPs." });
    expect(libraryInbox(db).open.map((c) => c.id)).toEqual([candidate_id]);
    expect(entry(db, r.id!)).toBeUndefined();
    expect(db.select().from(verification_ledger).all()).toHaveLength(0);
  });

  it("an approval someone records after the press keeps the entry when the add is undone", async () => {
    const db = openDb(":memory:");
    const candidate_id = seed(db);
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id, as: "new" }, { db })) as { ok: boolean; id?: string; batch_id?: string };
    expect(bulkTrustDecision(db, { ids: [r.id!], choice: "approve_trusted", note: "Checked", actor_id: "writer.one" }).ok).toBe(true);
    const back = undoCandidateBatch(db, press("button"), { batch_id: r.batch_id! });
    expect(back).toMatchObject({ ok: false, kept: 1 });
    expect(entry(db, r.id!)?.trust_status).toBe("approved_trusted");
  });

  it.each([`${DR} Tests are run by the infrastructure team.`, "TSI tests disaster recovery every week."])("words changed before Add were not sent as they are, so they are added unreviewed: %s", async (text) => {
    const db = openDb(":memory:");
    const candidate_id = seed(db);
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id, as: "new", trust: "approve_as_sent", text }, { db })) as { ok: boolean; id?: string; message: string };
    expect(r).toMatchObject({ ok: true, message: "Added to the library, unreviewed: changed after it was sent." });
    expect(entry(db, r.id!)?.trust_status).toBe("imported_unreviewed");
    expect(db.select().from(verification_ledger).all()).toHaveLength(0);
  });

  it("spacing is not a change, and the day is the one the receipt naming this version went out", async () => {
    const db = openDb(":memory:");
    const candidate_id = seed(db);
    const rfp_id = db.select().from(rfp_opportunities).get()!.rfp_id;
    db.insert(submission_receipts)
      .values({ rfp_id, submitted_at: "2026-10-30T12:00:00.000Z", submission_method: "portal", submitted_by: "writer.one", confirmation_type: "portal_screen", evidence_references: [], shipped_response_item_ids: [], delivery_status: "submitted" })
      .run();
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id, as: "new", trust: "approve_as_sent", text: `  ${DR.replace(/ /g, "  ")}\n` }, { db })) as { ok: boolean; id?: string; message: string };
    expect(r).toMatchObject({ ok: true, message: "Added to the library, approved as sent to Riverbend Authority, Sep 22, 2026." });
    expect(entry(db, r.id!)?.trust_status).toBe("approved_with_conditions");
  });

  it("left unchosen, a writer's Add stays unreviewed and the writer is still named", async () => {
    const db = openDb(":memory:");
    const candidate_id = seed(db);
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id, as: "new" }, { db })) as { ok: boolean; id?: string };
    expect(entry(db, r.id!)).toMatchObject({ trust_status: "imported_unreviewed", writer_id: "writer.one" });
  });

  it("words the checks flag are still added, unreviewed, with why; Add many says how many it approved", async () => {
    const db = openDb(":memory:");
    const flagged = seed(db, "TSI is HITRUST certified and tests disaster recovery twice a year with a full failover to the secondary data center.");
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id: flagged, as: "new", trust: "approve_as_sent" }, { db })) as { ok: boolean; id?: string; message: string };
    expect(r.ok).toBe(true);
    expect(entry(db, r.id!)?.trust_status).toBe("imported_unreviewed");
    expect(r.message).toMatch(/^Added to the library, unreviewed: .+\.$/);

    const db2 = openDb(":memory:");
    const clean = seed(db2);
    const many = (await runAction(LIBRARY_ACTIONS.library_inbox_decide_many, press("button"), { ids: [clean], as: "add", trust: "approve_as_sent" }, { db: db2 })) as { ok: boolean; message: string };
    expect(many).toMatchObject({ ok: true, message: "Added 1. 1 approved as sent, under your name." });
  });
  it("a press that chose unreviewed says so, with where to approve it (Design MUST 1)", async () => {
    const one = openDb(":memory:");
    const r = (await runAction(LIBRARY_ACTIONS.library_inbox_decide, press("button"), { candidate_id: seed(one), as: "new", trust: "unreviewed" }, { db: one })) as { ok: boolean; id?: string; message: string };
    expect(r).toMatchObject({ ok: true, message: "Added to the library as unreviewed. Approve it on To review." });
    expect(entry(one, r.id!)?.trust_status).toBe("imported_unreviewed");
    const many = openDb(":memory:");
    const m = (await runAction(LIBRARY_ACTIONS.library_inbox_decide_many, press("button"), { ids: [seed(many)], as: "add", trust: "unreviewed" }, { db: many })) as { ok: boolean; message: string };
    expect(m).toMatchObject({ ok: true, message: "Added 1 as unreviewed. Approve it on To review." });
  });
});
