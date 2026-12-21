import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import { expert_file_reads, people, required_artifacts, requirement_gates, requirements, rfp_exhibits, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { markArtifactProvided, clearArtifact } from "@/lib/library/artifacts";
import { takeOffExhibit } from "@/lib/exhibits/work";
import { sendDocument } from "./expert-document";
import { addDocumentFile, removeDocumentFile } from "./expert-document-files";
import { copiesInBid, copyChoices, copyInBid, formCopies, undoExpertCopy, putExpertCopy } from "./expert-copy";

// D-401: "Use this copy" puts the expert's file in the bid for the form a person chose: exhibit, the form's link to it, and provided.

const NOW = new Date("2026-11-06T01:00:00.000Z");
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
const nikki: Principal = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer", via: "button", correlation_id: "c-page" };

let roots: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
  roots = [];
});

function seed() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "expert-copy-"));
  roots.push(r);
  const db: Db = openDb(":memory:");
  process.chdir(r);
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Minnesota DCT", issuer_name: "State of Minnesota", lifecycle_state: "drafting", opportunity_owner_id: "nikki.parker", submission_deadline: "2026-11-20T22:00:00.000Z" }).returning().get();
  const kelsey = db.insert(people).values({ name: "Kelsey Hart", department: "HR" }).returning().get();
  const head = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: "ATTACHMENT D: Workforce and Equal Pay Declaration", normalized_requirement: "x", category: "certification", source_label: null, kind: "heading", mandatory_level: "informational", heading_level: 1 })
    .returning()
    .get();
  const cert = db
    .insert(requirements)
    .values({ rfp_id: rfp.rfp_id, ordinal: 1, requirement_text: "Businesses must hold a Workforce Certificate.", normalized_requirement: "x", category: "certification", source_label: "#259", kind: "instruction", mandatory_level: "mandatory" })
    .returning()
    .get();
  db.insert(requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: cert.requirement_id, gate_category: "certification", system_classification: "unresolved", system_rationale: "x", confidence: 0.5 }).run();
  const form = (name: string) => db.insert(required_artifacts).values({ rfp_id: rfp.rfp_id, name, kind: "form" }).returning().get();
  const e = form("Attachment E: Affidavit of Non-Collusion");
  const d = form("Attachment D: Workforce and Equal Pay Declaration");
  const sent = sendDocument(db, { rfp_id: rfp.rfp_id, target: { heading_requirement_id: head.requirement_id }, person_id: kelsey.person_id, actor_id: "nikki.parker", now: NOW, ask_kind: "confirm_only" });
  if (!sent.ok) throw new Error(sent.message);
  const token = sent.result.path!.replace(/^\/r\//, "");
  const doc = sent.result.document;
  const added = addDocumentFile(db, { token, expert_document_id: doc.expert_document_id, file_name: "signed form.pdf", buffer: PDF, now: NOW });
  if (!added.ok) throw new Error(added.message);
  const file = added.row;
  const use = (required_artifact_id = d.required_artifact_id) => putExpertCopy(db, { rfp_id: rfp.rfp_id, expert_file_read_id: file.expert_file_read_id, required_artifact_id, actor_id: "nikki.parker" }, { now: NOW });
  const formRow = (id: string) => db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, id)).get()!;
  return { db, rfp, kelsey, d, e, file, token, doc, use, formRow };
}

describe("choosing the form (D-401)", () => {
  it("puts the form whose name shares the most words with the section first, and marks it best", () => {
    const { db, rfp, d, e, file } = seed();
    const choices = copyChoices(db, rfp.rfp_id, file.expert_file_read_id);
    expect(choices.map((c) => [c.required_artifact_id, c.best])).toEqual([
      [d.required_artifact_id, true],
      [e.required_artifact_id, false],
    ]);
  });

  it("offers nothing for a file the expert took out", () => {
    const { db, rfp, file, token, doc } = seed();
    expect(removeDocumentFile(db, { token, expert_document_id: doc.expert_document_id, expert_file_read_id: file.expert_file_read_id, now: NOW })).toMatchObject({ ok: true });
    expect(copyChoices(db, rfp.rfp_id, file.expert_file_read_id)).toEqual([]);
  });
});

