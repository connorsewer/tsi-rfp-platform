import { and, asc, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, required_artifacts, requirements, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { coverFor, peopleWhoLeft, rfpLob } from "@/lib/people/directory";
import { classifyDocument } from "@/lib/retrieve/import/document-classify";
import { questionDomains } from "@/lib/write/owners";
import { libraryDocuments, type LibraryDoc } from "./artifact-match";
import { holdsCopy, provisionOf, providedState, type ProvidedState } from "./artifacts";
import { isRetired } from "@/lib/domain/trust-sets";
import { isListedForm } from "@/lib/extract/listed-forms";

/**
 * D-024. Key personnel packs. When an RFP asks for resumes or bios, the app proposes the
 * people who cover the RFP's subject areas (D-022) and still work at TSI, each with their
 * newest resume or bio on the People shelf (D-020; an older format is superseded on import).
 * A person picks who goes in; that is one `required_artifact.provided` event naming the files.
 * Nobody who has left can be proposed or attached.
 */

export type PersonnelKind = "resume" | "bio";

/** "Resumes of key personnel" -> resume; "Staff bios" -> bio; anything else -> null. */
export function personnelKind(artifactName: string): PersonnelKind | null {
  const { doc_type } = classifyDocument(artifactName);
  return doc_type === "resume" || doc_type === "bio" ? doc_type : null;
}

const USABLE = (d: LibraryDoc) => !isRetired(d.trust_status);

const tokens = (name: string) => name.toLowerCase().replace(/[^a-z\s-]/g, " ").split(/\s+/).filter(Boolean);

/**
 * Whether a file's person and a roster name are the same person: same last name, and a first
 * name (or nickname in parentheses) in common, where a short form counts ("Dani" in "Danielle").
 * "Dani Smathers" is "Danielle (Dani) Smathers" and "Danielle Smathers".
 */
export function sameName(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length || ta.at(-1) !== tb.at(-1)) return false;
  const firstA = ta.slice(0, -1);
  const firstB = tb.slice(0, -1);
  const alike = (x: string, y: string) => x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)));
  return firstA.length === 0 || firstB.length === 0 || firstA.some((x) => firstB.some((y) => alike(x, y)));
}

export interface PersonnelFile {
  content_item_id: string;
  title: string;
  /** The entry's trust: an unreviewed import's title, and the name read from it, are its file's words. */
  trust_status: string;
  person: string;
  /** Replaced by a newer file, or the person has left since it was attached. */
  state: "current" | "replaced" | "left";
}

export interface PersonnelProposal extends PersonnelFile {
  /** The subject area they cover on this RFP, when they cover one. */
  covers: string | null;
}

export interface PersonnelState {
  kind: PersonnelKind;
  attached: PersonnelFile[];
  /** Everyone with a current file of this kind, people covering this RFP first. */
  proposals: PersonnelProposal[];
}

/** The newest usable file of the kind per person, skipping anyone who has left. */
export function currentFiles(db: Db, kind: PersonnelKind): LibraryDoc[] {
  const left = [...peopleWhoLeft(db).keys()];
  const byPerson = new Map<string, LibraryDoc>();
  for (const d of libraryDocuments(db)) {
    if (d.doc_type !== kind || !d.person || !USABLE(d)) continue;
    if (left.some((n) => sameName(d.person!, n))) continue;
    const key = d.person.toLowerCase();
    const had = byPerson.get(key);
    if (!had || d.version.localeCompare(had.version) > 0) byPerson.set(key, d);
  }
  return [...byPerson.values()];
}

/** The subject areas an RFP's questions touch, with who covers each today. */
function rfpCoverage(db: Db, rfp_id: string, now: Date): Array<{ name: string; area: string }> {
  const lob = rfpLob(db, rfp_id);
  const qs = db.select({ category: requirements.category, requirement_text: requirements.requirement_text }).from(requirements).where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"))).all();
  const domains = [...new Set(qs.flatMap((q) => questionDomains(q)))];
  const out: Array<{ name: string; area: string }> = [];
  for (const domain of domains) {
    const c = coverFor(db, domain, { lob, now });
    for (const p of [c.owner, c.backup]) if (p) out.push({ name: p.name, area: c.subject ?? domain.replace(/_/g, " ") });
  }
  return out;
}

