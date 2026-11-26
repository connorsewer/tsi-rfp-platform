import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { seedPeople } from "@/test/people";
import { content_items, facts_registry, settings } from "@/lib/domain/schema";
import { promoteContentItem } from "@/lib/domain/trust";
import { txDb } from "@/lib/domain/tx";
import type { FactRow } from "@/lib/facts/resolve";
import { rawClient } from "@/lib/retrieve/fts";
import { createContentItem, editContentItem } from "./edit";
import { checkFactLinks, factLinkCounts, LINK_RULES, refreshFactLinks } from "./fact-links";
import { putSetting } from "@/lib/settings/put";
import { textHash32 } from "@/lib/text/hash";

/**
 * The Facts registry counts come from `fact_links`, and every write that changes an answer's words,
 * type or trust brings its links up to date in the same transaction. No page load is needed, a
 * fresh start shows the last count, and a write that fails takes its links back with it.
 */
const CERTS: FactRow = { fact_id: "reg-certs", label: "Certifications", value_text: "SOC 2 Type II, ISO 27001", value_number: null, unit: null, source: "registry", governance: "verified", as_of: null, note: null };
const CLAIM = "TSI is ISO 27001 certified and SOC 2 Type II audited.";

function seed(file = ":memory:"): Db {
  const db = openDb(file);
  seedPeople(db, "neil"); // a file database gets no fixture people (D-447)
  db.insert(facts_registry).values(CERTS).run();
  return db;
}
const certs = (db: Db) => factLinkCounts(db).get("reg-certs")?.answers ?? 0;
function create(db: Db, body = CLAIM): string {
  const r = createContentItem(db, { title: "Certifications", body, actor_id: "neil" });
  if (!r.ok) throw new Error(r.message);
  return r.item.content_item_id;
}

describe("fact links kept on every write", () => {
  it("counts a new answer, an edit and a retirement at once, with no page load", () => {
    const db = seed();
    const id = create(db);
    expect(certs(db)).toBe(1);
    expect(editContentItem(db, { content_item_id: id, body: "We answer calls within 30 seconds.", actor_id: "neil" }).ok).toBe(true);
    expect(certs(db)).toBe(0);
    expect(editContentItem(db, { content_item_id: id, body: CLAIM, actor_id: "neil" }).ok).toBe(true);
    expect(certs(db)).toBe(1);
    promoteContentItem(db, { content_item_id: id, to: "archived", actor_id: "nikki" });
    expect(certs(db)).toBe(0);
    promoteContentItem(db, { content_item_id: id, to: "review_needed", actor_id: "nikki" });
    expect(certs(db)).toBe(1);
    // The writes left nothing for the backstop to find.
    expect(refreshFactLinks(db).changed).toEqual([]);
  });

  it("refreshes on the transaction's own connection", () => {
    const db = seed();
    db.transaction((tx) => {
      expect(rawClient(txDb(tx))).toBe(rawClient(db));
    });
  });

  it("takes the links back with a write that fails, so the count stays the last one", () => {
    const db = seed();
    const id = create(db);
    expect(() =>
      db.transaction(() => {
        expect(editContentItem(db, { content_item_id: id, body: "We answer calls within 30 seconds.", actor_id: "neil" }).ok).toBe(true);
        expect(certs(db)).toBe(0);
        throw new Error("the act failed after its write");
      }),
    ).toThrow("the act failed");
    expect(certs(db)).toBe(1);
  });

  it("shows the last known count after a fresh start, before any check runs", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fact-links-")), "rfp.sqlite");
    const first = seed(file);
    create(first);
    first.$client.close();
    expect(certs(openDb(file))).toBe(1);
  });

  it("backstop: finds nothing after the app's writes, and names an entry a write left behind", () => {
    const db = seed();
    const id = create(db);
    expect(checkFactLinks(db).changed).toEqual([]);
    // A write that skips its refresh: the count drops until the check finds it.
    db.update(content_items).set({ content_text_or_reference: `${CLAIM} Again.`, content_hash: "changed" }).where(eq(content_items.content_item_id, id)).run();
    expect(certs(db)).toBe(0);
    expect(checkFactLinks(db).changed).toEqual([id]);
    expect(certs(db)).toBe(1);
    const health = db.select().from(settings).where(eq(settings.key, "background_health")).get()?.value as { fact_links: { failures: number; last_error: string } };
    expect(health.fact_links.failures).toBe(1);
    expect(health.fact_links.last_error).toBe("Signet brought the fact links for 1 answer up to date. A save did not do it. Answer: “Certifications”.");
    expect(health.fact_links.last_error).not.toContain(id);
  });

  it("backstop: a change to the link rules brings links up to date quietly, then a stale link is an error again", () => {
    const db = seed();
    const id = create(db);
    expect(checkFactLinks(db).changed).toEqual([]);
    expect(rulesStored(db)).toBe(LINK_RULES);
    // The links as an older version of the link code made them, with the rules it stored.
    rawClient(db).prepare(`DELETE FROM fact_links WHERE content_item_id = ?`).run(id);
    putSetting(db, "fact_links_rules", LINK_RULES - 1, new Date().toISOString());
    expect(checkFactLinks(db).changed).toEqual([id]);
    expect(certs(db)).toBe(1);
    expect(rulesStored(db)).toBe(LINK_RULES);
    expect(health(db).fact_links.failures ?? 0).toBe(0);
    // Same rules now: the same stale link is a missed write.
    rawClient(db).prepare(`DELETE FROM fact_links WHERE content_item_id = ?`).run(id);
    expect(checkFactLinks(db).changed).toEqual([id]);
    expect(health(db).fact_links.failures).toBe(1);
  });

  it("backstop: a database with no stored link rules brings links up to date quietly once", () => {
    const db = seed();
    const id = create(db);
    rawClient(db).prepare(`DELETE FROM fact_links WHERE content_item_id = ?`).run(id);
    expect(rulesStored(db)).toBeUndefined();
    expect(checkFactLinks(db).changed).toEqual([id]);
    expect(health(db).fact_links.failures ?? 0).toBe(0);
    expect(rulesStored(db)).toBe(LINK_RULES);
  });

  it("a full refresh outside the backstop (the sweep, a seed script) stores the link rules too", () => {
    const db = seed();
    create(db);
    refreshFactLinks(db);
    expect(rulesStored(db)).toBe(LINK_RULES);
  });
});

