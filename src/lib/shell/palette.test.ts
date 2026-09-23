import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { goToEntries, matchesQuery, searchPalette } from "./palette";

function seed() {
  const db = openDb(":memory:");
  const sgi = db.insert(rfp_opportunities).values({ rfp_name: "Collections Services", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26" }).returning().get();
  const other = db.insert(rfp_opportunities).values({ rfp_name: "Parking citations", issuer_name: "City of Regina" }).returning().get();
  const add = (label: string, text: string, ordinal: number) =>
    db.insert(requirements).values({ rfp_id: sgi.rfp_id, source_label: label, requirement_text: text, normalized_requirement: text, category: "x", ordinal }).run();
  add("14.01", "Describe the 100% recovery plan.", 1);
  add("4.01", "Describe MFA for staff.", 2);
  const item = (title: string, trust: "approved_trusted" | "archived") =>
    db.insert(content_items).values({ title, content_type: "atomic_answer", content_text_or_reference: "x", content_hash: title, origin: "responsive_export", trust_status: trust }).run();
  item("MFA for remote staff", "approved_trusted");
  item("MFA (old wording)", "archived");
  return { db, sgi, other };
}

describe("command palette search", () => {
  it("finds RFPs by name, issuer or solicitation number", () => {
    const { db, sgi } = seed();
    expect(searchPalette(db, { query: "26-26" }).rfps.map((r) => r.href)).toEqual([`/rfps/${sgi.rfp_id}`]);
    expect(searchPalette(db, { query: "regina" }).rfps[0].label).toBe("Parking citations");
    expect(searchPalette(db, { query: "" }).rfps).toHaveLength(2);
  });

  it("finds requirements only in the current RFP, labels that start with the query first", () => {
    const { db, sgi, other } = seed();
    const hits = searchPalette(db, { query: "4.01", rfpId: sgi.rfp_id }).requirements;
    expect(hits.map((h) => h.detail)).toEqual(["4.01", "14.01"]);
    expect(hits[0].href).toMatch(new RegExp(`^/rfps/${sgi.rfp_id}/drafting\\?requirement=`));
    expect(searchPalette(db, { query: "4.01", rfpId: other.rfp_id }).requirements).toEqual([]);
    expect(searchPalette(db, { query: "4.01" }).requirements).toEqual([]);
  });

  it("treats % and _ as text and hides archived library items", () => {
    const { db, sgi } = seed();
    expect(searchPalette(db, { query: "100%", rfpId: sgi.rfp_id }).requirements.map((h) => h.detail)).toEqual(["14.01"]);
    expect(searchPalette(db, { query: "%" }).library).toEqual([]);
    const lib = searchPalette(db, { query: "mfa" }).library;
    expect(lib.map((l) => l.label)).toEqual(["MFA for remote staff"]);
    expect(lib[0].detail).toBe("Approved");
  });

  it("offers the RFP's stages only inside an RFP", () => {
    expect(goToEntries("/today").some((e) => e.id.startsWith("go:stage:"))).toBe(false);
    const inside = goToEntries("/rfps/abc/drafting");
    expect(inside.find((e) => e.label === "Write")?.href).toBe("/rfps/abc/drafting");
    expect(matchesQuery("lib rev", "Library review queue")).toBe(true);
    expect(matchesQuery("write x", "Write")).toBe(false);
  });
});