/** What's attached to one artifact: the latest key-personnel event, while it stays provided. */
function attachedFiles(db: Db, a: typeof required_artifacts.$inferSelect): PersonnelFile[] {
  if (!a.provided) return [];
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.related_object_id, a.required_artifact_id), eq(workflow_events.event_type, "required_artifact.provided")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (!ev || provisionOf(ev.metadata) !== "key_personnel") return [];
  const ids = (ev.metadata.content_item_ids as string[] | undefined) ?? [];
  const docs = new Map(libraryDocuments(db).map((d) => [d.content_item_id, d] as const));
  const left = [...peopleWhoLeft(db).keys()];
  return ids
    .map((id) => docs.get(id))
    .filter((d): d is LibraryDoc => !!d)
    .map((d) => ({
      content_item_id: d.content_item_id,
      title: d.title,
      trust_status: d.trust_status,
      person: d.person ?? d.title,
      state: left.some((n) => d.person && sameName(d.person, n)) ? "left" : USABLE(d) ? "current" : "replaced",
    }));
}

/** The key-personnel state of every resume or bio artifact on an RFP, by artifact id. */
export function personnelStates(db: Db, rfp_id: string, now: Date = new Date()): Map<string, PersonnelState> {
  const out = new Map<string, PersonnelState>();
  const artifacts = db.select().from(required_artifacts).where(eq(required_artifacts.rfp_id, rfp_id)).orderBy(asc(required_artifacts.name)).all().filter(isListedForm);
  const wanted = artifacts.map((a) => ({ a, kind: personnelKind(a.name) })).filter((x): x is { a: typeof x.a; kind: PersonnelKind } => x.kind !== null);
  if (!wanted.length) return out;
  const coverage = rfpCoverage(db, rfp_id, now);
  for (const { a, kind } of wanted) {
    const proposals = currentFiles(db, kind)
      .map((d): PersonnelProposal => ({
        content_item_id: d.content_item_id,
        title: d.title,
        trust_status: d.trust_status,
        person: d.person!,
        state: "current",
        covers: coverage.find((c) => sameName(d.person!, c.name))?.area ?? null,
      }))
      .sort((x, y) => Number(!x.covers) - Number(!y.covers) || x.person.localeCompare(y.person));
    out.set(a.required_artifact_id, { kind, attached: attachedFiles(db, a), proposals });
  }
  return out;
}

/** A person picks who goes in the pack. Every file must be a current resume or bio of someone still at TSI. */
export function attachKeyPersonnel(
  db: Db,
  input: { rfp_id: string; required_artifact_id: string; content_item_ids: string[]; actor_id: string },
  now: Date = new Date(),
): { ok: boolean; message: string } {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id) return { ok: false, message: "That artifact is gone. Reload and try again." };
  if (!input.actor_id) return { ok: false, message: "Choosing the team needs a named person." };
  const held = holdsCopy(db, a);
  if (held) return { ok: false, message: held };
  const kind = personnelKind(a.name);
  if (!kind) return { ok: false, message: `${a.name} does not ask for resumes or bios.` };
  const ids = [...new Set(input.content_item_ids)];
  if (!ids.length) return { ok: false, message: "Choose at least one person." };
  const allowed = new Map(currentFiles(db, kind).map((d) => [d.content_item_id, d] as const));
  const bad = ids.find((id) => !allowed.has(id));
  if (bad) {
    const title = db.select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, bad)).get()?.title ?? "That file";
    return { ok: false, message: `${title} is not a current ${kind} of someone at TSI. Reload and pick again.` };
  }
  const files = ids.map((id) => allowed.get(id)!);
  const after: ProvidedState = { provided: true, content_item_id: null, provided_by: input.actor_id, provided_at: now.toISOString(), exhibit_id: null };
  db.update(required_artifacts).set(after).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.provided",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: crypto.randomUUID(),
    previous_state: a.provided ? "provided" : "not_provided",
    new_state: "provided",
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, source: "key_personnel", content_item_ids: ids, people: files.map((f) => f.person), files: files.map((f) => f.title), before: providedState(a), after },
  });
  return { ok: true, message: `${files.length} ${files.length === 1 ? kind : `${kind}s`} attached: ${files.map((f) => f.person).join(", ")}.` };
}
