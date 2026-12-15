import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { seedPeople } from "@/test/people";
import { content_items, fact_certifications, fact_links, fact_values, facts_registry, people, settings } from "@/lib/domain/schema";
import { seedCertifications } from "@/lib/facts/certification-acts";
import { promoteContentItem } from "@/lib/domain/trust";
import { txDb } from "@/lib/domain/tx";
import type { FactRow } from "@/lib/facts/resolve";
import { rawClient } from "@/lib/retrieve/fts";
import { createContentItem, editContentItem } from "./edit";
import { checkFactLinks, factLinkCounts, LINK_RULES, refreshFactLinks } from "./fact-links";
import { putSetting } from "@/lib/settings/put";
import { policy } from "@/config/policy";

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

  it("a full refresh outside the backstop (the sweep, a seed script) leaves the stored rules to the backstop", () => {
    const db = seed();
    create(db);
    refreshFactLinks(db);
    expect(rulesStored(db)).toBeUndefined();
  });

  it("backstop under new rules: still a failure for an answer whose words changed without a refresh", () => {
    const db = seed();
    const id = create(db);
    db.update(content_items).set({ content_text_or_reference: `${CLAIM} Again.`, content_hash: "changed" }).where(eq(content_items.content_item_id, id)).run();
    expect(checkFactLinks(db).changed).toEqual([id]);
    expect(health(db).fact_links.failures).toBe(1);
    expect(rulesStored(db)).toBe(LINK_RULES);
  });
});

const rulesStored = (db: Db) => db.select().from(settings).where(eq(settings.key, "fact_links_rules")).get()?.value;
const health = (db: Db) => (db.select().from(settings).where(eq(settings.key, "background_health")).get()?.value ?? { fact_links: {} }) as { fact_links: { failures?: number } };

/**
 * The code that decides an answer's links, and the policy it reads. A change to any of it can change
 * which links the same answers get, so it fails the fingerprint test below until LINK_RULES is raised
 * in fact-links.ts (the first check after the deploy then brings links up to date without reporting a
 * missed write). Raise LINK_RULES by one and record both values. A fixed set of answers alone cannot
 * catch every change: D-622 (#1304) changed links without changing that set's, and the deploy logged
 * a missed write for 50 answers.
 */
