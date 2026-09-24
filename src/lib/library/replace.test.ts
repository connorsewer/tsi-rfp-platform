import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { contentHash, contentVersions, editContentItem } from "./edit";
import { applyReplace, previewReplace, replacePattern } from "./replace";

const NIKKI = "nikki.parker";

function seed() {
  const db: Db = openDb(":memory:");
  const add = (title: string, body: string, origin = "responsive_export") =>
    db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin }).returning().get().content_item_id;
  const a = add("Headcount", "Transworld Systems Inc. employs 4,000 people. Transworld Systems Inc. is based in Fort Washington.");
  const b = add("About Transworld Systems Inc.", "We were founded in 1970.");
  const c = add("Collections", "TSI collects for hospitals. Transworldly speaking, nothing else.");
  const f = add("Certificate", "Transworld Systems Inc. certificate of insurance.", "document_library");
  return { db, a, b, c, f, ids: [a, b, c, f] };
}

const body = (db: Db, id: string) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;

describe("replacePattern", () => {
  it("escapes the words, and whole word stops inside longer words", () => {
    expect("a.b axb".match(replacePattern({ find: "a.b" })!)).toEqual(["a.b"]);
    expect("Transworldly Transworld".match(replacePattern({ find: "transworld", wholeWord: true })!)).toEqual(["Transworld"]);
    expect("TSI tsi".match(replacePattern({ find: "TSI", matchCase: true })!)).toEqual(["TSI"]);
    expect(replacePattern({ find: "  " })).toBeNull();
  });
});

describe("find and replace", () => {
  it("previews every entry with the first place in context, approved ones first, and counts files apart", () => {
    const { db, a, b, ids } = seed();
    promoteContentItem(db, { content_item_id: a, to: "approved_trusted", actor_id: NIKKI });
    const p = previewReplace(db, { ids, find: "Transworld Systems Inc.", replace: "TSI", titles: true });
    if ("error" in p) throw new Error(p.error);
    expect(p).toMatchObject({ entries: 2, occurrences: 3, files: 1 });
    expect(p.matches.map((m) => [m.id, m.count, m.approved])).toEqual([
      [a, 2, true],
      [b, 1, false],
    ]);
    expect(p.matches[0].context).toEqual({ pre: "", hit: "Transworld Systems Inc.", post: " employs 4,000 people. Transworld Systems Inc. is based in…", where: "body" });
    expect(p.matches[1].context.where).toBe("title");
  });

  it("writes each picked entry's next version with the note, sends approved ones back to review, and leaves files alone", () => {
    const { db, a, b, f, ids } = seed();
    promoteContentItem(db, { content_item_id: a, to: "approved_trusted", actor_id: NIKKI });
    const p = previewReplace(db, { ids, find: "Transworld Systems Inc.", replace: "TSI", titles: true });
    if ("error" in p) throw new Error(p.error);
    const r = applyReplace(db, { find: "Transworld Systems Inc.", replace: "TSI", titles: true, items: [...p.matches.map((m) => ({ id: m.id, version: m.version })), { id: f, version: 1 }], note: "House style", actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 2, backToReview: 1 });
    expect(body(db, a)).toMatchObject({ content_text_or_reference: "TSI employs 4,000 people. TSI is based in Fort Washington.", trust_status: "review_needed", version: 2 });
    expect(body(db, b).title).toBe("About TSI");
    expect(body(db, f).content_text_or_reference).toMatch(/^Transworld/);
    expect(contentVersions(db, a).at(-1)).toMatchObject({ actor_id: NIKKI, note: "Replaced “Transworld Systems Inc.” with “TSI”. House style" });
  });

  it("leaves an entry someone saved since the preview, and names it", () => {
    const { db, a, b, ids } = seed();
    const p = previewReplace(db, { ids, find: "Transworld Systems Inc.", replace: "TSI", titles: true });
    if ("error" in p) throw new Error(p.error);
    editContentItem(db, { content_item_id: a, body: "Transworld Systems Inc. employs 4,500 people.", actor_id: "joana.x" });
    const r = applyReplace(db, { find: "Transworld Systems Inc.", replace: "TSI", titles: true, items: p.matches.map((m) => ({ id: m.id, version: m.version })), actor_id: NIKKI });
    expect(r).toMatchObject({ ok: true, changed: 1, stale: ["Headcount"] });
    expect(body(db, a).content_text_or_reference).toBe("Transworld Systems Inc. employs 4,500 people.");
    expect(body(db, b).title).toBe("About TSI");
  });

  it("treats a $ in the replacement as text", () => {
    const { db, c } = seed();
    const r = applyReplace(db, { find: "hospitals", replace: "$1 hospitals", items: [{ id: c, version: 1 }], actor_id: NIKKI });
    expect(r.ok).toBe(true);
    expect(body(db, c).content_text_or_reference).toBe("TSI collects for $1 hospitals. Transworldly speaking, nothing else.");
  });
});
