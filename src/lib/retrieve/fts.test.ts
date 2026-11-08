import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { librarySnippets } from "@/lib/library/search";
import { rareSearch } from "./rare";

describe("the library search table", () => {
  it("is there as soon as a new database opens, for readers that do not make it themselves", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fts-"));
    try {
      const db = openDb(path.join(dir, "fresh.sqlite"));
      expect(librarySnippets(db, "skip tracing", ["no-such-entry"])).toEqual({ "no-such-entry": "" });
      expect(rareSearch(db, "Does TSI use Accurint for skip tracing?", {})).toEqual([]);
      db.$client.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is in every in-memory database, the first and the ones built from its copy", () => {
    for (let i = 0; i < 2; i++) expect(openDb(":memory:").$client.prepare("SELECT name FROM sqlite_master WHERE name = 'content_fts'").get()).toEqual({ name: "content_fts" });
  });
});
