import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { fact_values, facts_registry, people } from "@/lib/domain/schema";
import { filterFacts, sortFacts } from "@/lib/facts/registry-list";
import { libraryFactRows } from "@/lib/facts/registry-rows";
import { confirmFact, setFactOwner } from "@/lib/facts/stewardship";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { tableCsv, tableMarkdown } from "@/lib/export/table";
import { filterRows, parseLibraryParams, sortRows } from "./facets";
import { LIBRARY_TABS, libraryTable } from "./downloads";
import { loadLibraryRows } from "./load";
import { ownerSuggestions } from "./owner-suggest";
import { reviewQueue } from "./review-queue";

const db = openDb(":memory:");
seedUiFixture(db);
const now = new Date("2026-11-12T15:00:00Z");

describe("libraryTable: each file holds what its tab shows", () => {
  it("Entries keeps the CSV columns people already use, and follows the list's filters and sort", () => {
    const q = new URLSearchParams({ trust: "review_needed", sort: "title" });
    const t = libraryTable(db, "entries", q, now);
    const { filters, sort } = parseLibraryParams(q);
    const shown = sortRows(filterRows(loadLibraryRows(db), filters, now), sort ?? "used");
    expect(t.rows.map((r) => r.id)).toEqual(shown.map((r) => r.id));
    expect(tableCsv(t).split("\r\n")[0]).toBe("﻿Title,Answer,Trust,Topic,Line of business,Used,Last used,Last reviewed,Expert,Origin,Origin reference,Type,Length,Id");
  });

  it("To review lists the queue for the same view, in its order", () => {
    for (const v of ["all", "returned", "first"] as const) {
      const t = libraryTable(db, "review", new URLSearchParams(v === "all" ? {} : { v }), now);
      expect(t.rows.map((r) => r.id)).toEqual(reviewQueue(db, v).rows.map((r) => r.id));
    }
  });

  it("Facts holds the rows the page shows for the same address, in its order, with who keeps each (D-534)", () => {
    const fdb = openDb(":memory:");
    const fact = (fact_id: string, label: string, value_text: string) => fdb.insert(facts_registry).values({ fact_id, label, value_text, source: "registry", governance: "verified", as_of: "2026-01-01" }).run();
    fact("sites", "Sites", "20+");
    fact("staff", "Employees", "10,000+");
    fact("formula", "=HYPERLINK(1)", "1");
    const neil = fdb.insert(people).values({ name: "Neil Brooks" }).returning().get();
    setFactOwner(fdb, { fact_id: "sites", owner_id: neil.person_id, backup_id: null, review_every_days: 30, actor_id: "nikki.parker" });
    setFactOwner(fdb, { fact_id: "staff", owner_id: neil.person_id, backup_id: null, review_every_days: 365, actor_id: "nikki.parker" });
    confirmFact(fdb, { fact_id: "staff", on: "2026-02-01", actor_id: "nikki.parker" });
    // D-547: a company's own value sits in its column; a company that reads TSI's value has an empty cell.
    fdb.insert(fact_values).values({ fact_id: "sites", scope: "entity", scope_id: "TSI_CANADA", value_text: "2", value_number: 2, set_by: "nikki.parker" }).run();

    const t = libraryTable(fdb, "facts", new URLSearchParams({ owner: neil.person_id, sort: "next" }), now);
    const page = sortFacts(filterFacts(libraryFactRows(fdb), { owner: neil.person_id }), "next");
    expect(t.rows.map((r) => r.id)).toEqual(page.map((r) => r.fact_id));
    const lines = tableCsv(t).replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines[0]).toBe("Fact,Value,Unit,TSI Canada,DebtNext,VetVantage,Source,Note,Proof,Expert,Backup,Last checked,Checked by,Cycle,Next check,State,Id");
    expect(lines[1]).toBe("Sites,20+,,2,,,registry,,Verified,Neil Brooks,,2026-01-01,,Every month,2026-01-31,Due for a check,sites");
    expect(lines[2]).toMatch(/^Employees,"10,000\+",.*,Neil Brooks,,2026-02-01,Nikki Parker,Every year,2027-02-01,Checked,staff$/);
    // A label that would run as a formula in Excel is kept as text.
    expect(tableCsv(libraryTable(fdb, "facts", new URLSearchParams({ owner: "none" }), now))).toContain("'=HYPERLINK(1)");
  });

  it("Owners lists every suggested entry, the same count the page shows", () => {
    const t = libraryTable(db, "owners", undefined, now);
    expect(t.rows.filter((r) => r.id).length).toBe(ownerSuggestions(db, now).suggested);
  });

  it("every tab writes both files with a dated name", () => {
    for (const tab of LIBRARY_TABS) {
      const t = libraryTable(db, tab, undefined, now);
      expect(t.file).toMatch(/^tsi-library-[a-z-]+-2026-11-1[12]$/);
      expect(tableMarkdown(t).startsWith(`# ${t.title}\n`)).toBe(true);
      expect(tableCsv(t).split("\r\n").length).toBe(t.rows.length + 2);
    }
  });
});
