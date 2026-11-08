import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, required_artifacts, rfp_opportunities } from "@/lib/domain/schema";
import { DOC_TYPE_LABELS, classifyDocument, versionDate, type DocType, type Entity } from "@/lib/retrieve/import/document-classify";
import { DOCUMENT_ORIGIN } from "@/lib/retrieve/import/documents";
import { isRetired } from "@/lib/domain/trust-sets";
import { EXPIRING_DAYS } from "./facets";
import { isListedForm, type RequiredFormTiming } from "@/lib/extract/listed-forms";
import { tsiDay } from "@/lib/time/days";

/**
 * D-021. Matches an RFP's required artifacts ("Certificate of Insurance", "W-9") to the
 * current file on the library's document shelves, so attaching one is a click and an
 * expired or replaced file can't go out unnoticed. What an artifact asks for is read with
 * the same filename rules the document import uses, so a match needs no model.
 */

/** Doc types a single current file can satisfy. Resumes and bios are per person, so they stay manual. */
const MATCHABLE = new Set<DocType>([
  "w9", "insurance_certificate", "soc_report", "pci_aoc", "hitrust", "iso_certificate", "license", "org_chart", "policy", "certificate",
]);

/** Trust states a file can't be attached from: retired, replaced or refused. */

/** How far ahead a valid-through date reads as "expiring". Matches the library's Expiring queue. */
export { EXPIRING_DAYS };

export type DocState = "current" | "expiring" | "expired" | "replaced";

export interface LibraryDoc {
  content_item_id: string;
  title: string;
  doc_type: DocType;
  doc_type_label: string;
  entity: Entity;
  valid_through: string | null;
  trust_status: string;
  owner_id: string | null;
  /** Resumes and bios: the person the file is about, read from its name. */
  person: string | null;
  /** valid-through, else the date, else the year: how versions are ordered. */
  version: string;
}

