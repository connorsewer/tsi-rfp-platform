import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { requirementFilesOf } from "@/lib/extract/sources";
import { buildDocumentContext } from "@/lib/extract/context";
import { AddFilesError, addFilesToRfp, packageChanges } from "./add-files";
import { correctPackageItem, corrections, roundOf } from "./corrections";
import { backgroundKind, kindLine, settleRole } from "./file-roles";
import { addendaToCheck } from "./addendum-impact";
import { runInventory } from "./inventory";
import { createStubGateway } from "./stub-gateway";
import { document_chunks } from "@/lib/domain/schema";

let db: Db;
let rfp_id: string;

beforeEach(() => {
  db = openDb(":memory:");
  rfp_id = db.insert(rfp_opportunities).values({ rfp_name: "Roles test", issuer_name: "Example County" }).returning().get().rfp_id;
});
afterEach(() => {
  fs.rmSync(path.join("data", "packages", rfp_id), { recursive: true, force: true });
});

const file = (original_filename: string, text: string, background?: { kind: "earlier_round" | "buyer_report" | "past_bid" | "contract" | "background"; round?: number | null }) => ({
  original_filename,
  buffer: Buffer.from(text),
  ...(background ? { background } : {}),
});
const rows = () => db.select().from(package_items).where(eq(package_items.rfp_id, rfp_id)).all();
const byName = (n: string) => rows().filter((r) => r.original_filename === n);

describe("a file's role", () => {
  it("settles the type and version so they never disagree", () => {
    const rfp = { document_type: "questionnaire", version_status: "current" };
    const bg = { document_type: "earlier_round", version_status: "reference" };
    expect(settleRole(rfp, { document_type: "contract" })).toEqual({ document_type: "contract", version_status: "reference" });
    expect(settleRole(rfp, { version_status: "reference" })).toEqual({ document_type: "background", version_status: "reference" });
    expect(settleRole(bg, { version_status: "reference" })).toEqual({ document_type: "earlier_round", version_status: "reference" });
    // Moved back to Part of this RFP without a type: the kind is cleared, so the inventory types it again.
    expect(settleRole(bg, { version_status: "unknown" })).toEqual({ document_type: "unknown", version_status: "unknown" });
    expect(settleRole(rfp, { document_type: "terms" })).toEqual({ document_type: "terms", version_status: "current" });
  });

  it("reads the older reference and prior-response values as Background and Past bid", () => {
    expect(backgroundKind({ document_type: "reference", version_status: "reference" })).toBe("background");
    expect(backgroundKind({ document_type: "tsi_prior_response", version_status: "reference" })).toBe("past_bid");
    expect(backgroundKind({ document_type: "reference", version_status: "unknown" })).toBeNull();
    expect(kindLine("earlier_round", 2023)).toBe("Earlier round · 2023");
    expect(kindLine("contract", 2023)).toBe("Past contract");
  });
});

