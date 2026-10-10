import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { submissionChecklist } from "@/lib/export/submission";
import { requirementsView } from "@/lib/extract/requirements-view";
import { clearArtifact } from "./artifacts";
import { attachKeyPersonnel, personnelKind, personnelStates, sameName } from "./key-personnel";

const NOW = new Date("2026-09-23T15:00:00Z");
const NIKKI = "nikki.parker";

function resume(db: Db, person: string, year: number, kind: "resume" | "bio" = "resume", trust_status = "imported_unreviewed") {
  const title = `${person} - ${kind === "resume" ? "Resume" : "Bio"} - TSI - ${year}`;
  return db
    .insert(S.content_items)
    .values({
      title,
      content_type: "attachment",
      content_text_or_reference: title,
      content_hash: title,
      trust_status: trust_status as never,
      origin: "document_library",
      metadata: { entity: "TSI", superseded_by: null, doc_type: kind, doc_type_label: kind === "resume" ? "Resume" : "Bio", person, year },
    })
    .returning()
    .get();
}

function seed() {
  const db = openDb(":memory:");
  const person = (name: string) => db.insert(S.people).values({ name }).returning().get();
  const shivam = person("Shivam Raykhere");
  const jo = person("Jo Backup");
  const lee = person("Lee Left");
  db.insert(S.domain_owners).values({ person_id: shivam.person_id, domain: "pricing", subdomain: "Pricing: rate cards", role_type: "primary" }).run();
  db.insert(S.domain_owners).values({ person_id: jo.person_id, domain: "pricing", subdomain: "Pricing: rate cards", role_type: "backup" }).run();
  db.insert(S.domain_owners).values({ person_id: lee.person_id, domain: "legal", role_type: "primary", effective_to: "2026-09-01T00:00:00Z" }).run();

  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Team RFP", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "Provide your rates.", normalized_requirement: "rates", category: "pricing", kind: "question", ordinal: 0 }).run();
  const resumes = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Resumes of key personnel" }).returning().get();
  const coi = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of Insurance" }).returning().get();

  const files = {
    shivamOld: resume(db, "Shivam Raykhere", 2023, "resume", "superseded"),
    shivam: resume(db, "Shivam Raykhere", 2026),
    jo: resume(db, "Jo Backup", 2025),
    ana: resume(db, "Ana Elsewhere", 2025),
    lee: resume(db, "Lee Left", 2025),
    joBio: resume(db, "Jo Backup", 2025, "bio"),
  };
  return { db, rfp, resumes, coi, files, shivam, jo };
}

describe("reading the ask", () => {
  it("knows which artifacts want resumes or bios", () => {
    expect(personnelKind("Resumes of key personnel")).toBe("resume");
    expect(personnelKind("Key Personnel")).toBe("resume");
    expect(personnelKind("Staff bios")).toBe("bio");
    expect(personnelKind("Certificate of Insurance")).toBeNull();
  });

  it("matches a file's name to the roster by last name and a shared or shortened first name", () => {
    expect(sameName("Dani Smathers", "Danielle (Dani) Smathers")).toBe(true);
    expect(sameName("Danielle Smathers", "Dani Smathers")).toBe(true);
    expect(sameName("Jo Smathers", "Dani Smathers")).toBe(false);
    expect(sameName("Dani Smith", "Dani Smathers")).toBe(false);
  });
});

