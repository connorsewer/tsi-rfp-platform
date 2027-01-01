import fs from "node:fs";
import type { BuyerRef } from "@/lib/extract/row-name";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { requirement_gates, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { buyerMatrix, linkMatrixRow, printedMatrix, setMatrixComply, setMatrixPrint, switchMatrix } from "../matrix";
import { approveNote, writeNoteVersion } from "../matrix-notes";
import { proposalBody } from "./build";
import { fillProposal, matrixTable, type BodyItem, type ProposalFields } from "./fill";
import { templatePath } from "./templates";

/** D-298, part C: the compliance matrix in the response's Word file. */

const NIKKI: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-1" };

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "NJNG AR Collection", issuer_name: "NJNG", lifecycle_state: "drafting" }).returning().get();
  let n = 0;
  const row = (kind: "question" | "heading" | "instruction", text: string, extra: Partial<typeof requirements.$inferInsert> = {}) =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: n++, category: "general", kind, heading_level: kind === "heading" ? 1 : null, requirement_text: text, normalized_requirement: text, mandatory_level: "mandatory", ...extra })
      .returning()
      .get();
  const scope = row("heading", "Collection Services", { source_label: "1" });
  const skip = row("instruction", "Account research and skip tracing.", { source_label: "1.3" });
  const payments = row("instruction", "Processing of customer payments.", { source_label: "1.4" });
  const recalls = row("instruction", "Coordination of account recalls with the incumbent.", { source_label: "4.3" });
  const cs4 = row("question", "Describe how you process customer payments.", { source_label: "CS 4" });
  const pricing = row("heading", "Pricing", { source_label: "10" });
  const price = row("question", "State your contingency fee.", { source_label: "10.1" });
  const other = row("heading", "Other", { source_label: "11" });
  const last = row("question", "Anything else?", { source_label: "11.1" });
  return { db, rfp_id: rfp.rfp_id, scope, skip, payments, recalls, cs4, pricing, price, other, last };
}

const full: ProposalFields = {
  response_title: "Revenue recovery for Acme Health",
  client: "Acme Health System",
  rfp_number: "2026-117",
  rfp_title: "Early-Out and Bad Debt Recovery Services",
  submitted_on: "October 19, 2026",
  buyer_name: "Jordan Rivera",
  buyer_title: "Director of Procurement",
  buyer_org: "Acme Health System",
  buyer_address: "100 Main Street",
  buyer_city: "Chicago, IL 60601",
  salutation: "Ms. Rivera",
  outcome: "lift recoveries while protecting the patient relationship",
  goal: "reduce aged A/R without harming patient satisfaction",
  contact_name: "Nikki Parker",
  contact_title: "Director, Proposal Management",
  contact_email: "nikki@example.com",
  contact_phone: "215.555.0100",
  lead: "TSI recovers more of Acme's aged balances.",
  summary: "Acme needs a partner that can **recover more**.\n\n• Proven program\n• Compliance first",
  closing_line: "We'd welcome a conversation.",
  closing_headline: "Let's talk",
  signer_name: "",
  signer_title: "",
  letter_body: "",
};

const shape = (body: BodyItem[]) => body.map((b) => (b.kind === "heading" ? `H${b.level} ${b.text}` : b.kind === "matrix" ? "MATRIX" : b.label));