const rulesStored = (db: Db) => db.select().from(settings).where(eq(settings.key, "fact_links_rules")).get()?.value;
const health = (db: Db) => (db.select().from(settings).where(eq(settings.key, "background_health")).get()?.value ?? { fact_links: {} }) as { fact_links: { failures?: number } };

/**
 * Tripwire: the code that decides an answer's links, as text. When it changes, raise LINK_RULES in
 * fact-links.ts (so the first check after the deploy brings links up to date without reporting a
 * missed write), then copy the new hash here.
 */
describe("link rules tripwire", () => {
  it("the link code matches the hash recorded for LINK_RULES", () => {
    const src = fs.readFileSync(path.join(__dirname, "fact-links.ts"), "utf8");
    const parts = ["export function linksFromFlags(", "export function certificationRead(", "export function certificationLinks(", "function linksFor("].map((start) => {
      const at = src.indexOf(start);
      expect(at, start).toBeGreaterThanOrEqual(0);
      return src.slice(at, src.indexOf("\n}\n", at) + 2);
    });
    expect({ rules: LINK_RULES, code: textHash32(parts.join("\n")) }).toEqual({ rules: 1, code: "5e94dd623d68d004686c5d6f99657226" });
  });
});

/**
 * Tripwire: every insert into and update of `content_items` in src/lib, by file. A write that
 * changes an answer's words, type, trust or facts read refreshes its links; the rest are listed
 * with what they set. A new write fails this until it is sorted into one or the other.
 */
