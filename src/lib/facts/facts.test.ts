import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, fact_links, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { textHash } from "@/lib/library/facts-check";
import { contentHash } from "@/lib/retrieve/import";
import { adoptProposal, dismissProposal, factProposals, mentionKey, proposalLabel } from "./proposals";
import { factEdits } from "./edits";
import { addFact, changeFactValue, confirmFact, factStewardship, setFactOwner } from "./stewardship";
import { extractNumbers } from "@/lib/governance/numbers";

const DAY = 86_400_000;

function seed() {
  const db = openDb(":memory:");
  const add = (title: string, body: string, extra: Partial<typeof content_items.$inferInsert> = {}) =>
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: contentHash(title, body), origin: "responsive_export", ...extra }).returning().get();
  db.insert(facts_registry).values({ fact_id: "headcount", label: "Employees", value_text: "10,000+", value_number: 10000, unit: "employees", source: "registry", governance: "verified", as_of: "2026-01-01" }).run();
  const nikki = db.insert(people).values({ name: "Nikki Parker" }).returning().get();
  const joana = db.insert(people).values({ name: "Joana Silva" }).returning().get();
  return { db, add, nikki, joana };
}

describe("fact stewardship (D-101)", () => {
  it("a fact with no owner is unowned; owned and dated, it falls due after its review period", () => {
    const { db, nikki } = seed();
    const now = Date.parse("2026-09-25T00:00:00Z");
    expect(factStewardship(db, now).get("headcount")).toMatchObject({ state: "unowned", owner: null, checked_at: "2026-01-01T12:00:00.000Z" });

    expect(setFactOwner(db, { fact_id: "headcount", owner_id: nikki.person_id, backup_id: null, review_every_days: 180, actor_id: "connor.laughlin" }).ok).toBe(true);
    const s = factStewardship(db, now).get("headcount")!;
    expect(s.owner?.name).toBe("Nikki Parker");
    // Dated Jan 1, checked every 180 days: due since June 30.
    expect(s.state).toBe("due");
    expect(s.due_at?.slice(0, 10)).toBe("2026-06-30");

    confirmFact(db, { fact_id: "headcount", actor_id: "nikki.parker" });
    const after = factStewardship(db).get("headcount")!;
    expect(after.state).toBe("current");
    expect(after.checked_by).toBe("nikki.parker");
    expect(Date.parse(after.due_at!) - Date.now()).toBeGreaterThan(179 * DAY);
  });

  it("D-534: a check dated on an earlier day counts from that day; a later day or a non-day is refused", () => {
    const { db, nikki } = seed();
    setFactOwner(db, { fact_id: "headcount", owner_id: nikki.person_id, backup_id: null, review_every_days: 30, actor_id: "connor.laughlin" });
    const r = confirmFact(db, { fact_id: "headcount", on: "2026-03-02", actor_id: "nikki.parker" });
    expect(r).toMatchObject({ ok: true, message: "Checked Mar 2, 2026." });
    const s = factStewardship(db, Date.parse("2026-03-20T00:00:00Z")).get("headcount")!;
    expect(s).toMatchObject({ checked_at: "2026-03-02T12:00:00.000Z", checked_by: "nikki.parker", state: "current" });
    expect(s.due_at?.slice(0, 10)).toBe("2026-04-01");
    const ev = db.select().from(workflow_events).where(eq(workflow_events.event_type, "fact.confirmed")).all().at(-1)!;
    expect(ev.metadata).toMatchObject({ checked_on: "2026-03-02", previous_confirmed_at: null });
    confirmFact(db, { fact_id: "headcount", on: "2026-02-01", actor_id: "nikki.parker" });
    const again = db.select().from(workflow_events).where(eq(workflow_events.event_type, "fact.confirmed")).all().at(-1)!;
    expect(again.metadata).toMatchObject({ checked_on: "2026-02-01", previous_confirmed_at: "2026-03-02T12:00:00.000Z", previous_confirmed_by: "nikki.parker" });

    expect(confirmFact(db, { fact_id: "headcount", on: "2999-01-01", actor_id: "nikki.parker" })).toMatchObject({ ok: false, message: "A check cannot be dated after today." });
    expect(confirmFact(db, { fact_id: "headcount", on: "2026-02-30", actor_id: "nikki.parker" })).toMatchObject({ ok: false, message: "Choose the day it was checked." });
    expect(confirmFact(db, { fact_id: "headcount", on: "March 2", actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("refuses an owner outside the directory and a backup who is the owner", () => {
    const { db, nikki } = seed();
    expect(setFactOwner(db, { fact_id: "headcount", owner_id: "nobody", backup_id: null, actor_id: "neil.brooks" }).ok).toBe(false);
    expect(setFactOwner(db, { fact_id: "headcount", owner_id: nikki.person_id, backup_id: nikki.person_id, actor_id: "neil.brooks" }).message).toMatch(/someone other/);
  });

  it("adds a fact with where it comes from, and changes any fact", () => {
    const { db, add } = seed();
    expect(addFact(db, { label: "employees", value_text: "11,000", where: "HR", owner_id: null, actor_id: "neil.brooks" }).message).toMatch(/already has/);
    expect(addFact(db, { label: "Sites", value_text: "20", where: "", owner_id: null, actor_id: "neil.brooks" }).ok).toBe(false);
    const r = addFact(db, { label: "Sites", value_text: "20", unit: "sites", where: "Facilities list, Sep 2026", owner_id: null, actor_id: "connor.laughlin" });
    expect(r).toMatchObject({ ok: true, fact_id: "app-sites" });
    const row = db.select().from(facts_registry).where(eq(facts_registry.fact_id, "app-sites")).get()!;
    expect(row).toMatchObject({ value_number: 20, unit: "sites", source: "app", governance: "verified", note: "Facilities list, Sep 2026" });
    expect(factStewardship(db).get("app-sites")?.checked_by).toBe("connor.laughlin");

    // D-574: a fact from the registry file changes here too (registry-undo.test.ts covers the import keeping it).
    expect(changeFactValue(db, { fact_id: "headcount", value_text: "12,000", where: "x", actor_id: "neil.brooks" }).ok).toBe(true);
    // An answer linked to the fact is read again when its value changes.
    const body = "We operate 20 sites.";
    const a = add("Sites", body, { metadata: { facts_check: { text_hash: textHash(body), at: "t", flags: [], links: [{ fact_id: "app-sites", mention: "20 sites", claim_text: body, verdict: "green" }] } } });
    db.insert(fact_links).values({ content_item_id: a.content_item_id, fact_id: "app-sites", mention: "20 sites", claim_text: body, verdict: "green", content_hash: a.content_hash }).run();
    const changed = changeFactValue(db, { fact_id: "app-sites", value_text: "22", where: "Facilities update", actor_id: "neil.brooks" });
    expect(changed.message).toBe("Changed to 22. 1 library answer was read again; 1 now disagree. Its edit is in the Library Inbox.");
    // D-123: the edit is "20 sites" to "22 sites".
    expect(factEdits(db)[0].edits[0]).toMatchObject({ from: "20 sites", to: "22 sites" });
    const types = db.select({ t: workflow_events.event_type }).from(workflow_events).all().map((e) => e.t);
    expect(types).toEqual(expect.arrayContaining(["fact.added", "fact.value_changed", "library.facts_changed"]));
  });
});

describe("fact proposals from the library (D-101)", () => {
  it("names what a figure counts, and skips noise", () => {
    const key = (t: string) => mentionKey(t, extractNumbers(t)[0]);
    expect(key("We employ 4,900 employees")).toBe("employee");
    expect(key("99.9% uptime every month")).toBe("% uptime");
    expect(key("$44B in receivables")).toBe("$ receivable");
    expect(key("See page 4 of the attachment")).toBeNull();
    expect(key("Call 800 now")).toBeNull();
    expect(proposalLabel("% uptime")).toBe("Uptime (%)");
    expect(proposalLabel("site")).toBe("Sites");
    expect(proposalLabel("year experience")).toBe("Years experience");
  });

  it("proposes a figure stated in three answers that no fact covers, with its values; adopting it links the answers", () => {
    const { db, add } = seed();
    const bodies = ["TSI runs 20 sites across the US.", "Our 20 sites share one platform.", "Service comes from 11 sites.", "We have 10,000 employees at 20 sites."];
    const rows = bodies.map((b, i) => add(`Q${i}`, b, { metadata: { facts_check: { text_hash: textHash(b), at: "t", flags: [{ kind: "number_check", verdict: "amber", claim_text: b, detail: `"${/\d+ sites/.exec(b)![0]}" is not in the registry yet` }], unregistered: 1 } } }));
    // Stated in two answers only: not yet a proposal. A figure the registry covers is never one.
    add("Other", "We answer in 2 languages. We answer in 2 languages.");
    add("Other 2", "Support in 2 languages.");

    const [p, ...rest] = factProposals(db);
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ key: "site", label: "Sites", answers: 4 });
    expect(p.values.map((v) => [v.text, v.answers])).toEqual([["20 sites", 3], ["11 sites", 1]]);

    const r = adoptProposal(db, { key: "site", label: "Sites", value_text: "20", where: "Facilities list", owner_id: null, actor_id: "connor.laughlin" });
    expect(r.message).toBe("Added Sites. 4 library answers state it; 1 disagrees.");
    const links = db.select().from(fact_links).all();
    expect(links.map((l) => l.verdict).sort()).toEqual(["green", "green", "green", "red"]);
    const meta = db.select().from(content_items).where(eq(content_items.content_item_id, rows[2].content_item_id)).get()!.metadata as { facts_check: { flags: Array<{ verdict: string }>; unregistered: number } };
    expect(meta.facts_check.flags.map((f) => f.verdict)).toEqual(["red"]);
    expect(meta.facts_check.unregistered).toBe(0);
    expect(factProposals(db)).toEqual([]);
  });

  it("a dismissed proposal stays dismissed", () => {
    const { db, add } = seed();
    for (const i of [1, 2, 3]) add(`Q${i}`, `Coverage from ${i + 10} sites.`);
    expect(factProposals(db)).toHaveLength(1);
    dismissProposal(db, { key: "site", actor_id: "nikki.parker" });
    expect(factProposals(db)).toEqual([]);
  });
});
