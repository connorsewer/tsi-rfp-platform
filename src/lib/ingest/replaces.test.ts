import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { openDb, type Db } from "@/lib/domain/db";
import { package_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { requirementFilesOf, fileReadOf } from "@/lib/extract/sources";
import { addPackageItems } from "./store";
import { replacedIds, replacesRefusal, setReplaces, isReplaced } from "./replaces";
import { PACKAGE_REVERSERS } from "./package-undo";

/**
 * D-524. A buyer sends a new version of a file under a new name ("v2" to "v3"). A person says it
 * replaces the earlier file; the link is the one fact every reader uses, set by one function for
 * the name match and for the person's choice.
 */

const rfps: string[] = [];
afterEach(() => {
  for (const id of rfps.splice(0)) fs.rmSync(path.join("data", "packages", id), { recursive: true, force: true });
});

function rfp(db: Db, name = "New Jersey") {
  const r = db.insert(rfp_opportunities).values({ rfp_name: name, issuer_name: "NJNG" }).returning().get();
  rfps.push(r.rfp_id);
  return r.rfp_id;
}

async function file(db: Db, rfp_id: string, name: string, body = name, extra: { background?: boolean } = {}) {
  const [row] = await addPackageItems(db, rfp_id, [{ buffer: Buffer.from(body), original_filename: name, source_type: "manual_upload", captured_by: "nikki.parker", ...extra }], { correlation_id: `c-${crypto.randomUUID()}` });
  return row;
}

const by = { actor_id: "nikki.parker", actor_type: "user" as const, correlation_id: "turn-1" };
const row = (db: Db, id: string) => db.select().from(package_items).where(eq(package_items.package_item_id, id)).get()!;

describe("setReplaces (D-524)", () => {
  it("links a differently named new version to the earlier file, and every reader stops reading the earlier one", async () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    const v2 = await file(db, id, "Appendix 1 NJR RFP for AR Collection Solution v2.xlsx", "v2");
    const v3 = await file(db, id, "Appendix 1 NJR RFP for AR Collection Solution v3.xlsx", "v3");
    expect(v3.supersedes_package_item_id).toBeNull();

    const done = setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: v2.package_item_id, by });
    expect(done.ok).toBe(true);
    expect(row(db, v3.package_item_id).supersedes_package_item_id).toBe(v2.package_item_id);

    const rows = db.select().from(package_items).where(eq(package_items.rfp_id, id)).all();
    expect(replacedIds(rows).has(v2.package_item_id)).toBe(true);
    expect(isReplaced(row(db, v2.package_item_id), replacedIds(rows))).toBe(true);
    expect(requirementFilesOf(rows).chosen).toEqual([v3.package_item_id]);
    expect(fileReadOf(db, id, v2.package_item_id).refusal).toMatch(/replaces this one/);

    const e = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(asc(workflow_events.sequence)).all().at(-1)!;
    expect(e.related_object_id).toBe(v3.package_item_id);
    expect(e.metadata).toMatchObject({ supersedes_package_item_id: v2.package_item_id, before: null, by_person: true });
  });

  it("the name match goes through the same function: same event, not chosen by a person", async () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    const a = await file(db, id, "Addendum 1.pdf", "one");
    const b = await file(db, id, "Addendum 1.pdf", "two");
    expect(b.supersedes_package_item_id).toBe(a.package_item_id);
    const e = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(asc(workflow_events.sequence)).all().at(-1)!;
    expect(e.metadata).toMatchObject({ supersedes_package_item_id: a.package_item_id, by_person: false, identical_bytes: false });
  });

  it("refuses a file replacing itself, a cycle, a file already replaced, another RFP's file, and a background file replacing the RFP", async () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    const other = rfp(db, "Minnesota");
    const a = await file(db, id, "RFP v1.pdf", "a");
    const b = await file(db, id, "RFP v2.pdf", "b");
    const c = await file(db, id, "RFP v3.pdf", "c");
    const bg = await file(db, id, "Old proposal.pdf", "bg", { background: true });
    const elsewhere = await file(db, other, "RFP v1.pdf", "x");

    expect(replacesRefusal(db, { rfp_id: id, package_item_id: a.package_item_id, replaces: a.package_item_id })).toMatch(/cannot replace itself/);
    expect(replacesRefusal(db, { rfp_id: id, package_item_id: a.package_item_id, replaces: elsewhere.package_item_id })).toMatch(/not in this RFP/);
    db.update(package_items).set({ version_status: "reference" }).where(eq(package_items.package_item_id, bg.package_item_id)).run();
    expect(replacesRefusal(db, { rfp_id: id, package_item_id: bg.package_item_id, replaces: a.package_item_id })).toMatch(/background file cannot replace a file of the RFP/);

    expect(setReplaces(db, { rfp_id: id, package_item_id: b.package_item_id, replaces: a.package_item_id, by }).ok).toBe(true);
    expect(setReplaces(db, { rfp_id: id, package_item_id: c.package_item_id, replaces: b.package_item_id, by }).ok).toBe(true);
    // c replaces b replaces a: a cannot replace c (a cycle through b), and nothing else can replace b.
    expect(replacesRefusal(db, { rfp_id: id, package_item_id: a.package_item_id, replaces: c.package_item_id })).toMatch(/already replaces/);
    expect(replacesRefusal(db, { rfp_id: id, package_item_id: a.package_item_id, replaces: b.package_item_id })).toMatch(/already replaced by/);

    // A refusal changes nothing.
    const before = db.select().from(package_items).where(eq(package_items.rfp_id, id)).all();
    expect(setReplaces(db, { rfp_id: id, package_item_id: a.package_item_id, replaces: c.package_item_id, by }).ok).toBe(false);
    expect(db.select().from(package_items).where(eq(package_items.rfp_id, id)).all()).toEqual(before);
  });

  it("a file of the RFP replaces an earlier copy a person already set to background (New Jersey, 16 Nov)", async () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    const v1 = await file(db, id, "Request for Proposal (RFP) for NJR AR Collection Solution.pdf", "v1", { background: true });
    const v2 = await file(db, id, "Request for Proposal (RFP) for NJR AR Collection Solution v2.pdf", "v2");
    db.update(package_items).set({ version_status: "reference", document_type: "background" }).where(eq(package_items.package_item_id, v1.package_item_id)).run();
    db.update(package_items).set({ version_status: "current", document_type: "solicitation" }).where(eq(package_items.package_item_id, v2.package_item_id)).run();

    expect(replacesRefusal(db, { rfp_id: id, package_item_id: v2.package_item_id, replaces: v1.package_item_id })).toBeNull();
    expect(setReplaces(db, { rfp_id: id, package_item_id: v2.package_item_id, replaces: v1.package_item_id, by }).ok).toBe(true);
    const rows = db.select().from(package_items).where(eq(package_items.rfp_id, id)).all();
    expect(isReplaced(row(db, v1.package_item_id), replacedIds(rows))).toBe(true);
    expect(requirementFilesOf(rows).chosen).toEqual([v2.package_item_id]);
  });

  it("a changed choice drops the earlier link in the same act, and none clears it", async () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    const old1 = await file(db, id, "Appendix 1 v1.xlsx", "1");
    const old2 = await file(db, id, "Appendix 1 v2.xlsx", "2");
    const v3 = await file(db, id, "Appendix 1 v3.xlsx", "3");
    setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: old1.package_item_id, by });
    setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: old2.package_item_id, by });
    let rows = db.select().from(package_items).where(eq(package_items.rfp_id, id)).all();
    expect(replacedIds(rows).has(old1.package_item_id)).toBe(false);
    expect(replacedIds(rows).has(old2.package_item_id)).toBe(true);
    const e = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(asc(workflow_events.sequence)).all().at(-1)!;
    expect(e.metadata).toMatchObject({ before: old1.package_item_id, supersedes_package_item_id: old2.package_item_id });

    expect(setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: null, by }).ok).toBe(true);
    rows = db.select().from(package_items).where(eq(package_items.rfp_id, id)).all();
    expect(replacedIds(rows).size).toBe(0);
    expect(setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: null, by }).ok).toBe(false);
  });

  it("Undo puts the earlier link back, and refuses once the file changed since", async () => {
    const db = openDb(":memory:");
    const id = rfp(db);
    const v2 = await file(db, id, "Appendix v2.xlsx", "2");
    const v3 = await file(db, id, "Appendix v3.xlsx", "3");
    setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: v2.package_item_id, by });
    const e = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(asc(workflow_events.sequence)).all().at(-1)!;
    const reverse = PACKAGE_REVERSERS["package_item.superseded"];
    expect(reverse.takes?.(e)).toBe(true);
    const principal = { actor_id: "nikki.parker", correlation_id: "undo-1", via: "ask" } as never;
    expect(reverse(db, e, { principal, undoes_turn: "turn-1" }).ok).toBe(true);
    expect(row(db, v3.package_item_id).supersedes_package_item_id).toBeNull();

    // A name match is part of adding the file, not a person's act Undo takes back.
    const a = await file(db, id, "Same.pdf", "1");
    await file(db, id, "Same.pdf", "2");
    const auto = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(asc(workflow_events.sequence)).all().at(-1)!;
    expect(auto.metadata).toMatchObject({ supersedes_package_item_id: a.package_item_id, by_person: false });
    expect(reverse.takes?.(auto)).toBe(false);

    // Changed since: the file now replaces something else, so the change stays.
    setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: v2.package_item_id, by });
    const again = db.select().from(workflow_events).where(and(eq(workflow_events.rfp_id, id), eq(workflow_events.event_type, "package_item.superseded"))).orderBy(asc(workflow_events.sequence)).all().at(-1)!;
    setReplaces(db, { rfp_id: id, package_item_id: v3.package_item_id, replaces: null, by });
    expect(reverse(db, again, { principal, undoes_turn: "turn-2" }).ok).toBe(false);
  });
});

