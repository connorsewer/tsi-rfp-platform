import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { eq } from "drizzle-orm";
import { content_items, practice_rfps, rfp_opportunities } from "@/lib/domain/schema";
import { seedUiFixture } from "@/lib/evals/ui-fixture";
import { askedPath, hiddenRfp, missingRecord, recordOf } from "./missing";
import { shellState } from "./state";
import { teamViewer, viewerOf } from "@/lib/today/viewer";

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

describe("a record that was never there", () => {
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
    const me = "nikki.parker";
    const entry = db.select({ id: content_items.content_item_id }).from(content_items).get()!.id;
    expect(missingRecord(db, `/rfps/${f.sgi_rfp_id}/review`, me)).toBe(false);
    expect(missingRecord(db, `/intake/${f.intake_event_ids[0]}`, me)).toBe(false);
    expect(missingRecord(db, `/content/${entry}`, me)).toBe(false);
    expect(missingRecord(db, "/rfps/nope/drafting", me)).toBe(true);
    expect(missingRecord(db, "/intake/nope", me)).toBe(true);
    expect(missingRecord(db, "/content/nope", me)).toBe(true);
    // A download under a missing RFP is the handler's to refuse.
    expect(missingRecord(db, "/rfps/nope/export/word", me)).toBe(false);
    expect(missingRecord(db, "/content/review", me)).toBe(false);
  });

  // D-132: a practice RFP shows only to the person working it.
  it("reads someone else's practice RFP, or a retired one, exactly as a missing one", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Practice", issuer_name: "City of Fairview (practice)" }).returning().get();
    db.insert(practice_rfps).values({ rfp_id: rfp.rfp_id, actor_id: "dani.smathers", created_at: "2026-10-10T00:00:00Z" }).run();
    const page = `/rfps/${rfp.rfp_id}/drafting`;
    expect(missingRecord(db, page, "dani.smathers")).toBe(false);
    expect(missingRecord(db, page, "nikki.parker")).toBe(true);
    expect(missingRecord(db, page, null)).toBe(true);
    expect(missingRecord(db, page, "nikki.parker")).toBe(missingRecord(db, "/rfps/nope/drafting", "nikki.parker"));
    expect(hiddenRfp(db, rfp.rfp_id, "nikki.parker")).toBe(true);
    // Its downloads too, which for an RFP that is there are left to their handlers.
    for (const file of ["export/word", "export/questionnaire/q-1", "submission/matrix", "decision/exceptions"]) {
      expect(missingRecord(db, `/rfps/${rfp.rfp_id}/${file}`, "nikki.parker")).toBe(true);
      expect(missingRecord(db, `/rfps/${rfp.rfp_id}/${file}`, "dani.smathers")).toBe(false);
    }
    db.update(practice_rfps).set({ retired_at: "2026-10-10T01:00:00Z" }).where(eq(practice_rfps.rfp_id, rfp.rfp_id)).run();
    expect(missingRecord(db, page, "dani.smathers")).toBe(true);
    // Ordinary RFPs are nobody's practice.
    const real = db.insert(rfp_opportunities).values({ rfp_name: "Real", issuer_name: "County" }).returning().get();
    expect(missingRecord(db, `/rfps/${real.rfp_id}`, null)).toBe(false);
  });

  // The not-found page's shell is drawn for the address asked for; one sent from outside can't name a hidden RFP into it.
  it("draws the not-found shell for the address asked for, and never a practice RFP someone else is working", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Dani's practice run", issuer_name: "City of Fairview (practice)" }).returning().get();
    db.insert(practice_rfps).values({ rfp_id: rfp.rfp_id, actor_id: "dani.smathers", created_at: "2026-10-10T00:00:00Z" }).run();
    const page = `/rfps/${rfp.rfp_id}/overview`;
    expect(askedPath(db, "/content/nope", "/today", true, "nikki.parker")).toBe("/content/nope");
    // Sent with an ordinary request, or naming a page that is there, it is dropped.
    expect(askedPath(db, "/today", page, false, "nikki.parker")).toBe(null);
    expect(askedPath(db, "/_missing", "/today", false, "nikki.parker")).toBe(null);
    expect(askedPath(db, "/_missing", page, false, "dani.smathers")).toBe(null);
    // Naming a record this person can't see, it stands, and the shell still names nothing.
    expect(askedPath(db, "/_missing", page, false, "nikki.parker")).toBe(page);
    const shell = shellState(db, page, teamViewer(), [], { actorId: "nikki.parker", role: "writer" });
    expect([shell.rfpName, shell.rfpFullName]).toEqual([null, null]);
    expect(JSON.stringify(shell)).not.toContain("practice run");
    expect(shellState(db, page, viewerOf({ actor_id: "dani.smathers" }), [], { actorId: "dani.smathers", role: "writer" }).rfpFullName).toBe("Dani's practice run");
  });
});