describe("key personnel packs", () => {
  it("proposes people who cover the RFP first, one newest file each, and never someone who left", () => {
    const { db, rfp, resumes, coi, files } = seed();
    const states = personnelStates(db, rfp.rfp_id);
    expect(states.has(coi.required_artifact_id)).toBe(false);
    const s = states.get(resumes.required_artifact_id)!;
    expect(s.kind).toBe("resume");
    expect(s.proposals.map((p) => [p.person, p.covers, p.content_item_id])).toEqual([
      ["Jo Backup", "Pricing: rate cards", files.jo.content_item_id],
      ["Shivam Raykhere", "Pricing: rate cards", files.shivam.content_item_id],
      ["Ana Elsewhere", null, files.ana.content_item_id],
    ]);
    expect(s.attached).toEqual([]);
  });

  it("attaches the chosen people as one event, and shows them on the artifact", () => {
    const { db, rfp, resumes, files } = seed();
    const r = attachKeyPersonnel(db, { rfp_id: rfp.rfp_id, required_artifact_id: resumes.required_artifact_id, content_item_ids: [files.shivam.content_item_id, files.jo.content_item_id], actor_id: NIKKI }, NOW);
    expect(r).toEqual({ ok: true, message: "2 resumes attached: Shivam Raykhere, Jo Backup." });

    const row = db.select().from(S.required_artifacts).where(eq(S.required_artifacts.required_artifact_id, resumes.required_artifact_id)).get()!;
    expect(row).toMatchObject({ provided: true, content_item_id: null, provided_by: NIKKI });
    const [ev] = db.select().from(S.workflow_events).all();
    expect(ev).toMatchObject({ event_type: "required_artifact.provided", related_object_id: resumes.required_artifact_id });
    expect(ev.metadata).toMatchObject({ source: "key_personnel", people: ["Shivam Raykhere", "Jo Backup"] });

    const view = requirementsView(db, rfp.rfp_id).artifacts.find((a) => a.id === resumes.required_artifact_id)!;
    expect(view.personnel?.attached.map((f) => [f.person, f.state])).toEqual([
      ["Shivam Raykhere", "current"],
      ["Jo Backup", "current"],
    ]);

    // Removing it clears the pack too.
    clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: resumes.required_artifact_id, actor_id: NIKKI });
    expect(personnelStates(db, rfp.rfp_id).get(resumes.required_artifact_id)!.attached).toEqual([]);
  });

  it("refuses a leaver's file, a bio for a resume ask, and an artifact that isn't about people", () => {
    const { db, rfp, resumes, coi, files } = seed();
    const attach = (required_artifact_id: string, ids: string[]) => attachKeyPersonnel(db, { rfp_id: rfp.rfp_id, required_artifact_id, content_item_ids: ids, actor_id: NIKKI }, NOW);
    expect(attach(resumes.required_artifact_id, [files.lee.content_item_id]).ok).toBe(false);
    expect(attach(resumes.required_artifact_id, [files.joBio.content_item_id]).ok).toBe(false);
    expect(attach(resumes.required_artifact_id, [files.shivamOld.content_item_id]).ok).toBe(false);
    expect(attach(resumes.required_artifact_id, []).ok).toBe(false);
    expect(attach(coi.required_artifact_id, [files.jo.content_item_id]).ok).toBe(false);
    expect(db.select().from(S.workflow_events).all()).toEqual([]);
  });

  it("blocks submission once a chosen resume is replaced or its person leaves", () => {
    const { db, rfp, resumes, coi, files, jo } = seed();
    db.update(S.required_artifacts).set({ provided: true }).where(eq(S.required_artifacts.required_artifact_id, coi.required_artifact_id)).run();
    attachKeyPersonnel(db, { rfp_id: rfp.rfp_id, required_artifact_id: resumes.required_artifact_id, content_item_ids: [files.shivam.content_item_id, files.jo.content_item_id], actor_id: NIKKI }, NOW);
    const check = () => submissionChecklist(db, rfp.rfp_id, NOW).find((i) => i.key === "required_artifacts")!;
    expect(check().ok).toBe(true);

    db.update(S.content_items).set({ trust_status: "superseded" }).where(eq(S.content_items.content_item_id, files.shivam.content_item_id)).run();
    resume(db, "Shivam Raykhere", 2027);
    db.update(S.domain_owners).set({ effective_to: "2026-09-22T00:00:00Z" }).where(eq(S.domain_owners.person_id, jo.person_id)).run();

    const attached = personnelStates(db, rfp.rfp_id).get(resumes.required_artifact_id)!.attached;
    expect(attached.map((f) => [f.person, f.state])).toEqual([
      ["Shivam Raykhere", "replaced"],
      ["Jo Backup", "left"],
    ]);
    expect(check()).toMatchObject({ ok: false, detail: "Choose the team again: Shivam Raykhere's resume was replaced, Jo Backup has left." });
  });
});
