import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { applyFactWording, previewFactWording, undoFactWording } from "./fact-wording";

const CERTS = "SOC 2 Type II, FISMA, NIST CSF 2.0, PCI DSS 4.0, HIPAA";

function fact(db: Db, label: string, value_text: string, confirmed = true) {
  const fact_id = label.toLowerCase().replace(/\W+/g, "-");
  db.insert(S.facts_registry).values({ fact_id, label, value_text, source: "registry", governance: "verified" }).run();
  if (confirmed) db.insert(S.fact_stewardship).values({ fact_id, confirmed_at: "2026-11-04T12:00:00Z", confirmed_by: "nikki.parker" }).run();
}

function entry(db: Db, title: string, body: string, extra: Partial<typeof S.content_items.$inferInsert> = {}) {
  return db
    .insert(S.content_items)
    .values({ title, content_type: "atomic_answer", content_text_or_reference: body, content_hash: `h-${title}`, origin: "responsive_export", ...extra })
    .returning()
    .get().content_item_id;
}

const bodyOf = (db: Db, id: string) => db.select().from(S.content_items).where(eq(S.content_items.content_item_id, id)).get()!;

describe("Facts list wording (D-379)", () => {
  it("rewrites the live SOC, SSAE and PCI wordings from the certifications row", () => {
    const db = openDb(":memory:");
    fact(db, "Certifications", CERTS);
    const a = entry(db, "status", "TSI's status as a certified SSAE 18 Type 2 SOC 1 and SOC 2 service provider demonstrates that our administrative and operational controls are effective.");
    const b = entry(db, "pci", "TSI is PCI DDS compliant - Merchant Level 1 and Service Level 1. Additionally, TSI is SSAE 18 Type 2 SOC 2 - ISAE 3000 certified.");
    const c = entry(db, "reports", "TSI maintains SOC 2 Type II and SSAE16 SOC 1 Type II certifications.");
    entry(db, "fine", "TSI holds a SOC 2 Type II report.");
    const out = previewFactWording(db);
    expect(out.answers).toBe(3);
    const after = new Map(out.groups[0].items.map((i) => [i.id, i.body_after]));
    expect(after.get(a)).toBe("TSI's status as a service provider with SSAE 18 Type 2 SOC 1 and SOC 2 reports demonstrates that our administrative and operational controls are effective.");
    expect(after.get(b)).toBe("TSI is PCI DSS compliant - Merchant Level 1 and Service Level 1. Additionally, TSI has an SSAE 18 Type 2 SOC 2 - ISAE 3000 report.");
    expect(after.get(c)).toBe("TSI maintains SOC 2 Type II and SSAE16 SOC 1 Type II reports.");
    expect(out.groups[0].items.find((i) => i.id === b)!.changes.map((x) => x.rule)).toEqual(["pci_dss", "soc_report"]);
    const one = entry(db, "one", "TSI is a certified SOC 2 Type II provider.");
    expect(previewFactWording(db).groups[0].items.find((i) => i.id === one)!.body_after).toBe("TSI is a provider with a SOC 2 Type II report.");
  });

  it("takes out ISO 27001 and HITRUST claims while TSI holds neither, and the old list cannot say it holds them (D-553 M3)", () => {
    const named = openDb(":memory:");
    fact(named, "Certifications", `${CERTS}, ISO 27001, HITRUST`);
    entry(named, "iso", "TSI is ISO 27001 certified.");
    expect(previewFactWording(named).answers).toBe(1);

    const db = openDb(":memory:");
    fact(db, "Certifications", CERTS);
    const id = entry(db, "iso", "TSI is ISO 27001 certified. We protect data.");
    const item = previewFactWording(db).groups[0].items[0];
    expect(item.id).toBe(id);
    expect(item.body_after).toBe("We protect data.");
    expect(item.changes[0].rule).toBe("iso_hitrust_removed");
  });

  it("turns years in business into the founding year, TSI Canada from its own fact, and lists what no rule fixes", () => {
    const db = openDb(":memory:");
    fact(db, "Founded", "1970 (TSI) · 1964 (TSI Canada)");
    const us = entry(db, "us", "Founded in 1970, TSI has been in business for over 54 years.");
    const ca = entry(db, "TSI Canada: how long has your organization been in business?", "We have been in business for sixty (60) years, and we plan on many more years of continued success.");
    const odd = entry(db, "odd", "Founded in 1975, TSI has been in business for 49 years.");
    const prose = entry(db, "prose", "We bring over 54 years of experience to every client.");
    const out = previewFactWording(db);
    const after = new Map(out.groups.flatMap((g) => g.items).map((i) => [i.id, i.body_after]));
    expect(after.get(us)).toBe("TSI has been in business since 1970.");
    expect(after.get(ca)).toBe("We have been in business since 1964, and we plan on many more years of continued success.");
    expect(after.has(odd)).toBe(false);
    expect(after.has(prose)).toBe(false);
    expect(out.groups.flatMap((g) => g.left).map((l) => l.id).sort()).toEqual([odd, prose].sort());
    expect(out.groups.map((g) => g.label)).toEqual(["Founded"]);
  });

  it("chooses the founding year sentence by sentence, from the sentence's subject (Code MUST 1)", () => {
    const db = openDb(":memory:");
    fact(db, "Founded", "1970 (TSI) · 1964 (TSI Canada)");
    const across = entry(db, "across", "TSI has been in business for over 54 years, serving clients across the United States and Canada.");
    const both = entry(db, "both", "TSI has been in business for over 54 years. TSI Canada has been in business for over 60 years.");
    const we = entry(db, "we", "We have been in business for over 54 years. Our Canadian office opened later.");
    const after = new Map(previewFactWording(db).groups.flatMap((g) => g.items).map((i) => [i.id, i.body_after]));
    expect(after.get(across)).toBe("TSI has been in business since 1970, serving clients across the United States and Canada.");
    expect(after.get(both)).toBe("TSI has been in business since 1970. TSI Canada has been in business since 1964.");
    // "We" in an answer that names Canada but not TSI Canada as its subject goes to an expert.
    expect(after.has(we)).toBe(false);
  });

  it("takes the subject only when it is directly the one that has been in business (Code round 2)", () => {
    const db = openDb(":memory:");
    fact(db, "Founded", "1970 (TSI) · 1964 (TSI Canada)");
    const parent = entry(db, "parent", "TSI's parent company has been in business for over 100 years.");
    const brand = entry(db, "brand", "TSI Healthcare has been in operation for 25 years.");
    const out = previewFactWording(db);
    const changed = new Set(out.groups.flatMap((g) => g.items).map((i) => i.id));
    expect(changed.has(parent) || changed.has(brand)).toBe(false);
  });

  it("never turns how long TSI has served a client into a founding year (Code MUST 2)", () => {
    const db = openDb(":memory:");
    fact(db, "Founded", "1970");
    const id = entry(db, "oregon", "TSI has been serving the State of Oregon for 20 years.");
    expect(previewFactWording(db).groups.flatMap((g) => g.items).some((i) => i.id === id)).toBe(false);
  });

  it("does nothing without the fact a rule rests on, nor from a fact nobody has confirmed", () => {
    const db = openDb(":memory:");
    entry(db, "us", "TSI has been in business for over 54 years. TSI is PCI DDS compliant.");
    expect(previewFactWording(db)).toEqual({ groups: [], answers: 0 });
    fact(db, "Founded", "1970", false);
    fact(db, "Certifications", CERTS, false);
    expect(previewFactWording(db)).toEqual({ groups: [], answers: 0 });
  });

  it("applies as a new version, sends an approved answer back to review, skips a stale one, and Undo puts back the words nobody edited since", () => {
    const db = openDb(":memory:");
    fact(db, "Certifications", CERTS);
    const words = "TSI maintains SOC 2 Type II certifications.";
    const a = entry(db, "a", words, { trust_status: "approved_trusted" });
    const b = entry(db, "b", words);
    const c = entry(db, "c", words);
    const versions = Object.fromEntries(previewFactWording(db).groups[0].items.map((i) => [i.id, i.version]));
    db.update(S.content_items).set({ version: 9 }).where(eq(S.content_items.content_item_id, c)).run();

    const r = applyFactWording(db, { items: [a, b, c].map((id) => ({ id, version: versions[id] })), actor_id: "nikki.parker" });
    expect(r.ok && [r.changed, r.backToReview, r.stale]).toEqual([2, 1, ["c"]]);
    expect(bodyOf(db, a).content_text_or_reference).toBe("TSI maintains SOC 2 Type II reports.");
    expect(bodyOf(db, a).trust_status).toBe("review_needed");
    expect(bodyOf(db, c).content_text_or_reference).toBe(words);
    if (!r.ok) return;

    const edited = bodyOf(db, b);
    db.update(S.content_items).set({ version: edited.version + 1, content_text_or_reference: "Someone else's words." }).where(eq(S.content_items.content_item_id, b)).run();
    const u = undoFactWording(db, { batch_id: r.batch_id, actor_id: "nikki.parker" });
    expect(u.ok && [u.restored, u.skipped]).toEqual([1, ["b"]]);
    expect(bodyOf(db, a).content_text_or_reference).toBe(words);
    expect(bodyOf(db, b).content_text_or_reference).toBe("Someone else's words.");
    expect(undoFactWording(db, { batch_id: r.batch_id, actor_id: "nikki.parker" })).toEqual({ ok: false, message: "These changes were already undone." });
  });

  it("needs a person and at least one answer", () => {
    const db = openDb(":memory:");
    expect(applyFactWording(db, { items: [], actor_id: "nikki.parker" })).toEqual({ ok: false, message: "Select at least one answer." });
    expect(applyFactWording(db, { items: [{ id: "x", version: 1 }], actor_id: " " }).ok).toBe(false);
  });
});

