import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Drizzle runs a journal entry only when its `when` is later than the last migration the database
 * applied. An entry merged with an earlier `when` than one already on live is skipped without a
 * word, so the journal must read in order, and every SQL file must be in it.
 */
const dir = path.join(process.cwd(), "drizzle");
const journal = JSON.parse(fs.readFileSync(path.join(dir, "meta", "_journal.json"), "utf8")) as { entries: Array<{ idx: number; when: number; tag: string }> };

describe("the migrations journal", () => {
  it("lists its entries in idx order, each `when` later than the one before", () => {
    const entries = journal.entries;
    entries.forEach((e, i) => expect(e.idx, e.tag).toBe(i));
    for (let i = 1; i < entries.length; i++) expect(entries[i].when, `${entries[i].tag} after ${entries[i - 1].tag}`).toBeGreaterThan(entries[i - 1].when);
  });

  it("has an entry for every SQL file, and a file for every entry", () => {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, -4)).sort();
    expect(journal.entries.map((e) => e.tag).sort()).toEqual(files);
  });
});
