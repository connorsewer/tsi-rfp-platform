import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { fact_stewardship, people } from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { tableCsv, tableMarkdown } from "@/lib/export/table";
import { registryOverlayView } from "@/lib/governance/registry";
import { teamDay } from "@/lib/time/days";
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
    expect(tableCsv(t).split("\r\n")[0]).toBe("﻿Title,Answer,Trust,Topic,Line of business,Used,Last used,Last reviewed,Owner,Origin,Origin reference,Type,Length,Id");
  });

  it("To review lists the queue for the same view, in its order", () => {
    for (const v of ["all", "returned", "first"] as const) {
      const t = libraryTable(db, "review", new URLSearchParams(v === "all" ? {} : { v }), now);
      expect(t.rows.map((r) => r.id)).toEqual(reviewQueue(db, v).rows.map((r) => r.id));
    }
  });

  it("Facts lists every fact in the facts list", () => {
    const t = libraryTable(db, "facts", undefined, now);
    expect(t.rows.map((r) => r.id).sort()).toEqual(registryOverlayView(db).map((f) => f.fact_id).sort());
  });

  it("Facts names who confirmed a fact, and the day as the team's clock reads it", () => {
    const fact_id = registryOverlayView(db)[0].fact_id;
    const person = db.select({ id: people.person_id, name: people.name }).from(people).get()!;
    db.insert(fact_stewardship).values({ fact_id, confirmed_at: "2026-11-12T03:00:00Z", confirmed_by: person.id }).onConflictDoUpdate({ target: fact_stewardship.fact_id, set: { confirmed_at: "2026-11-12T03:00:00Z", confirmed_by: person.id } }).run();
    const row = libraryTable(db, "facts", undefined, now).rows.find((r) => r.id === fact_id)!;
    expect(row.checked_by).toBe(person.name);
    expect(row.checked_at).toBe(teamDay(new Date("2026-11-12T03:00:00Z")));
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