describe("Add files with Replaces (D-524)", () => {
  it("links the new file to the earlier one a person chose, and refuses before storing anything when it can't", async () => {
    const { addFilesToRfp, AddFilesError } = await import("./add-files");
    const db = openDb(":memory:");
    const id = rfp(db);
    const v2 = await file(db, id, "Appendix 1 v2.xlsx", "2");
    const added = await addFilesToRfp(db, id, { files: [{ original_filename: "Appendix 1 v3.xlsx", buffer: Buffer.from("3"), replaces: v2.package_item_id }], added_by: "nikki.parker" });
    expect(added.added[0].supersedes?.package_item_id).toBe(v2.package_item_id);
    expect(row(db, added.added[0].package_item_id).supersedes_package_item_id).toBe(v2.package_item_id);

    const count = () => db.select().from(package_items).where(eq(package_items.rfp_id, id)).all().length;
    const n = count();
    await expect(addFilesToRfp(db, id, { files: [{ original_filename: "Appendix 1 v4.xlsx", buffer: Buffer.from("4"), replaces: v2.package_item_id }], added_by: "nikki.parker" })).rejects.toThrow(AddFilesError);
    await expect(addFilesToRfp(db, id, { files: [{ original_filename: "Appendix 1 v4.xlsx", buffer: Buffer.from("4"), replaces: "nope" }], added_by: "nikki.parker" })).rejects.toThrow(/not in this RFP/);
    expect(count()).toBe(n);
  });

  it("a new file of the RFP replaces an earlier background file; a new background file never replaces a file of the RFP (Code, 16 Nov)", async () => {
    const { addFilesToRfp } = await import("./add-files");
    const db = openDb(":memory:");
    const id = rfp(db);
    const v1 = await file(db, id, "RFP for AR Collection.pdf", "1", { background: true });
    db.update(package_items).set({ version_status: "reference", document_type: "background" }).where(eq(package_items.package_item_id, v1.package_item_id)).run();
    const added = await addFilesToRfp(db, id, { files: [{ original_filename: "RFP for AR Collection v2.pdf", buffer: Buffer.from("2"), replaces: v1.package_item_id }], added_by: "nikki.parker" });
    expect(row(db, added.added[0].package_item_id).supersedes_package_item_id).toBe(v1.package_item_id);

    const wb = await file(db, id, "Appendix 1 v2.xlsx", "wb2");
    await expect(addFilesToRfp(db, id, { files: [{ original_filename: "Appendix 1 v3.xlsx", buffer: Buffer.from("wb3"), replaces: wb.package_item_id, background: { kind: "background" } }], added_by: "nikki.parker" })).rejects.toThrow(/background file cannot replace a file of the RFP/);
  });
});

