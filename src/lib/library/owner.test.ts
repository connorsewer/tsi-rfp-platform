import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { areaEntries, assignContentOwner } from "./owner";

function seed() {
  const db = openDb(":memory:");
  const item = db
    .insert(S.content_items)
    .values({ title: "MFA", content_type: "atomic_answer", content_text_or_reference: "We use MFA.", content_hash: "h", origin: "responsive_export" })
    .returning()
    .get();
  const dani = db.insert(S.people).values({ name: "Danielle Smathers" }).returning().get();
  return { db, id: item.content_item_id, dani: dani.person_id };
}

const events = (db: ReturnType<typeof openDb>, id: string) =>
  db.select().from(S.workflow_events).where(eq(S.workflow_events.related_object_id, id)).all();

describe("assignContentOwner", () => {
  it("sets the owner and writes one event naming the previous owner", () => {
    const { db, id, dani } = seed();
    expect(assignContentOwner(db, { content_item_id: id, owner_id: dani, actor_id: "nikki.parker", reason: "Owns info security" })).toEqual({ ok: true, owner_id: dani });
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()?.owner_id).toBe(dani);
    const [e] = events(db, id);
    expect(e).toMatchObject({ event_type: "content.owner_assigned", previous_state: null, new_state: dani, actor_type: "user", actor_id: "nikki.parker", reason: "Owns info security" });
  });

  it("clears an owner as its own recorded act", () => {
    const { db, id, dani } = seed();
    assignContentOwner(db, { content_item_id: id, owner_id: dani, actor_id: "nikki.parker" });
    expect(assignContentOwner(db, { content_item_id: id, owner_id: null, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(events(db, id).map((e) => [e.previous_state, e.new_state])).toEqual([
      [null, dani],
      [dani, null],
    ]);
  });

  it.each([
    ["an empty actor", { actor_id: " " }, /person/],
    ["an unknown person", { owner_id: "nobody" }, /roster/],
    ["an unknown item", { content_item_id: "nope" }, /No such/],
  ])("refuses %s and writes nothing", (_, patch, message) => {
    const { db, id, dani } = seed();
    const result = assignContentOwner(db, { content_item_id: id, owner_id: dani, actor_id: "nikki.parker", ...patch });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(message);
    expect(events(db, id)).toHaveLength(0);
  });

  it("finds the topic's entries a new area owner can take over: the old owner's and nobody's, not retired (audit A5-20)", () => {
    const { db, id, dani } = seed();
    const neil = db.insert(S.people).values({ name: "Neil Carter" }).returning().get().person_id;
    const add = (title: string, extra: Partial<typeof S.content_items.$inferInsert>) =>
      db.insert(S.content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: title, content_hash: title, origin: "responsive_export", domain_tags: ["information_security"], ...extra }).returning().get().content_item_id;
    const danis = add("Encryption", { owner_id: dani });
    const nobodys = add("Backups", {});
    add("Neil's", { owner_id: neil });
    add("Retired", { owner_id: dani, trust_status: "archived" });
    add("Other topic", { owner_id: dani, domain_tags: ["pricing"] });
    expect(areaEntries(db).of("information_security", dani).sort()).toEqual([danis, nobodys].sort());
    // The seeded entry has no topic, so it isn't in the area.
    expect(areaEntries(db).of("information_security", null)).not.toContain(id);
  });

  it("refuses a no-op so the log stays meaningful", () => {
    const { db, id, dani } = seed();
    assignContentOwner(db, { content_item_id: id, owner_id: dani, actor_id: "nikki.parker" });
    expect(assignContentOwner(db, { content_item_id: id, owner_id: dani, actor_id: "nikki.parker" }).ok).toBe(false);
    expect(events(db, id)).toHaveLength(1);
  });
});