describe("adding background files", () => {
  it("records the kind and the year, never reads it for requirements, and leaves it out of the reads", async () => {
    const result = await addFilesToRfp(db, rfp_id, {
      files: [
        file("RFP 2026.txt", "The vendor must provide a written security plan with the response."),
        file("RFP 2023.txt", "The vendor must provide last round's insurance certificate.", { kind: "earlier_round", round: 2023 }),
      ],
      added_by: "nikki.parker",
    });
    expect(result.added.map((a) => a.background)).toEqual([null, "earlier_round"]);
    const [rfp, old] = [byName("RFP 2026.txt")[0], byName("RFP 2023.txt")[0]];
    expect(old).toMatchObject({ document_type: "earlier_round", version_status: "reference", required_for_response: false, requirements_source: null });
    expect(roundOf(db, rfp_id, old.package_item_id)).toBe(2023);
    expect(roundOf(db, rfp_id, rfp.package_item_id)).toBeNull();
    // The record says who set it, as the pencil does.
    expect(corrections(db, rfp_id).get(old.package_item_id)).toMatchObject({ by: "nikki.parker" });

    // Text is read for Ask, but neither read for requirements nor put in the model's context.
    expect(db.select().from(document_chunks).where(eq(document_chunks.package_item_id, old.package_item_id)).all().length).toBeGreaterThan(0);
    expect(requirementFilesOf(rows()).chosen).not.toContain(old.package_item_id);
    expect(buildDocumentContext(db, rfp_id).items.map((i) => i.package_item_id)).not.toContain(old.package_item_id);
    expect(buildDocumentContext(db, rfp_id).excluded_reference).toContain("RFP 2023.txt");
  });

  it("ignores a Read for requirements choice on a background file", async () => {
    await addFilesToRfp(db, rfp_id, { files: [{ ...file("Report.txt", "A report about the buyer.", { kind: "buyer_report" }), requirements_source: true }], added_by: "nikki.parker" });
    expect(byName("Report.txt")[0].requirements_source).toBeNull();
  });

  it("asks for the year of an earlier round, and refuses the whole batch without it", async () => {
    await expect(addFilesToRfp(db, rfp_id, { files: [file("A.txt", "text about work"), file("B.txt", "text about the old round", { kind: "earlier_round" })], added_by: "nikki.parker" })).rejects.toBeInstanceOf(AddFilesError);
    expect(rows()).toHaveLength(0);
    await expect(addFilesToRfp(db, rfp_id, { files: [file("B.txt", "text about the old round", { kind: "earlier_round", round: 23 })], added_by: "nikki.parker" })).rejects.toThrow(/year/);
  });

  it("never lists a background file as waiting to be typed", async () => {
    await addFilesToRfp(db, rfp_id, { files: [file("Contract.txt", "The contract term is three years.", { kind: "contract" }), file("Addendum.txt", "Addendum one moves the date.")], added_by: "nikki.parker" });
    expect(packageChanges(db, rfp_id).since_inventory.map((f) => f.original_filename)).toEqual(["Addendum.txt"]);
    // Nor is it something the attestation missed, or an addendum to check.
    expect(packageChanges(db, rfp_id).since_attestation.map((f) => f.original_filename)).not.toContain("Contract.txt");
  });

  it("never asks anyone to check a background file as an addendum", async () => {
    await addFilesToRfp(db, rfp_id, { files: [file("RFP.txt", "The vendor must submit a plan.")], added_by: "nikki.parker" });
    db.insert(requirements).values({ rfp_id, requirement_text: "Submit a plan.", normalized_requirement: "submit a plan.", category: "experience" }).run();
    await new Promise((r) => setTimeout(r, 5));
    await addFilesToRfp(db, rfp_id, { files: [file("Old round.txt", "Submit a plan by the deadline.", { kind: "earlier_round", round: 2023 }), file("New addendum.txt", "Submit a plan by a later deadline.")], added_by: "nikki.parker" });
    expect(addendaToCheck(db, rfp_id).map((a) => a.name)).toEqual(["New addendum.txt"]);
  });

  it("stops asking to check a file made background by the pencil after it arrived", async () => {
    await addFilesToRfp(db, rfp_id, { files: [file("RFP.txt", "The vendor must submit a plan.")], added_by: "nikki.parker" });
    db.insert(requirements).values({ rfp_id, requirement_text: "Submit a plan.", normalized_requirement: "submit a plan.", category: "experience" }).run();
    await new Promise((r) => setTimeout(r, 5));
    await addFilesToRfp(db, rfp_id, { files: [file("Report.txt", "A report that names a plan deadline.")], added_by: "nikki.parker" });
    expect(addendaToCheck(db, rfp_id).map((a) => a.name)).toEqual(["Report.txt"]);
    const id = byName("Report.txt")[0].package_item_id;
    correctPackageItem(db, { rfp_id, package_item_id: id, actor_id: "joanna", document_type: "buyer_report", version_status: "reference", required_for_response: false });
    expect(addendaToCheck(db, rfp_id)).toEqual([]);
    expect(packageChanges(db, rfp_id).since_inventory.map((f) => f.original_filename)).toEqual(["RFP.txt"]);
  });

  it("never lets a background file and an RFP document of the same name supersede each other", async () => {
    await addFilesToRfp(db, rfp_id, { files: [file("Questions.txt", "The first RFP's questions.")], added_by: "nikki.parker" });
    await addFilesToRfp(db, rfp_id, { files: [file("Questions.txt", "Last round's questions.", { kind: "earlier_round", round: 2023 })], added_by: "nikki.parker" });
    await addFilesToRfp(db, rfp_id, { files: [file("Questions.txt", "A revised copy of the RFP's questions.")], added_by: "nikki.parker" });
    const all = byName("Questions.txt");
    const bg = all.find((r) => r.version_status === "reference")!;
    const docs = all.filter((r) => r.version_status !== "reference");
    expect(bg.supersedes_package_item_id).toBeNull();
    expect(docs).toHaveLength(2);
    // The revised RFP copy replaces the first RFP copy, not the background file; and nothing replaces the background one.
    const first = docs.find((r) => !r.supersedes_package_item_id)!;
    const revised = docs.find((r) => r.supersedes_package_item_id)!;
    expect(revised.supersedes_package_item_id).toBe(first.package_item_id);
    expect(all.some((r) => r.supersedes_package_item_id === bg.package_item_id)).toBe(false);
    // A second background copy replaces the first background copy.
    await addFilesToRfp(db, rfp_id, { files: [file("Questions.txt", "Last round's questions, reissued.", { kind: "earlier_round", round: 2023 })], added_by: "nikki.parker" });
    expect(byName("Questions.txt").filter((r) => r.supersedes_package_item_id === bg.package_item_id)).toHaveLength(1);
  });
});