describe("Use this copy (D-401)", () => {
  it("adds a copy to Exhibits, points the form at it, and marks the form provided, as one act under the writer's name", () => {
    const { db, rfp, d, file, use, formRow, kelsey } = seed();
    const r = use();
    expect(r).toMatchObject({ ok: true, message: "“signed form.pdf” is in the bid as “Attachment D: Workforce and Equal Pay Declaration”." });
    if (!r.ok) return;
    expect(formRow(d.required_artifact_id)).toMatchObject({ provided: true, provided_by: "nikki.parker", exhibit_id: r.exhibit_id, content_item_id: null });
    const exhibit = db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, r.exhibit_id)).get()!;
    expect(exhibit).toMatchObject({ rfp_id: rfp.rfp_id, added_by: "nikki.parker", taken_off_at: null });
    const events = db.select().from(workflow_events).where(eq(workflow_events.correlation_id, r.batch)).all();
    expect(events.map((x) => x.event_type).sort()).toEqual(["exhibit.added", "required_artifact.provided"]);
    expect(events.find((x) => x.event_type === "required_artifact.provided")?.metadata).toMatchObject({ source: "expert_file", expert_file_read_id: file.expert_file_read_id, exhibit_id: r.exhibit_id, expert: kelsey.person_id });
    expect(copyInBid(db, rfp.rfp_id, file.expert_file_read_id)).toMatchObject({ required_artifact_id: d.required_artifact_id, exhibit_id: r.exhibit_id, batch: r.batch });
    expect(copiesInBid(db, rfp.rfp_id).has(file.expert_file_read_id)).toBe(true);
    expect(formCopies(db, rfp.rfp_id).get(d.required_artifact_id)).toEqual({ expert: "Kelsey Hart", file_name: "signed form.pdf", exhibit_id: r.exhibit_id, on_link: true });
  });

  it("keeps the expert's own file as sent: the exhibit is a copy", () => {
    const { db, file, use } = seed();
    expect(use().ok).toBe(true);
    expect(db.select().from(expert_file_reads).where(eq(expert_file_reads.expert_file_read_id, file.expert_file_read_id)).get()).toMatchObject({ status: "kept", file_path: file.file_path });
    expect(fs.existsSync(file.file_path)).toBe(true);
  });

  it("refuses a form already marked provided, and a file already in the bid", () => {
    const { d, e, use, db, rfp } = seed();
    markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: e.required_artifact_id, actor_id: "nikki.parker" });
    expect(use(e.required_artifact_id)).toEqual({ ok: false, message: "“Attachment E: Affidavit of Non-Collusion” is already marked provided. Remove that on Requirements first if this copy takes its place." });
    expect(use(d.required_artifact_id).ok).toBe(true);
    clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: e.required_artifact_id, actor_id: "nikki.parker" });
    expect(use(e.required_artifact_id)).toEqual({ ok: false, message: "Nothing changed: “signed form.pdf” is already in the bid as “Attachment D: Workforce and Equal Pay Declaration”." });
  });

  it("refuses a file missing from the store, and adds nothing", () => {
    const { db, file, use } = seed();
    fs.rmSync(file.file_path);
    expect(use()).toEqual({ ok: false, message: "“signed form.pdf” is missing from Signet's store. Ask the expert to send it again." });
    expect(db.select().from(rfp_exhibits).all()).toEqual([]);
  });
});