describe("inlineDiff", () => {
  it("marks the words taken out and put in, in one line", async () => {
    const { inlineDiff } = await import("./fact-wording");
    expect(inlineDiff("TSI is PCI DDS compliant.", "TSI is PCI DSS compliant.")).toEqual([
      { text: "TSI is PCI ", kind: "same" },
      { text: "DDS", kind: "del" },
      { text: "DSS", kind: "ins" },
      { text: " compliant.", kind: "same" },
    ]);
    expect(inlineDiff("Founded in 1970, TSI has been in business for over 54 years.", "TSI has been in business since 1970.")).toEqual([
      { text: "Founded in 1970,", kind: "del" },
      { text: " TSI has been in business ", kind: "same" },
      { text: "for over 54 years.", kind: "del" },
      { text: "since 1970.", kind: "ins" },
    ]);
  });
});

describe("the Apply card (D-379)", () => {
  it("holds the answers' versions and the facts' values as the person read them", async () => {
    const { REGISTRY_ACTIONS } = await import("@/lib/facts/registry-actions");
    const db = openDb(":memory:");
    fact(db, "Certifications", CERTS);
    const id = entry(db, "a", "TSI maintains SOC 2 Type II certifications.");
    const principal = { person_id: "p-connor", actor_id: "connor.laughlin", role: "super_admin", via: "ask", correlation_id: "t1" } as const;
    const card = (await REGISTRY_ACTIONS.fact_wording_apply.preview!({ content_item_ids: [id], reason: null }, { db, principal } as never)) as { says: string; versions: Record<string, string> };
    expect(Object.keys(card.versions).sort()).toEqual([`content_items:${id}`, "facts_registry:certifications"]);
    expect(card.says).toContain("every Facts list rule that applies to it");
  });
});