describe("changing the role later", () => {
  const add = async () => {
    await addFilesToRfp(db, rfp_id, { files: [file("Plan.txt", "The vendor must submit a plan for the work.")], added_by: "nikki.parker" });
    return byName("Plan.txt")[0].package_item_id;
  };
  const fix = (package_item_id: string, input: Partial<Parameters<typeof correctPackageItem>[1]>) =>
    correctPackageItem(db, { rfp_id, package_item_id, actor_id: "joanna", document_type: "questionnaire", version_status: "current", required_for_response: true, ...input });

  it("sets a year, fixes a wrong one, and drops it when the kind changes", async () => {
    const id = await add();
    expect(fix(id, { document_type: "earlier_round", version_status: "reference", required_for_response: false, round: 2022 }).ok).toBe(true);
    expect(roundOf(db, rfp_id, id)).toBe(2022);
    // Only the year changes: that is still a correction.
    expect(fix(id, { document_type: "earlier_round", version_status: "reference", required_for_response: false, round: 2023 })).toMatchObject({ ok: true, message: "Plan.txt corrected." });
    expect(roundOf(db, rfp_id, id)).toBe(2023);
    expect(fix(id, { document_type: "earlier_round", version_status: "reference", required_for_response: false, round: 2023 }).message).toBe("Nothing changed.");
    expect(fix(id, { document_type: "contract", version_status: "reference", required_for_response: false }).ok).toBe(true);
    expect(roundOf(db, rfp_id, id)).toBeNull();
    expect(fix(id, { document_type: "earlier_round", version_status: "reference", required_for_response: false, round: 99 }).ok).toBe(false);
    // An earlier round always has its year.
    const other = byName("Plan.txt")[0].package_item_id;
    expect(fix(other, { document_type: "contract", version_status: "reference", required_for_response: false }).ok).toBe(true);
    expect(fix(other, { document_type: "earlier_round", version_status: "reference", required_for_response: false })).toMatchObject({ ok: false, message: expect.stringMatching(/year/) });
  });

  it("types a file again after it goes back to Part of this RFP", async () => {
    const id = await add();
    fix(id, { document_type: "past_bid", version_status: "reference", required_for_response: false });
    expect(corrections(db, rfp_id).get(id)?.fields.has("version_status")).toBe(true);
    // Back, with the type and version left at unknown: the inventory owns them again.
    fix(id, { document_type: "unknown", version_status: "unknown", required_for_response: false });
    expect([...(corrections(db, rfp_id).get(id)?.fields ?? [])]).toEqual([]);
    await runInventory(createStubGateway(), db, rfp_id, "c1");
    expect(byName("Plan.txt")[0].document_type).not.toBe("unknown");
    expect(backgroundKind(byName("Plan.txt")[0])).toBeNull();
    // Back with a type the person picked: that stays theirs.
    fix(id, { document_type: "past_bid", version_status: "reference", required_for_response: false });
    fix(id, { document_type: "terms", version_status: "unknown", required_for_response: false });
    expect(corrections(db, rfp_id).get(id)?.fields.has("document_type")).toBe(true);
  });

  it("leaves a background file out of the inventory's retyping", async () => {
    await addFilesToRfp(db, rfp_id, { files: [file("Old bid.txt", "Our bid last time.", { kind: "past_bid" })], added_by: "nikki.parker" });
    await runInventory(createStubGateway(), db, rfp_id, "c1");
    expect(byName("Old bid.txt")[0]).toMatchObject({ document_type: "past_bid", version_status: "reference" });
    expect(db.select().from(workflow_events).where(eq(workflow_events.event_type, "package_item.corrected")).all()).toHaveLength(1);
  });
});
