import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mintCard } from "@/lib/actions/cards";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { content_items, fact_stewardship, facts_registry, people } from "@/lib/domain/schema";
import { contentHash } from "@/lib/retrieve/import";
import { factProposals } from "./proposals";
import { NOBODY, REGISTRY_ACTIONS } from "./registry-actions";
import { addFact } from "./stewardship";

// The facts registry's acts, defined once. Ask may act here (ASK_ACTS on top of ASK and CSP=enforce).
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const SA: Principal = { person_id: "p-connor", actor_id: "connor.laughlin", role: "super_admin", via: "ask", correlation_id: "ask.connor.t1" };
const act = (name: keyof typeof REGISTRY_ACTIONS) => REGISTRY_ACTIONS[name] as unknown as ActionDef;

function setup() {
  const db: Db = openDb(":memory:");
  db.insert(people)
    .values([
      { person_id: "p-connor", name: "Connor Laughlin" },
      { person_id: "p-walt", name: "Walt Okafor" },
      { person_id: "p-xena", name: "Xena Park" },
    ])
    .run();
  db.insert(facts_registry).values({ fact_id: "headcount", label: "Employees", value_text: "10,000+", value_number: 10000, unit: "employees", source: "registry", governance: "verified", as_of: "2026-01-01" }).run();
  const uptime = addFact(db, { label: "Uptime", value_text: "99.9%", where: "Ops report", owner_id: null, actor_id: "connor.laughlin" });
  if (!uptime.ok) throw new Error(uptime.message);
  for (const i of [1, 2, 3])
    db.insert(content_items).values({ title: `Q${i}`, content_type: "atomic_answer", content_text_or_reference: `Coverage from ${i + 10} sites.`, content_hash: contentHash(`Q${i}`, `${i}`), origin: "responsive_export" }).run();
  const app = db.select().from(facts_registry).all().find((f) => f.label === "Uptime")!;
  return { db, app: app.fact_id };
}

const preview = (name: keyof typeof REGISTRY_ACTIONS, db: Db, input: Record<string, unknown>) => act(name).preview!(input, { db, principal: SA });

describe("who keeps a fact", () => {
  it("is set on a card that says who, the backup and how often, keeping what the input leaves out", async () => {
    const { db } = setup();
    expect(await preview("fact_set_owner", db, { fact_id: "headcount", owner_id: "p-walt", backup_id: "p-xena", review_every_days: 90 })).toMatchObject({
      says: "Make Walt Okafor the owner of Employees, with Xena Park as backup, checked every 90 days",
    });
    expect(await runAction(act("fact_set_owner"), SA, { fact_id: "headcount", owner_id: "p-walt", backup_id: "p-xena", review_every_days: 90 }, { db })).toMatchObject({ ok: true });
    // Only the interval named: the owner and backup stay.
    expect(await runAction(act("fact_set_owner"), SA, { fact_id: "headcount", owner_id: null, backup_id: null, review_every_days: 180 }, { db })).toMatchObject({ ok: true });
    expect(db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, "headcount")).get()).toMatchObject({ owner_id: "p-walt", backup_id: "p-xena", review_every_days: 180 });
    // "none" clears.
    expect(await preview("fact_set_owner", db, { fact_id: "headcount", backup_id: NOBODY })).toMatchObject({ says: "Make Walt Okafor the owner of Employees, with no backup, checked every 180 days" });
  });

  it("refuses what the page refuses, and a change that changes nothing", async () => {
    const { db } = setup();
    const refused = async (input: Record<string, unknown>) => ((await preview("fact_set_owner", db, { fact_id: "headcount", ...input })) as { message: string }).message;
    expect(await refused({ owner_id: "p-nobody" })).toBe("Choose an owner from the directory.");
    expect(await refused({ owner_id: "p-walt", backup_id: "p-walt" })).toBe("The backup has to be someone other than the owner.");
    expect(await refused({ review_every_days: 3 })).toBe("Check it every 7 to 730 days.");
    expect(await refused({})).toBe("That is who keeps Employees now.");
    expect(await refused({ fact_id: "gone" })).toBe("No registry fact with this id.");
  });

  it("is a super admin's to set", async () => {
    const { db } = setup();
    const writer: Principal = { ...SA, role: "writer" };
    expect(await mintCard(db, act("fact_set_owner"), writer, { fact_id: "headcount", owner_id: "p-walt" })).toMatchObject({ ok: false, code: "not_allowed" });
  });
});

describe("the attestations' previews", () => {
  it("name the fact and the value as they stand", async () => {
    const { db, app } = setup();
    expect(await preview("fact_confirm", db, { fact_id: "headcount" })).toMatchObject({ says: "Confirm Employees still reads 10,000+, as of today" });
    // D-534: a check on an earlier day says the day; a later one is refused before the card.
    expect(await preview("fact_confirm", db, { fact_id: "headcount", on: "2026-03-02" })).toMatchObject({ says: "Confirm Employees still reads 10,000+, as of Mar 2, 2026" });
    expect(await preview("fact_confirm", db, { fact_id: "headcount", on: "2999-01-01" })).toMatchObject({ message: "A check cannot be dated after today." });
    expect(await preview("fact_change_value", db, { fact_id: app, value_text: "99.95%", where: "Ops report, Q3" })).toMatchObject({
      // The new value is Ask's wording, shown on the card beside the words it came from, not in the sentence.
      says: "Change Uptime from 99.9% to the new value on this card, and read every library answer that states it again",
    });
    expect(await preview("fact_change_value", db, { fact_id: "headcount", value_text: "12,000", where: "HR" })).toMatchObject({ message: expect.stringMatching(/the registry file/) });
    expect(await preview("fact_change_value", db, { fact_id: app, value_text: "99.9%", where: "x" })).toMatchObject({ message: "That is the value it already has." });
  });

  it("add or dismiss a proposed figure only while it is still proposed", async () => {
    const { db } = setup();
    const [p] = factProposals(db);
    expect(await preview("fact_adopt_proposal", db, { key: p.key, label: "Sites", value_text: "11", where: "Facilities list", owner_id: "p-walt" })).toMatchObject({
      says: "Add the figure that 3 library answers state as a verified fact, named and valued as on this card, kept by Walt Okafor, and link the answers that state it",
    });
    expect(await preview("fact_dismiss_proposal", db, { key: p.key })).toMatchObject({ says: "Dismiss Sites, so it is never proposed as a fact again" });
    expect(await runAction(act("fact_dismiss_proposal"), SA, { key: p.key }, { db })).toMatchObject({ ok: true });
    expect(await preview("fact_dismiss_proposal", db, { key: p.key })).toMatchObject({ message: "That figure is not proposed as a fact any more." });
    expect(await preview("fact_adopt_proposal", db, { key: p.key, label: "Sites", value_text: "11", where: "x", owner_id: null })).toMatchObject({ message: "That figure is not proposed as a fact any more." });
  });
});