const LINK_RULE_CODE = ["library/fact-link-rules.ts", "governance/certifications.ts", "governance/standards.ts", "governance/certification-set.ts", "governance/certifications-fact.ts"];
const linkRuleFingerprint = () =>
  createHash("sha256")
    .update(LINK_RULE_CODE.map((f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8")).join("\u0000"))
    .update(JSON.stringify(policy.governance.blocked_certification_claims))
    .digest("hex")
    .slice(0, 16);

describe("link rules", () => {
  it("the link rule code is the code LINK_RULES was recorded for", () => {
    expect({ rules: LINK_RULES, code: linkRuleFingerprint() }).toEqual({ rules: 4, code: "ab157a177d242c36" });
  });

  it("the links of a fixed set of answers are the ones recorded for LINK_RULES", () => {
    const db = openDb(":memory:");
    for (const person_id of ["writer.one", "approver.one"]) db.insert(people).values({ person_id, name: person_id }).onConflictDoNothing().run();
    seedCertifications(db, { owner_id: null, actor_id: "approver.one", apply: true });
    const bodies: Record<string, string> = {
      soc: "TSI holds a SOC 2 Type II report and a SOC2 bridge letter.",
      iso: "TSI is ISO/IEC 27001 certified.",
      aligned: "Our controls are aligned with ISO 27001 and NIST CSF 2.0.",
      hitrust: "TSI is HITRUST CSF r2 validated.",
      pci: "TSI is PCI DSS 4.0 compliant and follows HIPAA.",
      none: "We answer calls within 30 seconds.",
    };
    for (const [title, body] of Object.entries(bodies)) {
      db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export" }).run();
    }
    refreshFactLinks(db);
    const standardOf = new Map(db.select().from(fact_certifications).all().map((c) => [c.fact_id, c.standard] as const));
    const titleOf = new Map(db.select().from(content_items).all().map((c) => [c.content_item_id, c.title] as const));
    const links = db
      .select()
      .from(fact_links)
      .all()
      .map((l) => `${titleOf.get(l.content_item_id)} | ${standardOf.get(l.fact_id) ?? l.fact_id} | ${l.mention} | ${l.verdict}`)
      .sort();
    expect({ rules: LINK_RULES, links }).toEqual({
      rules: 4,
      links: [
        "aligned | iso_27001 | ISO 27001 | green",
        "aligned | nist_csf | NIST CSF | green",
        "hitrust | hitrust | HITRUST CSF r2 validated | blocked",
        "iso | iso_27001 | ISO/IEC 27001 certified | blocked",
        "pci | hipaa | HIPAA | green",
        "pci | pci_dss | PCI DSS | green",
        "soc | soc_2 | SOC 2 | green",
        "soc | soc_2 | SOC2 | green",
      ],
    });
  });

  it("a company answer's links read that company's own certifications (D-547)", () => {
    const db = openDb(":memory:");
    db.insert(facts_registry).values({ ...CERTS, value_text: "SOC 2 Type II" }).run();
    db.insert(fact_values).values({ fact_id: "reg-certs", scope: "entity", scope_id: "TSI_CANADA", value_text: "SOC 2 Type II, PCI DSS 4.0", set_by: "test" }).run();
    const body = "We are PCI DSS 4.0 compliant and hold a SOC 2 Type II report.";
    for (const [title, tags] of [["tsi", []], ["canada", ["TSI_CANADA"]]] as const) {
      db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export", line_of_business_tags: [...tags] }).run();
    }
    refreshFactLinks(db);
    const titleOf = new Map(db.select().from(content_items).all().map((c) => [c.content_item_id, c.title] as const));
    const links = db.select().from(fact_links).all().map((l) => `${titleOf.get(l.content_item_id)} | ${l.fact_id} | ${l.mention} | ${l.verdict}`).sort();
    expect({ rules: LINK_RULES, links }).toEqual({
      rules: 4,
      links: ["canada | reg-certs | PCI DSS | green", "canada | reg-certs | SOC 2 | green", "tsi | reg-certs | PCI DSS | amber", "tsi | reg-certs | SOC 2 | green"],
    });
  });
});

/**
 * Tripwire: every insert into and update of `content_items` in src/lib, by file. A write that
 * changes an answer's words, type, trust or facts read refreshes its links; the rest are listed
 * with what they set. A new write fails this until it is sorted into one or the other.
 */
const WRITES: Record<string, { writes: number; refreshes: boolean; why: string }> = {
  "ask/eval/fixture.ts": { writes: 3, refreshes: false, why: "test data; the Ask replays are recorded on it as it is" },
  "domain/trust.ts": { writes: 2, refreshes: true, why: "trust decisions, and trust moves that are not reviews (D-613)" },
  "evals/backtest.ts": { writes: 2, refreshes: false, why: "archives and restores entries on the backtest's own copy of the database, never the app's" },
  "evals/draft-eval.ts": { writes: 2, refreshes: false, why: "test data for the drafting eval" },
  "evals/ui-fixture.ts": { writes: 1, refreshes: false, why: "test data; scripts/seed-ui-fixture.ts refreshes once after it" },
  "library/bulk.ts": { writes: 3, refreshes: true, why: "an undone trust decision refreshes; tags and review dates do not touch the links" },
  "library/change-home.ts": { writes: 2, refreshes: false, why: "family marks in metadata; the new entry is made by createContentItem" },
  "library/compare.ts": { writes: 1, refreshes: false, why: "metadata.refine_keep_separate" },
  "library/document-details.ts": { writes: 1, refreshes: false, why: "document fields in metadata" },
  "library/document-upload.ts": { writes: 1, refreshes: false, why: "a replaced file's superseded_by; its trust move goes through moveTrustStatus (D-613); the new one is written by writeRow" },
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
  "retrieve/import/documents.ts": { writes: 2, refreshes: false, why: "origin_ref and superseded_by do not touch the links; trust moves go through moveTrustStatus (D-613)" },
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
