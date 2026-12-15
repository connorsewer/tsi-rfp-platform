import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { editResponse, writeResponse } from "@/lib/review/states";

// D-628 (rule 30): an edit keeps the version's sources, and a source a person cites that the version never had is marked as theirs.
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values({ person_id: "ana.ruiz", name: "Ana Ruiz" }).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor County", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 1, source_label: "3.1", requirement_text: "Describe your call recording.", normalized_requirement: "3.1", category: "security" }).returning().get();
  const entry = (title: string) => db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: `${title} text.`, content_hash: title, trust_status: "approved_trusted", origin: "library_doc" }).returning().get();
  const [cited, read, outside] = [entry("Call recording"), entry("Data retention"), entry("Disaster recovery")];
  const source_set = [cited, read].map((e, i) => ({ content_item_id: e.content_item_id, content_hash: e.content_hash, rank: i + 1, lexical_rank: i + 1, score: null, title: e.title, trust_status: e.trust_status, usage_count: 0 }));
  db.insert(S.retrieval_snapshots).values({ retrieval_snapshot_id: "snap-1", rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, query: "call recording", source_set }).run();
  const v1 = db
    .insert(S.response_items)
    .values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: `Every call is recorded. [${cited.content_item_id}]`, status: "drafted", source_content_item_ids: [cited.content_item_id], retrieval_snapshot_id: "snap-1" })
    .returning()
    .get();
  const edited = () => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.edited")).orderBy(S.workflow_events.sequence).all().at(-1)!;
  return { db, rfp, q, v1, cited, read, outside, edited };
}

describe("an edit's sources (D-628)", () => {
  it("keeps the version's sources, and names none as the person's when every citation was in the draft's set", () => {
    const { db, v1, cited, read, edited } = setup();
    const r = editResponse(db, { response_item_id: v1.response_item_id, response_text: `Every call is recorded and kept. [${cited.content_item_id}; ${read.content_item_id}]`, actor_id: "ana.ruiz" });
    expect(r.ok && r.response_item.source_content_item_ids).toEqual([cited.content_item_id]);
    expect(r.ok && r.response_item.retrieval_snapshot_id).toBe("snap-1");
    expect(edited().metadata).not.toHaveProperty("added_sources");
  });

  it("marks a citation the version never had as the person's, and still saves the edit", () => {
    const { db, v1, cited, outside, edited } = setup();
    const r = editResponse(db, { response_item_id: v1.response_item_id, response_text: `Every call is recorded. [${cited.content_item_id}] Backups run nightly. [${outside.content_item_id}]`, actor_id: "ana.ruiz" });
    expect(r.ok).toBe(true);
    expect(r.ok && r.response_item.source_content_item_ids).toEqual([cited.content_item_id]);
    expect(edited()).toMatchObject({ actor_id: "ana.ruiz", metadata: { added_sources: [outside.content_item_id] } });

    // The next edit keeps it without naming it again: it is already in the words.
    const again = editResponse(db, { response_item_id: r.ok ? r.response_item.response_item_id : "", response_text: `Every call is recorded. [${cited.content_item_id}] Backups run every night. [${outside.content_item_id}]`, actor_id: "ana.ruiz" });
    expect(again.ok).toBe(true);
    expect(edited().metadata).not.toHaveProperty("added_sources");
  });

  it("marks every citation in an answer a person wrote with no draft as theirs", () => {
    const { db, rfp, outside } = setup();
    const q2 = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 2, source_label: "3.2", requirement_text: "Describe backups.", normalized_requirement: "3.2", category: "security" }).returning().get();
    expect(writeResponse(db, { rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, response_text: `Backups run nightly. [${outside.content_item_id}]`, actor_id: "ana.ruiz" }).ok).toBe(true);
    const written = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "response_item.written")).get()!;
    expect(written.metadata).toMatchObject({ added_sources: [outside.content_item_id] });
  });
});
