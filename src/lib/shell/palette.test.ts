import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import { content_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import type { Act } from "@/lib/today/acts";
import { goToEntries, matchesQuery, searchPalette } from "./palette";
import { askRow, helpOffer } from "./palette-entries";

function seed() {
  const db = openDb(":memory:");
  const sgi = db.insert(rfp_opportunities).values({ rfp_name: "Collections Services", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26" }).returning().get();
  const other = db.insert(rfp_opportunities).values({ rfp_name: "Parking citations", issuer_name: "City of Regina" }).returning().get();
  const add = (label: string, text: string, ordinal: number) =>
    db.insert(requirements).values({ rfp_id: sgi.rfp_id, source_label: label, requirement_text: text, normalized_requirement: text, category: "x", ordinal }).returning().get();
  const plan = add("14.01", "Describe the 100% recovery plan.", 1);
  add("4.01", "Describe MFA for staff.", 2);
  db.insert(requirements).values({ rfp_id: other.rfp_id, source_label: "4.01", requirement_text: "Describe citation intake.", normalized_requirement: "x", category: "x", ordinal: 1 }).run();
  const answer = (text: string, version: number) =>
    db.insert(response_items).values({ rfp_id: sgi.rfp_id, requirement_id: plan.requirement_id, response_text: text, version }).run();
  answer("Our skip-tracing partners locate debtors.", 1);
  answer("We recover through a phased contact plan.", 2);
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

  it("finds an RFP by the short name the app shows", () => {
    const { db, sgi } = seed();
    expect(searchPalette(db, { query: "sgi" }).rfps.map((r) => r.href)).toEqual([`/rfps/${sgi.rfp_id}`]);
    expect(searchPalette(db, { query: "SGI RFP 26" }).rfps.map((r) => r.href)).toEqual([`/rfps/${sgi.rfp_id}`]);
  });

  it("inside an RFP finds that RFP's requirements, labels that start with the query first", () => {
    const { db, sgi, other } = seed();
    const found = searchPalette(db, { query: "4.01", rfpId: sgi.rfp_id });
    expect(found.requirementsScope).toBe("rfp");
    expect(found.requirements.map((h) => h.detail)).toEqual(["4.01", "14.01"]);
    expect(found.requirements[0].href).toMatch(new RegExp(`^/rfps/${sgi.rfp_id}/drafting\\?requirement=`));
    expect(searchPalette(db, { query: "4.01", rfpId: other.rfp_id }).requirements.map((h) => h.label)).toEqual(["Describe citation intake."]);
  });

  it("finds a requirement in any RFP by naming the RFP, or by a bare label outside one", () => {
    const { db, sgi, other } = seed();
    const named = searchPalette(db, { query: "saskatchewan 4.01", rfpId: other.rfp_id });
    expect(named.requirementsScope).toBe("all");
    expect(named.requirements.map((h) => h.label)).toEqual(["Describe MFA for staff."]);
    expect(named.requirements[0].href).toContain(`/rfps/${sgi.rfp_id}/`);
    expect(named.requirements[0].detail).toMatch(/4\.01$/);
    // A bare label outside an RFP is a label prefix in every RFP: 4.01 twice, never 14.01.
    expect(searchPalette(db, { query: "4.01" }).requirements.map((h) => h.label).sort()).toEqual(["Describe MFA for staff.", "Describe citation intake."]);
    expect(searchPalette(db, { query: "mf" }).requirements).toEqual([]);
  });

  it("finds answers by the text of their latest version only", () => {
    const { db, sgi } = seed();
    expect(searchPalette(db, { query: "phased contact" }).answers?.map((a) => a.label)).toEqual(["Describe the 100% recovery plan."]);
    expect(searchPalette(db, { query: "skip-tracing" }).answers).toEqual([]);
    expect(searchPalette(db, { query: "phased", rfpId: sgi.rfp_id }).answers?.[0].detail).toBe("14.01");
    expect(searchPalette(db, { query: "ph" }).answers).toEqual([]);
    // An answer to a question already listed under Requirements isn't listed twice.
    const both = searchPalette(db, { query: "plan" });
    expect(both.requirements.map((r) => r.label)).toEqual(["Describe the 100% recovery plan."]);
    expect(both.answers).toEqual([]);
  });

  it("lists your open acts, filtered by the query, without the ones waiting on others", () => {
    const { db } = seed();
    const act = (id: string, title: string, group: Act["group"]) =>
      ({ id, title, group, kind: "draft", priority: "normal", dueAt: null, href: `/x/${id}`, rfpName: "Collections Services", objectLabel: "SGI" }) as unknown as Act;
    const acts = [act("a", "Assign an owner", "anytime"), act("b", "Chase Dani", "waiting"), act("c", "Review MFA answer", "due_today")];
    expect(searchPalette(db, { query: "", acts }).acts?.map((a) => a.label)).toEqual(["Review MFA answer", "Assign an owner"]);
    expect(searchPalette(db, { query: "mfa", acts }).acts?.map((a) => a.href)).toEqual(["/x/c"]);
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
    expect(inside.find((e) => e.label === "Draft")?.href).toBe("/rfps/abc/drafting");
    expect(matchesQuery("lib rev", "Library review queue")).toBe(true);
    expect(matchesQuery("write x", "Write")).toBe(false);
  });

  it("gives every entry its own id, since the palette keys rows by id (design audit S1-03)", () => {
    for (const path of ["/today", "/rfps/abc/drafting", "/rfps/abc/review/approve"]) {
      const ids = goToEntries(path).map((e) => e.id);
      expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    }
  });
});

// WO-ask step 1 item 7: with Ask on, "Ask the app" becomes one row that opens Ask with the words typed.
describe("the palette's Ask row", () => {
  it("opens Ask empty, or with what was typed waiting in the composer", () => {
    expect(askRow("")).toEqual({ label: "Ask\u2026", prompt: undefined, first: false });
    expect(askRow("  ")).toEqual({ label: "Ask\u2026", prompt: undefined, first: false });
    expect(askRow(" sgi due dates ")).toEqual({ label: "Ask \u201csgi due dates\u201d", prompt: "sgi due dates", first: false });
  });

  it("comes first for a question to the app, and last after a search", () => {
    expect(askRow("how do I assign a writer").first).toBe(true);
    expect(askRow("which RFPs are due next?").first).toBe(true);
    expect(askRow("MFA").first).toBe(false);
  });
});

// D-134 and WO-ask step 1 item 7: Ask takes over only the model's answer. The word-matched topics,
// free and each with its Show me, stay in ⌘K with Ask on.
describe("the palette's How do I", () => {
  it("keeps the topics and their Show me with Ask on", () => {
    const off = helpOffer("how do I ask an expert", false, false);
    const on = helpOffer("how do I ask an expert", true, false);
    expect(on.topics[0]?.id).toBe("expert");
    expect(on.topics).toEqual(off.topics);
    expect(on.topics.every((t) => t.href)).toBe(true);
    expect(helpOffer("vacation", true, false).topics[0]?.id).toBe("away");
  });

  it("offers Ask the app only with Ask off, on a question of three words, until it has answered", () => {
    expect(helpOffer("how do I ask an expert", false, false).askApp).toBe(true);
    expect(helpOffer("how do I ask an expert", true, false).askApp).toBe(false);
    expect(helpOffer("how do I ask an expert", false, true).askApp).toBe(false);
    expect(helpOffer("how do", false, false).askApp).toBe(false);
  });

  it("shows nothing before anything is typed", () => {
    expect(helpOffer("  ", true, false)).toEqual({ topics: [], askApp: false });
  });
});