export interface AttachedDoc extends LibraryDoc {
  state: DocState;
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Where a file stands today. `replaced` wins: a newer version is what should go out. */
export function docState(doc: Pick<LibraryDoc, "valid_through" | "trust_status">, today: string): DocState {
  if (isRetired(doc.trust_status)) return "replaced";
  if (doc.valid_through && doc.valid_through < today) return "expired";
  if (doc.valid_through && doc.valid_through <= addDays(today, EXPIRING_DAYS)) return "expiring";
  return "current";
}

/** The entity an RFP's files must name: TSI Canada work needs TSI Canada documents. */
const entityForLob = (lob: string | null | undefined): Entity => (lob === "TSI_CANADA" ? "TSI Canada" : "TSI");

/**
 * The newest usable file of the kind the artifact names, for the RFP's entity. Null when
 * the name isn't a kind of file the shelves hold, or the shelves have none for the entity.
 * An expired file is still returned (so the page can say it's expired); a replaced one never is.
 */
export function matchArtifact(name: string, entity: Entity, docs: LibraryDoc[]): LibraryDoc | null {
  const { doc_type } = classifyDocument(name);
  if (!MATCHABLE.has(doc_type)) return null;
  const pool = docs.filter((d) => d.doc_type === doc_type && d.entity === entity && !isRetired(d.trust_status));
  if (!pool.length) return null;
  return [...pool].sort((a, b) => b.version.localeCompare(a.version) || a.title.localeCompare(b.title))[0];
}

/** "TSI Canada insurance certificate": the kind of file an artifact asks for, when the shelves hold that kind. */
function wantedFile(name: string, entity: Entity): string | null {
  const { doc_type } = classifyDocument(name);
  if (!MATCHABLE.has(doc_type)) return null;
  return `${entity} ${DOC_TYPE_LABELS[doc_type].replace(/^[A-Z](?![A-Z-])/, (c) => c.toLowerCase())}`;
}

/** Every file from the document import, read into the shape matching needs. */
export function libraryDocuments(db: Db): LibraryDoc[] {
  const rows = db
    .select({
      content_item_id: content_items.content_item_id,
      title: content_items.title,
      trust_status: content_items.trust_status,
      owner_id: content_items.owner_id,
      metadata: content_items.metadata,
    })
    .from(content_items)
    .where(and(eq(content_items.origin, DOCUMENT_ORIGIN), eq(content_items.content_type, "attachment")))
    .all();
  return rows.map((r) => toDoc(r));
}

function toDoc(r: { content_item_id: string; title: string; trust_status: string; owner_id: string | null; metadata: Record<string, unknown> }): LibraryDoc {
  const m = r.metadata ?? {};
  const valid_through = (m.valid_through as string | null) ?? null;
  return {
    content_item_id: r.content_item_id,
    title: r.title,
    doc_type: ((m.doc_type as DocType) ?? "document"),
    doc_type_label: (m.doc_type_label as string) ?? "Document",
    entity: m.entity === "TSI Canada" ? "TSI Canada" : "TSI",
    valid_through,
    trust_status: r.trust_status,
    owner_id: r.owner_id,
    person: (m.person as string | null) ?? null,
    version: versionDate({ valid_through, dated: (m.dated as string | null) ?? null, year: (m.year as number | null) ?? null }),
  };
}

export interface ArtifactLibraryState {
  required_artifact_id: string;
  name: string;
  provided: boolean;
  provided_by: string | null;
  provided_at: string | null;
  /** The file attached from the library, with where it stands today. */
  attached: AttachedDoc | null;
  /** The file the shelves would supply now, when nothing current is attached. */
  suggestion: AttachedDoc | null;
  /** What kind of file would satisfy it ("TSI Canada W-9"), or null when it isn't a library kind. */
  wanted: string | null;
  /** D-150: when it is due, and the case for only_if. Null timing: not sorted yet. */
  timing: RequiredFormTiming | null;
  condition: string | null;
}

/**
 * Each required artifact with its attached file and, when useful, the file to attach.
 * D-150: a row merged into another, or read as a requirement rather than a file, isn't one.
 */
export function artifactLibraryStates(db: Db, rfp_id: string, now: Date = new Date()): ArtifactLibraryState[] {
  const today = tsiDay(now);
  const lob = db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.lob;
  const entity = entityForLob(lob);
  const docs = libraryDocuments(db);
  const byId = new Map(docs.map((d) => [d.content_item_id, d]));
  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).all().filter(isListedForm);
  return artifacts.map((a) => {
    const linked = a.content_item_id ? byId.get(a.content_item_id) : undefined;
    const attached = linked ? { ...linked, state: docState(linked, today) } : null;
    const needsFile = !a.provided || (attached !== null && (attached.state === "expired" || attached.state === "replaced"));
    const best = needsFile ? matchArtifact(a.name, entity, docs) : null;
    const suggestion = best && best.content_item_id !== a.content_item_id ? { ...best, state: docState(best, today) } : null;
    return {
      required_artifact_id: a.required_artifact_id,
      name: a.name,
      provided: a.provided,
      provided_by: a.provided_by,
      provided_at: a.provided_at,
      attached,
      suggestion,
      wanted: wantedFile(a.name, entity),
      timing: a.timing,
      condition: a.condition,
    };
  });
}

/**
 * Current files whose valid-through date is within the Expiring window or already past:
 * what needs a renewal. Replaced and archived files are left out, since a newer one exists.
 */
export function documentsToRenew(db: Db, now: Date = new Date()): AttachedDoc[] {
  const today = tsiDay(now);
  return libraryDocuments(db)
    .map((d) => ({ ...d, state: docState(d, today) }))
    .filter((d) => d.state === "expired" || d.state === "expiring")
    .sort((a, b) => (a.valid_through ?? "").localeCompare(b.valid_through ?? "") || a.title.localeCompare(b.title));
}