const WRITES: Record<string, { writes: number; refreshes: boolean; why: string }> = {
  "ask/eval/fixture.ts": { writes: 3, refreshes: false, why: "test data; the Ask replays are recorded on it as it is" },
  "domain/trust.ts": { writes: 1, refreshes: true, why: "trust decisions" },
  "evals/draft-eval.ts": { writes: 2, refreshes: false, why: "test data for the drafting eval" },
  "evals/ui-fixture.ts": { writes: 1, refreshes: false, why: "test data; scripts/seed-ui-fixture.ts refreshes once after it" },
  "library/bulk.ts": { writes: 3, refreshes: true, why: "an undone trust decision refreshes; tags and review dates do not touch the links" },
  "library/change-home.ts": { writes: 2, refreshes: false, why: "family marks in metadata; the new entry is made by createContentItem" },
  "library/compare.ts": { writes: 1, refreshes: false, why: "metadata.refine_keep_separate" },
  "library/document-details.ts": { writes: 1, refreshes: false, why: "document fields in metadata" },
  "library/document-upload.ts": { writes: 1, refreshes: true, why: "a replaced file is superseded; the new one is written by writeRow" },
  "library/edit.ts": { writes: 2, refreshes: true, why: "an edit and a new entry" },
  "library/entry-acts.ts": { writes: 3, refreshes: true, why: "a new type refreshes; the cadence and replaced_by marks do not touch the links" },
  "library/expert-verdicts.ts": { writes: 1, refreshes: false, why: "an expert's verdict in metadata" },
  "library/fact-links.ts": { writes: 4, refreshes: true, why: "a fact change's fan-out, a deleted fact's (D-574) and a new certification fact's reread (D-553) write the facts read and the links together" },
  "library/facts-check.ts": { writes: 1, refreshes: true, why: "the facts check writes the facts read and the links together" },
  "library/facts-refilter.ts": { writes: 1, refreshes: true, why: "a stored facts read brought up to the rules, with its links (D-551)" },
  "library/families.ts": { writes: 1, refreshes: false, why: "family marks in metadata" },
  "library/library-undo.ts": { writes: 9, refreshes: true, why: "put-back words and a put-back type refresh; expert, writer, dates, cadence, marks and document fields do not touch the links" },
  "library/one-client.ts": { writes: 1, refreshes: false, why: "the one-client mark in metadata" },
  "library/owner.ts": { writes: 2, refreshes: false, why: "owner_id and writer_id (D-554)" },
  "library/recheck-packets.ts": { writes: 1, refreshes: false, why: "review dates" },
  "library/restricted.ts": { writes: 1, refreshes: false, why: "the restricted mark in metadata" },
  "library/stale-read.ts": { writes: 1, refreshes: false, why: "metadata.stale_read" },
  "retrieve/enrich.ts": { writes: 1, refreshes: true, why: "a new title is a new hash" },
  "retrieve/import/documents.ts": { writes: 4, refreshes: true, why: "machine trust moves refresh; origin_ref and superseded_by do not touch the links" },
  "retrieve/import/index.ts": { writes: 3, refreshes: true, why: "writeRow refreshes the row it wrote, after any retire" },
  "retrieve/import/responsive-docs.ts": { writes: 3, refreshes: true, why: "archived and restored answers refresh; the not-in-export note does not touch the links" },
  "retrieve/refine.ts": { writes: 2, refreshes: false, why: "refine marks and tags" },
  "retrieve/trust.ts": { writes: 1, refreshes: true, why: "a demotion to review" },
};

const WRITE = /(insert|update)\((S\.)?content_items\)|(INSERT INTO|UPDATE) content_items/g;
const LIB = path.join(process.cwd(), "src", "lib");

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

describe("tripwire: writes to content_items", () => {
  const found = Object.fromEntries(
    sources(LIB)
      .map((f) => [path.relative(LIB, f).split(path.sep).join("/"), fs.readFileSync(f, "utf8")] as const)
      .map(([rel, text]) => [rel, { writes: text.match(WRITE)?.length ?? 0, text }] as const)
      .filter(([, v]) => v.writes > 0),
  );

  it("lists every file that writes content_items, with how many writes", () => {
    expect(Object.fromEntries(Object.entries(found).map(([f, v]) => [f, v.writes]))).toEqual(Object.fromEntries(Object.entries(WRITES).map(([f, v]) => [f, v.writes])));
  });

  it("refreshes the links in every file listed as changing them", () => {
    for (const [file, w] of Object.entries(WRITES)) {
      if (!w.refreshes) continue;
      expect(/refreshAnswerLinks\(|writeLinks\(/.test(found[file]?.text ?? ""), file).toBe(true);
    }
  });

  it("keeps the Facts pages and the duplicate flagger out of page renders", () => {
    const app = path.join(process.cwd(), "src", "app");
    for (const page of ["content/facts/page.tsx", "rfps/[rfp_id]/drafting/registry/page.tsx"]) {
      expect(fs.readFileSync(path.join(app, page), "utf8")).not.toMatch(/refreshFactLinks|refreshAnswerLinks|checkFactLinks|writeLinks/);
    }
    const flaggers = [...sources(LIB), ...sources(app)].filter((f) => /\bflagDuplicates\(/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(process.cwd(), f).split(path.sep).join("/"));
    expect(flaggers.sort()).toEqual(["src/lib/intake/auto-classify.ts", "src/lib/intake/intake-actions.ts", "src/lib/intake/intake.ts", "src/lib/intake/mailbox/import.ts", "src/lib/intake/selfcheck.ts"]);
  });
});
