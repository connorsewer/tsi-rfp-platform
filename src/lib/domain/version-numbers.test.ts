import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { withdrawVersion } from "@/lib/draft/draft-undo";
import { editResponse, writeResponse } from "@/lib/review/states";

// D-613: a version number names one set of words forever. A version Undo withdrew keeps its number.
const DANA: Principal = { person_id: "p-dana", actor_id: "dana.lee", role: "writer", via: "button", correlation_id: "dana-1" };

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Bid", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const dana = db.insert(S.people).values({ name: "Dana Lee" }).returning().get().person_id;
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Q", normalized_requirement: "q", category: "general" }).returning().get();
  const version = (v: number, text: string) =>
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, version: v, response_text: text, status: "drafted" }).returning().get();
  const withdraw = (row: typeof S.response_items.$inferSelect) => withdrawVersion(db, row, { principal: DANA, reason: "Undo", status_before: null, link: {} });
  const versions = () => db.select().from(S.response_items).where(eq(S.response_items.requirement_id, q.requirement_id)).all().map((r) => [r.version, r.response_text]);
  return { db, rfp, q, dana, version, withdraw, versions };
}

describe("a version number names one set of words (D-613)", () => {
  it("an edit after Undo took the newest version takes a new number, not the withdrawn one", () => {
    const { db, dana, version, withdraw, versions } = seed();
    const v1 = version(1, "First words.");
    withdraw(version(2, "Words Undo took back."));
    const r = editResponse(db, { response_item_id: v1.response_item_id, response_text: "New words.", actor_id: dana });
    expect(r.ok).toBe(true);
    expect(versions()).toEqual([
      [1, "First words."],
      [3, "New words."],
    ]);
  });

  it("the first words after every version was withdrawn take the next number, not version 1 again", () => {
    const { db, rfp, q, dana, version, withdraw, versions } = seed();
    withdraw(version(1, "A draft Undo took back."));
    const r = writeResponse(db, { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Words a person wrote.", actor_id: dana });
    expect(r.ok).toBe(true);
    expect(versions()).toEqual([[2, "Words a person wrote."]]);
  });
});
