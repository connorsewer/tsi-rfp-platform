import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { licenseDay, licenseRows, seedLicenseFacts } from "./license-facts";
import { factStewardship } from "./stewardship";

const TABLE = [
  "The licensing matrix as of an invented day.",
  "State | License Number | Authorization Type | Issuing Authority | Status | Date of License Issuance | Date of License Expiration | Bond Number | Bond Period | Bond Amount",
  "WESTLAND | TSI is exempt | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A",
  "WESTLAND (Business License) | 3503 | Business License | Westland Board | Obtained | 1/1/26 | 12/31/2027 | N/A | N/A | N/A",
  "PORT AVERY | WA-118 | Collection Agency License | Port Avery Office | Obtained | 7/1/2026 | 6/30/27 | B-9 | 6/30/26 - 6/30/27 | $5,000",
  "EAST RIDGE | 4410 | Collection Agency Registration | East Ridge Office | Obtained | 2/2/20 | No Expiration | N/A | N/A | N/A",
  "NORTH FORK | Not required | N/A | N/A | N/A | N/A | N/A | N/A | N/A | N/A",
  "SOUTH BEND | 77 | Debt Collector License | South Bend Office | Obtained | 1/1/26 | N/A for State Level | N/A | N/A | N/A",
  "LAKE CITY | P-1 | Debt Collector License | Lake City Office | Pending | N/A | N/A | N/A | N/A | N/A",
  "CITY OF EASTON | 101 | Business License | Easton Office | Obtained | 1/1/26 | 12/31/2026 | N/A | N/A | N/A",
  "CITY OF EASTON | 202 | Business License | Easton Office | Obtained | 1/1/26 | 3/31/2027 | N/A | N/A | N/A",
].join("\n");

function withMatrix(body = TABLE) {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-ana", name: "Ana Keeper" }, { person_id: "ana.keeper", name: "Ana Keeper Login" }]).run();
  const entry = db.insert(S.content_items).values({ title: "Provide your licensing matrix", content_type: "atomic_answer", content_text_or_reference: body, origin: "responsive_export", content_hash: "h" }).returning().get();
  const seed = (apply: boolean) => seedLicenseFacts(db, { entry_id: entry.content_item_id, owner_id: "p-ana", actor_id: "ana.keeper", as_of: "2026-11-04", apply });
  return { db, seed };
}

describe("license facts from a licensing matrix (D-640)", () => {
  it("reads end dates in the forms the matrix writes them", () => {
    expect(licenseDay("6/30/26")).toBe("2026-06-30");
    expect(licenseDay("06/30/2027")).toBe("2027-06-30");
    expect(licenseDay("2/30/27")).toBeNull();
    expect(licenseDay("No Expiration")).toBeNull();
  });

  it("makes one fact per license, due on its end date, and skips rows with no license or no readable end", () => {
    const { db, seed } = withMatrix();
    const dry = seed(false);
    if ("refused" in dry) throw new Error(dry.refused);
    expect(dry.lines.map((l) => [l.label, l.value_text, l.ends, l.outcome])).toEqual([
      ["License: Westland (Business License), Business License", "3503", "2027-12-31", "add"],
      ["License: Port Avery, Collection Agency License", "WA-118", "2027-06-30", "add"],
      ["License: East Ridge, Collection Agency Registration", "4410", null, "add"],
      // Two licenses of one kind in one place: each keeps its own fact, named with its number.
      ["License: City of Easton, Business License 101", "101", "2026-12-31", "add"],
      ["License: City of Easton, Business License 202", "202", "2027-03-31", "add"],
    ]);
    // A license TSI does not hold yet (Pending) gets no fact.
    expect(dry.skipped.map((s) => s.place)).toEqual(["WESTLAND", "NORTH FORK", "SOUTH BEND", "LAKE CITY"]);
    // A dry run writes nothing.
    expect(db.select().from(S.facts_registry).all()).toHaveLength(0);

    const done = seed(true);
    if ("refused" in done) throw new Error(done.refused);
    expect(done.lines.every((l) => l.outcome === "add")).toBe(true);
    const facts = db.select().from(S.facts_registry).all();
    // A license number is no amount, so the number check never reads it as a figure.
    expect(facts.every((f) => f.value_number === null)).toBe(true);
    expect(facts.every((f) => f.as_of === "2026-11-04" && f.note?.includes("Provide your licensing matrix"))).toBe(true);
    const steward = factStewardship(db);
    const port = facts.find((f) => f.value_text === "WA-118")!;
    expect(steward.get(port.fact_id)).toMatchObject({ owner: { person_id: "p-ana" }, valid_through: "2027-06-30", checked_by: null });
    expect(steward.get(port.fact_id)!.due_at!.slice(0, 10)).toBe("2027-06-30");

    // A second run adds nothing.
    const again = seed(true);
    if ("refused" in again) throw new Error(again.refused);
    expect(again.lines.every((l) => l.outcome === "kept")).toBe(true);
    expect(db.select().from(S.facts_registry).all()).toHaveLength(5);
  });

  it("refuses an entry with no license table, and writes nothing", () => {
    const { db, seed } = withMatrix("Our licenses are listed on request.");
    expect(seed(true)).toMatchObject({ refused: expect.stringContaining("License Number") });
    expect(db.select().from(S.facts_registry).all()).toHaveLength(0);
  });
});

describe("a Markdown table", () => {
  it("reads the same rows with outer pipes and a rule row", () => {
    const md = TABLE.split("\n")
      .map((l, i) => (i === 0 ? l : `| ${l} |`))
      .flatMap((l, i) => (i === 1 ? [l, "|---|---|---|---|---|---|---|---|---|---|"] : [l]))
      .join("\n");
    const read = licenseRows(md);
    if ("refused" in read) throw new Error(read.refused);
    expect(read.rows.map((r) => r.number)).toEqual(["3503", "WA-118", "4410", "101", "202"]);
  });
});
