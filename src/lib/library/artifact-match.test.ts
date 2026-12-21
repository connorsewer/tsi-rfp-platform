import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { submissionChecklist } from "@/lib/export/submission";
import { openActs } from "@/lib/today/acts";
import { artifactLibraryStates, docState, documentsToRenew, matchArtifact, type LibraryDoc } from "./artifact-match";
import { attachLibraryDocument, clearArtifact, markArtifactProvided } from "./artifacts";
import { teamViewer, viewerOf } from "@/lib/today/viewer";

const NOW = new Date("2026-09-23T15:00:00Z");
const TODAY = "2026-09-23";
const NIKKI = "nikki.parker";

function doc(db: Db, title: string, meta: Record<string, unknown>, trust_status = "imported_unreviewed", owner_id: string | null = null) {
  return db
    .insert(S.content_items)
    .values({
      title,
      content_type: "attachment",
      content_text_or_reference: title,
      content_hash: title,
      trust_status: trust_status as never,
      origin: "document_library",
      owner_id,
      metadata: { entity: "TSI", superseded_by: null, ...meta },
    })
    .returning()
    .get();
}

function seed(lob: "OTHER" | "TSI_CANADA" = "OTHER") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Artifacts RFP", issuer_name: "Issuer", lifecycle_state: "drafting", line_of_business: lob }).returning().get();
  const coiReq = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of Insurance" }).returning().get();
  const formReq = db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Signed Vendor Affidavit" }).returning().get();
  return { db, rfp, coiReq, formReq };
}

const base: LibraryDoc = { content_item_id: "x", title: "x", doc_type: "insurance_certificate", doc_type_label: "Insurance certificate", entity: "TSI", valid_through: null, trust_status: "imported_unreviewed", owner_id: null, person: null, version: "" };

describe("docState", () => {
  it("reads expired, expiring within 30 days, current, and replaced", () => {
    expect(docState({ ...base, valid_through: "2026-09-22" }, TODAY)).toBe("expired");
    expect(docState({ ...base, valid_through: "2026-10-23" }, TODAY)).toBe("expiring");
    expect(docState({ ...base, valid_through: "2026-10-24" }, TODAY)).toBe("current");
    expect(docState({ ...base, valid_through: null }, TODAY)).toBe("current");
    expect(docState({ ...base, valid_through: "2027-01-01", trust_status: "superseded" }, TODAY)).toBe("replaced");
  });
});

describe("matchArtifact", () => {
  const docs: LibraryDoc[] = [
    { ...base, content_item_id: "old", title: "COI - TSI - exp 2026-03-31", valid_through: "2026-03-31", version: "2026-03-31", trust_status: "superseded" },
    { ...base, content_item_id: "new", title: "COI - TSI - exp 2027-03-31", valid_through: "2027-03-31", version: "2027-03-31" },
    { ...base, content_item_id: "ca", title: "COI - TSI Canada - exp 2027-01-01", entity: "TSI Canada", valid_through: "2027-01-01", version: "2027-01-01" },
    { ...base, content_item_id: "w9", title: "W-9 - TSI - 2026", doc_type: "w9", version: "2026-01-01" },
  ];

  it("picks the newest usable file of the kind the artifact names, for the RFP's entity", () => {
    expect(matchArtifact("Certificate of Insurance", "TSI", docs)?.content_item_id).toBe("new");
    expect(matchArtifact("Proof of insurance (COI)", "TSI Canada", docs)?.content_item_id).toBe("ca");
    expect(matchArtifact("Completed W-9 form", "TSI", docs)?.content_item_id).toBe("w9");
  });

  it("returns nothing for names that aren't a kind of file the shelves hold", () => {
    expect(matchArtifact("Signed Vendor Affidavit", "TSI", docs)).toBeNull();
    expect(matchArtifact("Resumes of key personnel", "TSI", docs)).toBeNull();
    expect(matchArtifact("W-9", "TSI Canada", docs)).toBeNull();
  });
});