describe("taking it back (D-401)", () => {
  it("Undo takes the mark and the exhibit back together, once", () => {
    const { db, rfp, d, use, formRow } = seed();
    const r = use();
    if (!r.ok) throw new Error(r.message);
    expect(undoExpertCopy(db, nikki, { rfp_id: rfp.rfp_id, batch: r.batch })).toEqual({ ok: true, message: "“signed form.pdf” is out of the bid, and “Attachment D: Workforce and Equal Pay Declaration” is not marked provided." });
    expect(formRow(d.required_artifact_id)).toMatchObject({ provided: false, exhibit_id: null, provided_by: null });
    expect(db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, r.exhibit_id)).get()?.taken_off_by).toBe("nikki.parker");
    expect(undoExpertCopy(db, nikki, { rfp_id: rfp.rfp_id, batch: r.batch }).message).toBe("That copy is already out of the bid.");
    expect(use().ok).toBe(true);
  });

  it("Undo refuses, and changes nothing, once someone changed the form since", () => {
    const { db, rfp, d, use, formRow } = seed();
    const r = use();
    if (!r.ok) throw new Error(r.message);
    clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "joana.neal" });
    markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "joana.neal" });
    expect(undoExpertCopy(db, nikki, { rfp_id: rfp.rfp_id, batch: r.batch }).ok).toBe(false);
    expect(formRow(d.required_artifact_id)).toMatchObject({ provided: true, provided_by: "joana.neal" });
    expect(db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, r.exhibit_id)).get()?.taken_off_at).toBeNull();
  });

  it("keeps the copy on Exhibits, and the form's other acts refuse, while the form is provided by it", () => {
    const { db, rfp, d, use, formRow } = seed();
    const r = use();
    if (!r.ok) throw new Error(r.message);
    expect(takeOffExhibit(db, { rfp_id: rfp.rfp_id, exhibit_id: r.exhibit_id, actor_id: "joana.neal" })).toEqual({
      ok: false,
      message: "signed form.pdf is in the bid as “Attachment D: Workforce and Equal Pay Declaration”. Press Remove copy on that form in Requirements first.",
    });
    expect(markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "joana.neal" })).toEqual({
      ok: false,
      message: "Attachment D: Workforce and Equal Pay Declaration is provided by an expert's copy. Press Remove copy on it first.",
    });
    expect(formRow(d.required_artifact_id)).toMatchObject({ provided: true, exhibit_id: r.exhibit_id });
  });

  it("holds only a form an expert's copy provided, not any form that points at an exhibit", () => {
    const { db, rfp, d, use } = seed();
    const r = use();
    if (!r.ok) throw new Error(r.message);
    expect(clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "nikki.parker" }).ok).toBe(true);
    // A form marked provided another way that still names the exhibit is not the copy's: its acts and Exhibits go on.
    db.update(required_artifacts).set({ exhibit_id: r.exhibit_id }).where(eq(required_artifacts.required_artifact_id, d.required_artifact_id)).run();
    expect(takeOffExhibit(db, { rfp_id: rfp.rfp_id, exhibit_id: r.exhibit_id, actor_id: "joana.neal" }).ok).toBe(true);
    expect(clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "nikki.parker" }).ok).toBe(true);
  });

  it("Remove on the form row clears the mark and its link; the exhibit stays on Exhibits", () => {
    const { db, rfp, d, file, use, formRow } = seed();
    const r = use();
    if (!r.ok) throw new Error(r.message);
    expect(clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: d.required_artifact_id, actor_id: "nikki.parker" }).ok).toBe(true);
    expect(formRow(d.required_artifact_id)).toMatchObject({ provided: false, exhibit_id: null });
    expect(db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, r.exhibit_id)).get()?.taken_off_at).toBeNull();
    expect(copyInBid(db, rfp.rfp_id, file.expert_file_read_id)).toBeNull();
    expect(copiesInBid(db, rfp.rfp_id).has(file.expert_file_read_id)).toBe(false);
    expect(formCopies(db, rfp.rfp_id).size).toBe(0);
  });
});
