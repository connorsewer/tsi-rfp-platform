import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/domain/db", async (orig) => {
  const real = await orig<typeof import("@/lib/domain/db")>();
  const db = real.openDb(":memory:");
  return { ...real, getDb: () => db };
});

import { getDb } from "@/lib/domain/db";
import { fact_values, facts_registry, people } from "@/lib/domain/schema";
import { filterFacts, sortFacts } from "@/lib/facts/registry-list";
import { libraryFactRows } from "@/lib/facts/registry-rows";
import { confirmFact, setFactOwner } from "@/lib/facts/stewardship";
import { GET } from "./route";

const get = (q: string) => GET(new NextRequest(`http://localhost/content/facts/export${q}`));
const csvRows = async (q: string) =>
  (await (await get(q)).text())
    .replace(/^﻿/, "")
    .trim()
    .split("\r\n")
    .slice(1);

describe("/content/facts/export (D-534)", () => {
  it("holds exactly the rows the page shows for the same URL, in the same order, with who keeps each", async () => {
    const db = getDb();
    const fact = (fact_id: string, label: string, value_text: string) => db.insert(facts_registry).values({ fact_id, label, value_text, source: "registry", governance: "verified", as_of: "2026-01-01" }).run();
    fact("sites", "Sites", "20+");
    fact("staff", "Employees", "10,000+");
    fact("formula", "=HYPERLINK(1)", "1");
    const neil = db.insert(people).values({ name: "Neil Brooks" }).returning().get();
    setFactOwner(db, { fact_id: "sites", owner_id: neil.person_id, backup_id: null, review_every_days: 30, actor_id: "nikki.parker" });
    setFactOwner(db, { fact_id: "staff", owner_id: neil.person_id, backup_id: null, review_every_days: 365, actor_id: "nikki.parker" });
    confirmFact(db, { fact_id: "staff", on: "2026-02-01", actor_id: "nikki.parker" });
    // D-547: a company's own value sits in its column; a company that reads TSI's value has an empty cell.
    db.insert(fact_values).values({ fact_id: "sites", scope: "entity", scope_id: "TSI_CANADA", value_text: "2", value_number: 2, set_by: "nikki.parker" }).run();

    const q = `?owner=${neil.person_id}&sort=next`;
    const page = sortFacts(filterFacts(libraryFactRows(db), { owner: neil.person_id }), "next");
    const lines = await csvRows(q);
    expect(lines.map((l) => l.split(",").at(-1))).toEqual(page.map((r) => r.fact_id));
    expect(lines[0]).toBe("Sites,20+,,2,,,registry,,Verified,Neil Brooks,,2026-01-01,,Every month,2026-01-31,Due for a check,sites");
    expect(lines[1]).toMatch(/^Employees,"10,000\+",.*,Neil Brooks,,2026-02-01,Nikki Parker,Every year,2027-02-01,Checked,staff$/);

    // A label that would run as a formula in Excel is kept as text.
    expect((await csvRows("?owner=none")).join("\n")).toContain("'=HYPERLINK(1)");
    const res = await get("");
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="tsi-facts-\d{4}-\d{2}-\d{2}\.csv"/);
  });
});