describe("attaching from the library", () => {
  it("attaches the current file, records who did it, and the checklist counts it", () => {
    const { db, rfp, coiReq, formReq } = seed();
    const coi = doc(db, "COI - TSI - exp 2027-03-31", { doc_type: "insurance_certificate", valid_through: "2027-03-31" });
    const [coiState] = artifactLibraryStates(db, rfp.rfp_id, NOW);
    expect(coiState.suggestion).toMatchObject({ content_item_id: coi.content_item_id, state: "current" });

    expect(attachLibraryDocument(db, { rfp_id: rfp.rfp_id, required_artifact_id: coiReq.required_artifact_id, content_item_id: coi.content_item_id, actor_id: NIKKI }, NOW).ok).toBe(true);
    expect(markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: formReq.required_artifact_id, actor_id: NIKKI }, NOW).ok).toBe(true);

    const row = db.select().from(S.required_artifacts).where(eq(S.required_artifacts.required_artifact_id, coiReq.required_artifact_id)).get()!;
    expect(row).toMatchObject({ provided: true, content_item_id: coi.content_item_id, provided_by: NIKKI });
    const events = db.select().from(S.workflow_events).all().filter((e) => e.event_type === "required_artifact.provided");
    expect(events.map((e) => e.metadata.source)).toEqual(["library", "outside_library"]);
    expect(submissionChecklist(db, rfp.rfp_id, NOW).find((i) => i.key === "required_artifacts")!.ok).toBe(true);
  });

  it("attaches an expired or replaced file, saying so and recording it (D-632)", () => {
    const { db, rfp, coiReq } = seed();
    const expired = doc(db, "COI - TSI - exp 2026-09-01", { doc_type: "insurance_certificate", valid_through: "2026-09-01" }, "stale");
    const replaced = doc(db, "COI - TSI - 2025", { doc_type: "insurance_certificate", year: 2025 }, "superseded");
    const r1 = attachLibraryDocument(db, { rfp_id: rfp.rfp_id, required_artifact_id: coiReq.required_artifact_id, content_item_id: expired.content_item_id, actor_id: NIKKI }, NOW);
    const r2 = attachLibraryDocument(db, { rfp_id: rfp.rfp_id, required_artifact_id: coiReq.required_artifact_id, content_item_id: replaced.content_item_id, actor_id: NIKKI }, NOW);
    expect(r1).toEqual({ ok: true, message: "COI - TSI - exp 2026-09-01 attached. It expired on 2026-09-01. Attach the renewed file when you have it." });
    expect(r2).toEqual({ ok: true, message: "COI - TSI - 2025 attached. It has a newer version in the Library." });
    const states = db.select().from(S.workflow_events).all().filter((e) => e.event_type === "required_artifact.provided").map((e) => e.metadata.state);
    expect(states).toEqual(["expired", "replaced"]);
  });

  it("flags a file that expired after it was attached, and suggests the renewal once loaded", () => {
    const { db, rfp, coiReq, formReq } = seed();
    const coi = doc(db, "COI - TSI - exp 2026-10-01", { doc_type: "insurance_certificate", valid_through: "2026-10-01" });
    attachLibraryDocument(db, { rfp_id: rfp.rfp_id, required_artifact_id: coiReq.required_artifact_id, content_item_id: coi.content_item_id, actor_id: NIKKI }, NOW);
    markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: formReq.required_artifact_id, actor_id: NIKKI }, NOW);

    const later = new Date("2026-10-05T15:00:00Z");
    const item = submissionChecklist(db, rfp.rfp_id, later).find((i) => i.key === "required_artifacts")!;
    expect(item.ok).toBe(false);
    expect(item.detail).toBe("Attached file out of date: COI - TSI - exp 2026-10-01 (expired 2026-10-01).");

    const renewed = doc(db, "COI - TSI - exp 2027-10-01", { doc_type: "insurance_certificate", valid_through: "2027-10-01" });
    expect(artifactLibraryStates(db, rfp.rfp_id, later)[0].suggestion?.content_item_id).toBe(renewed.content_item_id);
  });

  it("clears a provided artifact with its own event", () => {
    const { db, rfp, formReq } = seed();
    markArtifactProvided(db, { rfp_id: rfp.rfp_id, required_artifact_id: formReq.required_artifact_id, actor_id: NIKKI }, NOW);
    expect(clearArtifact(db, { rfp_id: rfp.rfp_id, required_artifact_id: formReq.required_artifact_id, actor_id: NIKKI }).ok).toBe(true);
    expect(db.select().from(S.required_artifacts).where(eq(S.required_artifacts.required_artifact_id, formReq.required_artifact_id)).get()).toMatchObject({ provided: false, provided_by: null });
    expect(db.select().from(S.workflow_events).all().map((e) => e.event_type)).toEqual(["required_artifact.provided", "required_artifact.cleared"]);
  });
});

describe("renewals in Today", () => {
  it("puts every expiring or expired current file into one act, and leaves replaced files out", () => {
    const { db } = seed();
    doc(db, "PCI AOC - TSI - exp 2026-10-10", { doc_type: "pci_aoc", valid_through: "2026-10-10" });
    doc(db, "COI - TSI - exp 2026-09-01", { doc_type: "insurance_certificate", valid_through: "2026-09-01" }, "stale");
    doc(db, "COI - TSI - exp 2026-08-01", { doc_type: "insurance_certificate", valid_through: "2026-08-01" }, "superseded");
    doc(db, "SOC 2 - TSI - exp 2027-06-30", { doc_type: "soc_report", valid_through: "2027-06-30" });

    expect(documentsToRenew(db, NOW).map((d) => d.title)).toEqual(["COI - TSI - exp 2026-09-01", "PCI AOC - TSI - exp 2026-10-10"]);
    const acts = openActs(db, teamViewer(), NOW).filter((a) => a.kind === "renew_documents");
    expect(acts).toHaveLength(1);
    expect(acts[0]).toMatchObject({ title: "Renew 2 documents", objectLabel: "Library · 1 expired, 1 expiring", priority: "package_blocker", href: "/content?queue=expiring" });
  });

  it("gives an owner only their files, and nobody an act when nothing is due", () => {
    const { db } = seed();
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "renew_documents")).toBe(false);
    doc(db, "W-9 - TSI - exp 2026-10-01", { doc_type: "w9", valid_through: "2026-10-01" }, "imported_unreviewed", "risk.owner");
    expect(openActs(db, viewerOf({ actor_id: "risk.owner" }), NOW).find((a) => a.kind === "renew_documents")?.title).toBe("Renew 1 document");
    expect(openActs(db, viewerOf({ actor_id: "someone.else" }), NOW).some((a) => a.kind === "renew_documents")).toBe(false);
  });
});