describe("the compliance matrix in Word (D-298)", () => {
  it("prints the latest notes, approved or not (D-565), and a Comply that still holds: never an unset or a stale Yes", () => {
    const s = setup();
    expect(printedMatrix(s.db, s.rfp_id)).toBeNull();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id });
    writeNoteVersion(s.db, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, note_text: "TSI runs skip tracing in house.", by: null, correlation_id: "c" });
    approveNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, version: 1 });
    writeNoteVersion(s.db, { rfp_id: s.rfp_id, requirement_id: s.recalls.requirement_id, note_text: "Notes nobody approved yet.", by: null, correlation_id: "c" });
    setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.skip.requirement_id, comply: "yes" });
    setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, comply: "yes" });
    // A gate that came after the Yes: the Yes no longer holds, so the cell stays empty.
    s.db.insert(requirement_gates).values({ rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, gate_category: "license", system_classification: "pass_candidate", system_rationale: "A state license.", confidence: 0.8, final_disposition: "unresolved" }).run();
    const rows = new Map(printedMatrix(s.db, s.rfp_id)!.rows.map((r) => [r.section, r]));
    expect(rows.get("1.3")).toMatchObject({ comply: "Yes", where: [], notes: "TSI runs skip tracing in house." });
    expect(rows.get("1.4")).toMatchObject({ comply: null, where: [{ ref: "CS 4", target_id: s.cs4.requirement_id }], notes: null });
    expect(rows.get("4.3")).toMatchObject({ comply: null, notes: "Notes nobody approved yet." });
    expect(rows.get("CS 4")).toMatchObject({ where: [{ ref: "CS 4", target_id: s.cs4.requirement_id }] });
  });

  it("goes after everything under the heading the team chose, or at the end", () => {
    const s = setup();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true, after_requirement_id: s.pricing.requirement_id });
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))).toEqual(["H1 1 Collection Services", "CS 4", "H1 10 Pricing", "10.1", "MATRIX", "H1 11 Other", "11.1"]);
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true, after_requirement_id: null });
    expect(shape(proposalBody(s.db, s.rfp_id, "latest")).at(-1)).toBe("MATRIX");
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: false });
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))).not.toContain("MATRIX");
  });

  it("names each answer with the page it starts on, from a bookmark Word fills in on open", async () => {
    const s = setup();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.payments.requirement_id, answered_by: s.cs4.requirement_id });
    const body = proposalBody(s.db, s.rfp_id, "latest");
    const template = fs.readFileSync(templatePath("tsi"));
    const { buffer } = await fillProposal(template, {
      template: "tsi",
      cover: "editorial",
      lockup: "tsi",
      fields: full,
      body,
      appendices: [],
    });
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    const name = `_Sig${s.cs4.requirement_id.replace(/[^A-Za-z0-9]/g, "")}`.slice(0, 40);
    expect(xml.match(new RegExp(`<w:bookmarkStart w:id="\\d+" w:name="${name}"/>`, "g"))).toHaveLength(1);
    expect(xml).toContain(`PAGEREF ${name} \\h`);
    expect(xml).toContain("Compliance Matrix");
    expect(xml).toMatch(/<w:tr><w:trPr><w:tblHeader\/><\/w:trPr>.*RFP section.*Requirement.*Comply.*Where answered.*Notes/);
    // Only what a row points at carries a bookmark: the three questions (each its own row), no heading.
    expect(xml.match(/<w:bookmarkStart w:id="\d+" w:name="_Sig/g)).toHaveLength(3);
  });

  it("prints a link to something outside the file by its name alone", () => {
    const xml = matrixTable([{ id: "r", section: "4.2", requirement: "A transition plan.", comply: "Yes", where: [{ ref: "Exhibit D" as BuyerRef, target_id: "x" }], notes: null }], new Set());
    expect(xml).toContain("Exhibit D");
    expect(xml).not.toContain("PAGEREF");
  });

  it("keeps a numbered child at the same level inside the chosen heading, as the outline nests it", () => {
    const s = setup();
    // "10" and "10.2" both read as level 1: 10 still holds 10.2, so the matrix goes after 10.2's question.
    const sub = s.db.insert(requirements).values({ rfp_id: s.rfp_id, ordinal: 6.5, category: "general", kind: "heading", heading_level: 1, source_label: "10.2", requirement_text: "Fees", normalized_requirement: "Fees", mandatory_level: "mandatory" }).returning().get();
    s.db.insert(requirements).values({ rfp_id: s.rfp_id, ordinal: 6.6, category: "general", kind: "question", source_label: "10.2.1", requirement_text: "List any other fees.", normalized_requirement: "List any other fees.", mandatory_level: "mandatory" }).run();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true, after_requirement_id: s.pricing.requirement_id });
    const order = shape(proposalBody(s.db, s.rfp_id, "latest"));
    expect(order.indexOf("MATRIX")).toBe(order.indexOf("10.2.1") + 1);
    expect(order.indexOf(`H2 10.2 ${sub.requirement_text}`)).toBeLessThan(order.indexOf("MATRIX"));
  });

  it("leaves the matrix out when every row is left out", () => {
    const s = setup();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    for (const r of [s.skip, s.payments, s.recalls, s.cs4, s.price, s.last]) setMatrixPrint(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: r.requirement_id, print: false });
    expect(printedMatrix(s.db, s.rfp_id)!.rows).toEqual([]);
    expect(shape(proposalBody(s.db, s.rfp_id, "latest"))).not.toContain("MATRIX");
  });

  it("leaves RFP section empty for a row the RFP gave no number, and holds Submit for an exception without approved notes", () => {
    const s = setup();
    const bare = s.db.insert(requirements).values({ rfp_id: s.rfp_id, ordinal: 1.5, category: "general", kind: "instruction", requirement_text: "Monthly reporting by tier.", normalized_requirement: "Monthly reporting by tier.", mandatory_level: "mandatory" }).returning().get();
    switchMatrix(s.db, NIKKI, { rfp_id: s.rfp_id, on: true });
    expect(printedMatrix(s.db, s.rfp_id)!.rows.find((r) => r.id === bare.requirement_id)!.section).toBe("");
    linkMatrixRow(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.recalls.requirement_id, answered_by: s.cs4.requirement_id });
    const before = buyerMatrix(s.db, s.rfp_id).notes_open;
    setMatrixComply(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.recalls.requirement_id, comply: "exception" });
    writeNoteVersion(s.db, { rfp_id: s.rfp_id, requirement_id: s.recalls.requirement_id, note_text: "A draft nobody approved.", by: null, correlation_id: "c" });
    expect(buyerMatrix(s.db, s.rfp_id).notes_open).toBe(before + 1);
    approveNote(s.db, NIKKI, { rfp_id: s.rfp_id, requirement_id: s.recalls.requirement_id, version: 1 });
    expect(buyerMatrix(s.db, s.rfp_id).notes_open).toBe(before);
  });

  it("prints the RFP's own words as they are, a * included", () => {
    const xml = matrixTable([{ id: "r", section: "2.1", requirement: "Report *all* placements.", comply: null, where: [], notes: null }], new Set());
    expect(xml).toContain("Report *all* placements.");
    expect(xml).not.toContain("<w:i/>");
  });
});
