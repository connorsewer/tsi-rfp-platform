import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { ensureFts, indexContentItem, rawClient } from "@/lib/retrieve/fts";
import { searchContent } from "@/lib/retrieve/search";
import { contentDeletePreview, deleteContentItem, reapplyLibraryDeletes } from "./delete";

const NIKKI = "nikki.parker";

function add(db: Db, title: string, body: string, extra: Partial<typeof S.content_items.$inferInsert> = {}) {
  const row = db
    .insert(S.content_items)
    .values({
      title,
      content_type: "atomic_answer",
      content_text_or_reference: body,
      content_hash: `h-${title}`,
      origin: "responsive_export",
      origin_ref: `R-${title}`,
      trust_status: "approved_trusted",
      ...extra,
    })
    .returning()
    .get();
  indexContentItem(db, {
    content_item_id: row.content_item_id,
    title,
    body,
    tags: "",
  });
  return row;
}

describe("deleting a library entry (D-145)", () => {
  it("removes the entry, its copies and everything hanging off it, and search can't find it", () => {
    const db = openDb(":memory:");
    ensureFts(db);
    const junk = add(db, "Zebra junk question", "Zebra junk answer", {
      metadata: { file: { stored: "abc.pdf" } },
    });
    const copy = add(db, "Zebra junk question again", "Zebra junk answer", {
      metadata: { refine: { duplicate_of: junk.content_item_id } },
    });
    const keep = add(db, "Zebra approach", "We keep this one about zebras.");
    db.insert(S.content_item_versions)
      .values({
        content_item_id: junk.content_item_id,
        version: 1,
        title: "t",
        body: "b",
        content_hash: "h",
        actor_id: NIKKI,
        via: "app",
      })
      .run();
    db.insert(S.verification_ledger)
      .values({
        content_item_id: junk.content_item_id,
        from_trust_status: "imported_unreviewed",
        to_trust_status: "approved_trusted",
        actor_id: NIKKI,
      })
      .run();
    db.insert(S.content_embeddings)
      .values({
        owner_type: "item",
        owner_id: junk.content_item_id,
        content_item_id: junk.content_item_id,
        content_hash: "h",
        model: "m",
        dimensions: 1,
        vector: Buffer.alloc(4),
      })
      .run();
    db.insert(S.fact_links)
      .values({
        content_item_id: copy.content_item_id,
        fact_id: "F1",
        mention: "x",
        claim_text: "x",
        verdict: "green",
        content_hash: "h",
      })
      .run();

    const preview = contentDeletePreview(db, junk.content_item_id)!;
    expect(preview.folded.map((f) => f.content_item_id)).toEqual([copy.content_item_id]);
    expect(preview.goes.map((g) => g.label)).toEqual(expect.arrayContaining(["folded copy", "earlier version", "trust decision"]));

    expect(
      deleteContentItem(
        db,
        {
          content_item_id: junk.content_item_id,
          confirm: "nope",
          actor_id: NIKKI,
        },
        null,
      ).ok,
    ).toBe(false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rfx-lib-"));
    fs.writeFileSync(path.join(dir, "abc.pdf"), "pdf");
    expect(
      deleteContentItem(
        db,
        {
          content_item_id: junk.content_item_id,
          confirm: "delete",
          actor_id: NIKKI,
        },
        dir,
      ),
    ).toMatchObject({
      ok: true,
      deleted: [junk.content_item_id, copy.content_item_id],
    });
    expect(fs.existsSync(path.join(dir, "abc.pdf"))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });

    expect(
      db
        .select()
        .from(S.content_items)
        .all()
        .map((c) => c.content_item_id),
    ).toEqual([keep.content_item_id]);
    for (const t of [S.content_item_versions, S.verification_ledger, S.content_embeddings, S.fact_links]) expect(db.select().from(t).all()).toEqual([]);
    expect(searchContent(db, { query: "zebra", mode: "library" }).map((h) => h.content_item_id)).toEqual([keep.content_item_id]);
    expect(rawClient(db).prepare(`select count(*) as n from content_fts`).get()).toEqual({ n: 1 });
    const events = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "content.deleted")).all();
    expect(events).toHaveLength(2);
    expect(events.find((e) => e.related_object_id === junk.content_item_id)).toMatchObject({
      actor_id: NIKKI,
      related_object_id: junk.content_item_id,
      metadata: {
        title: "Zebra junk question",
        origin_ref: "R-Zebra junk question",
      },
    });

    // The same export row, imported again, doesn't bring it back.
    add(db, "Zebra junk question", "Zebra junk answer");
    expect(reapplyLibraryDeletes(db)).toBe(1);
    expect(db.select().from(S.content_items).all()).toHaveLength(1);
  });

  it("puts a required form it was attached to back to needing a file", () => {
    const db = openDb(":memory:");
    ensureFts(db);
    const doc = add(db, "W-9", "W-9 form", { content_type: "attachment" });
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor" }).returning().get();
    db.insert(S.required_artifacts)
      .values({
        rfp_id: rfp.rfp_id,
        name: "W-9",
        provided: true,
        content_item_id: doc.content_item_id,
        provided_by: NIKKI,
      })
      .run();
    expect(
      deleteContentItem(
        db,
        {
          content_item_id: doc.content_item_id,
          confirm: "delete",
          actor_id: NIKKI,
        },
        null,
      ).ok,
    ).toBe(true);
    expect(db.select().from(S.required_artifacts).get()).toMatchObject({
      provided: false,
      content_item_id: null,
    });
  });
});
