import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { contentHash } from "./edit";
import { isOneClient, oneClientSql, setOneClient } from "./one-client";

function seed(client_specific: boolean) {
  const db = openDb(":memory:");
  const title = "Describe your reporting.";
  const body = "We send CarMax a weekly report.";
  const hash = contentHash(title, body);
  const id = db
    .insert(content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: hash, origin: "responsive_export", metadata: { enrichment: { client_specific, content_hash: hash } } })
    .returning()
    .get().content_item_id;
  const row = () => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get()!;
  const inSql = () => db.all<{ id: string }>(sql.raw(`select content_item_id as id from content_items where ${oneClientSql()}`)).length === 1;
  return { db, id, row, inSql };
}

describe("one client or general (D-213)", () => {
  it("a person's word outranks the tagging pass's read, in code and in SQL, and clearing it goes back", () => {
    const { db, id, row, inSql } = seed(true);
    expect([isOneClient(row().metadata, row().content_hash), inSql()]).toEqual([true, true]);
    expect(setOneClient(db, { content_item_id: id, one_client: false, actor_id: "neil.brooks" })).toMatchObject({ ok: true, message: "Marked as general. Drafting ranks it as usual." });
    expect([isOneClient(row().metadata, row().content_hash), inSql()]).toEqual([false, false]);
    expect(setOneClient(db, { content_item_id: id, one_client: false, actor_id: "neil.brooks" }).ok).toBe(false);
    expect(setOneClient(db, { content_item_id: id, one_client: null, actor_id: "neil.brooks" })).toMatchObject({ ok: true });
    expect(row().metadata).not.toHaveProperty("one_client");
    expect(inSql()).toBe(true);
    expect(setOneClient(db, { content_item_id: id, one_client: null, actor_id: "neil.brooks" }).ok).toBe(false);
  });

  it("marks a general entry as one client's, and the read only counts on the text it read", () => {
    const { db, id, row, inSql } = seed(false);
    expect(inSql()).toBe(false);
    setOneClient(db, { content_item_id: id, one_client: true, actor_id: "neil.brooks" });
    expect([isOneClient(row().metadata, row().content_hash), inSql()]).toEqual([true, true]);
    expect(isOneClient({ enrichment: { client_specific: true, content_hash: "old" } }, "new")).toBe(false);
  });
});
