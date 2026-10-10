import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items } from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { missingRecord, recordOf } from "./missing";

const app = join(process.cwd(), "src/app");

function files(dir: string, name: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    if (statSync(path).isDirectory()) return files(path, name);
    return f === name ? [path] : [];
  });
}

/** A file's route with each dynamic segment filled in, as a request would name it. */
const routeOf = (file: string) => "/" + relative(app, file).split(sep).slice(0, -1).map((s) => (s.startsWith("[") ? "x-1" : s)).join("/");

describe("a record that was never there (design audit B17)", () => {
  it("names the record a page path is for", () => {
    expect(recordOf("/rfps/r-1/drafting/document")).toEqual({ family: "rfp", id: "r-1" });
    expect(recordOf("/intake/i-1")).toEqual({ family: "intake", id: "i-1" });
    expect(recordOf("/content/c-1/compare/c-2")).toEqual({ family: "content", id: "c-1" });
    expect(recordOf("/rfps")).toBe(null);
    expect(recordOf("/today")).toBe(null);
    expect(recordOf("/content/%E0%A4%A")).toBe(null);
  });

  it("leaves every route handler under the three families to answer its own 404", () => {
    const handlers = ["rfps", "intake", "content"].flatMap((f) => files(join(app, f), "route.ts")).map(routeOf);
    expect(handlers.length).toBeGreaterThan(10);
    expect(handlers.filter((h) => recordOf(h) !== null)).toEqual([]);
  });

  it("never takes one of the Library's own pages for an entry", () => {
    const shelves = readdirSync(join(app, "content")).filter((d) => !d.startsWith("[") && statSync(join(app, "content", d)).isDirectory());
    expect(shelves.length).toBeGreaterThan(5);
    expect(shelves.filter((d) => recordOf(`/content/${d}`) !== null)).toEqual([]);
  });

  // A static page beside the id would read as a missing record; /rfps and /intake hold only the record's segment.
  it("finds nothing but the record's own segment under /rfps and /intake", () => {
    for (const family of ["rfps", "intake"]) {
      expect(readdirSync(join(app, family)).filter((d) => statSync(join(app, family, d)).isDirectory() && !d.startsWith("["))).toEqual([]);
    }
  });

  it("calls a key missing only when no row has it", () => {
    const db = openDb(":memory:");
    const f = seedUiFixture(db);
    const entry = db.select({ id: content_items.content_item_id }).from(content_items).get()!.id;
    expect(missingRecord(db, `/rfps/${f.sgi_rfp_id}/review`)).toBe(false);
    expect(missingRecord(db, `/intake/${f.intake_event_ids[0]}`)).toBe(false);
    expect(missingRecord(db, `/content/${entry}`)).toBe(false);
    expect(missingRecord(db, "/rfps/nope/drafting")).toBe(true);
    expect(missingRecord(db, "/intake/nope")).toBe(true);
    expect(missingRecord(db, "/content/nope")).toBe(true);
    // A download under a missing RFP is the handler's to refuse.
    expect(missingRecord(db, "/rfps/nope/export/word")).toBe(false);
    expect(missingRecord(db, "/content/review")).toBe(false);
  });
});
