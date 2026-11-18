import { clearFixturePeople } from "@/test/people";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { rfpFrame } from "./frame";

describe("the RFP frame's roster", () => {
  it("lists people in name order, whatever order they were added in (Nikki, 10-07)", () => {
    const db = openDb(":memory:");
    clearFixturePeople(db);
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "WR Berkley", issuer_name: "WR Berkley" }).returning().get();
    for (const name of ["Ryan Miribedini", "aaron lowe", "Paul Goske", "Nikki Parker"]) db.insert(S.people).values({ name }).run();
    expect(rfpFrame(db, rfp.rfp_id)!.roster.map((p) => p.name)).toEqual(["aaron lowe", "Nikki Parker", "Paul Goske", "Ryan Miribedini"]);
  });
});