describe("guessReplaces (D-524)", () => {
  const f = (id: string, name: string, extra: Partial<{ version_status: "current" | "reference"; supersedes_package_item_id: string | null }> = {}) => ({ package_item_id: id, original_filename: name, normalized_display_name: name, version_status: "current" as "current" | "reference", supersedes_package_item_id: null as string | null, ...extra });
  it("finds New Jersey's earlier files by their names without version words", async () => {
    const { guessReplaces, versionlessName } = await import("./replaces");
    const files = [f("wb2", "Appendix 1 NJR RFP for AR Collection Solution v2.xlsx"), f("pdf1", "Request for Proposal (RFP) for NJR AR Collection Solution.pdf"), f("exd", "Exhibit D Implementation Plan.docx")];
    expect(guessReplaces("Appendix 1 NJR RFP for AR Collection Solution v3.xlsx", files)).toBe("wb2");
    expect(guessReplaces("Request for Proposal (RFP) for NJR AR Collection Solution v2.pdf", files)).toBe("pdf1");
    expect(guessReplaces("Pricing Form_revised 11-13-2026.xlsx", [f("p", "Pricing Form.xlsx")])).toBe("p");
    expect(versionlessName("Addendum 1.pdf")).toBe("addendum 1.pdf");
  });
  it("guesses nothing for a new name, another extension, two matches, a replaced file, or the same name", async () => {
    const { guessReplaces } = await import("./replaces");
    expect(guessReplaces("Addendum 2.pdf", [f("a1", "Addendum 1.pdf")])).toBeNull();
    expect(guessReplaces("Appendix v3.pdf", [f("x", "Appendix v2.xlsx")])).toBeNull();
    expect(guessReplaces("Appendix v3.xlsx", [f("x", "Appendix v1.xlsx"), f("y", "Appendix v2.xlsx")])).toBeNull();
    expect(guessReplaces("Appendix v3.xlsx", [f("x", "Appendix v1.xlsx"), f("y", "Appendix v2.xlsx", { supersedes_package_item_id: "x" })])).toBe("y");
    expect(guessReplaces("Appendix v2.xlsx", [f("y", "Appendix v2.xlsx")])).toBeNull();
    // A background file never replaces a file of the RFP; a file of the RFP may replace an earlier background copy.
    expect(guessReplaces("Appendix v3.xlsx", [f("rfp", "Appendix v2.xlsx")], { background: true })).toBeNull();
    expect(guessReplaces("Appendix v3.xlsx", [f("bg", "Appendix v2.xlsx", { version_status: "reference" })])).toBe("bg");
  });
});
