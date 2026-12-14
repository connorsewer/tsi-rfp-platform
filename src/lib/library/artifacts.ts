import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, exhibit_versions, required_artifacts, rfp_exhibits, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import { DOCUMENT_ORIGIN } from "@/lib/retrieve/import/documents";
import { docState, libraryDocuments } from "./artifact-match";
import { tsiDay } from "@/lib/time/days";

/**
 * D-021. The three things a person does with a required artifact: attach the library's
 * file, mark it provided some other way (a signed form, a notarized page), or take that
 * back. Each is one event under the person's name. The app still attaches nothing to a
 * submission itself; this is the record of what the person says goes in.
 */

export interface ArtifactActResult {
  ok: boolean;
  message: string;
}

/**
 * How a form was provided: a library file, a person's word that it is provided some other way, the key
 * personnel's files, (D-401) a copy of the file an expert sent back, put into the bid as an exhibit, or
 * (D-419) one of the RFP's own exhibits a person chose as its file. Only `expert_file` is a copy.
 */
const PROVISIONS = ["library", "outside_library", "key_personnel", "expert_file", "exhibit"] as const;
export type Provision = (typeof PROVISIONS)[number];

/**
 * How a provided event says the form was provided. `source` since WO-ask (fork 3): an act's events
 * carry how the act arrived under `via` (`domain/events.ts`), so an event written before the key moved
 * keeps its meaning under `via`, read here as the fallback.
 */
export function provisionOf(metadata: Record<string, unknown> | null | undefined): Provision | null {
  const s = metadata?.source ?? metadata?.via;
  return (PROVISIONS as readonly unknown[]).includes(s) ? (s as Provision) : null;
}

/**
 * A form's provided state, as its row holds it: what each provided or cleared event records before and after, so Undo this turn can put it back.
 * D-401 adds `exhibit_id`, the RFP exhibit that went in for it. An event written before that leaves it out; it read as null then.
 */
export type ProvidedState = Pick<typeof required_artifacts.$inferSelect, "provided" | "content_item_id" | "provided_by" | "provided_at" | "exhibit_id">;
export const providedState = (a: Omit<ProvidedState, "exhibit_id"> & { exhibit_id?: string | null }): ProvidedState => ({
  provided: a.provided,
  content_item_id: a.content_item_id,
  provided_by: a.provided_by,
  provided_at: a.provided_at,
  exhibit_id: a.exhibit_id ?? null,
});

/**
 * D-401: whether a form is provided by an expert's copy: it points at an exhibit, and its last provided event says the
 * expert's file put it in (`expert_file`), not only that some exhibit id is set.
 */
export function providedByCopy(db: Db, a: { required_artifact_id: string; exhibit_id: string | null; provided: boolean }): boolean {
  if (!a.provided || !a.exhibit_id) return false;
  const last = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.event_type, "required_artifact.provided"), eq(workflow_events.related_object_id, a.required_artifact_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return provisionOf(last?.metadata as Record<string, unknown> | null) === "expert_file";
}

/**
 * D-401: a form an expert's copy provides changes only by Remove copy, so its mark and its link to the copy go together.
 * Remove copy clears the form and leaves the file in Exhibits. An exhibit tied to no form and no question is not in the Export .zip.
 */
export const holdsCopy = (db: Db, a: { required_artifact_id: string; name: string; exhibit_id: string | null; provided: boolean }) =>
  providedByCopy(db, a) ? `${a.name} is provided by an expert's copy. Press Remove copy on it first.` : null;

function artifactFor(db: Db, rfp_id: string, required_artifact_id: string) {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, required_artifact_id)).get();
  return a && a.rfp_id === rfp_id ? a : null;
}

export function attachLibraryDocument(
  db: Db,
  input: { rfp_id: string; required_artifact_id: string; content_item_id: string; actor_id: string },
  now: Date = new Date(),
): ArtifactActResult {
  const a = artifactFor(db, input.rfp_id, input.required_artifact_id);
  if (!a) return { ok: false, message: "That artifact is gone. Reload and try again." };
  if (!input.actor_id) return { ok: false, message: "Attaching a file needs a named person." };
  const held = holdsCopy(db, a);
  if (held) return { ok: false, message: held };
  const item = db.select().from(content_items).where(eq(content_items.content_item_id, input.content_item_id)).get();
  if (!item || item.origin !== DOCUMENT_ORIGIN) return { ok: false, message: "That file is not in the library any more. Reload and choose another." };
  const doc = libraryDocuments(db).find((d) => d.content_item_id === input.content_item_id)!;
  // D-632: an expired or replaced file still attaches; the message and the row say so, and the event records it.
  const state = docState(doc, tsiDay(now));
  const warning = state === "replaced" ? ` It has a newer version in the Library.` : state === "expired" ? ` It expired on ${doc.valid_through}. Attach the renewed file when you have it.` : "";

  const after: ProvidedState = { provided: true, content_item_id: doc.content_item_id, provided_by: input.actor_id, provided_at: now.toISOString(), exhibit_id: null };
  db.update(required_artifacts).set(after).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.provided",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: a.provided ? "provided" : "not_provided",
    new_state: "provided",
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, source: "library", content_item_id: doc.content_item_id, file: doc.title, valid_through: doc.valid_through, content_version: item.version, ...(warning ? { state } : {}), before: providedState(a), after },
  });
  return { ok: true, message: `${doc.title} attached.${warning}` };
}

/**
 * D-419. A person chooses which of the RFP's exhibits is a buyer's exhibit's file: the file the .zip carries
 * under its name, and the proposal says was sent. It ties and unties nothing. Refused while an expert's copy
 * provides it (D-401), as Attach is. The app never chooses one by matching names; Ask asks which.
 */
export function chooseArtifactExhibit(
  db: Db,
  input: { rfp_id: string; required_artifact_id: string; exhibit_id: string; actor_id: string },
  now: Date = new Date(),
): ArtifactActResult {
  const a = artifactFor(db, input.rfp_id, input.required_artifact_id);
  if (!a || a.merged_into) return { ok: false, message: "That exhibit is gone. Reload and try again." };
  if (!input.actor_id) return { ok: false, message: "Choosing a file needs a named person." };
  if (a.kind !== "document") return { ok: false, message: `${a.name} is not an exhibit. Move it to Exhibits first.` };
  const held = holdsCopy(db, a);
  if (held) return { ok: false, message: held };
  const ex = db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, input.exhibit_id)).get();
  if (!ex || ex.rfp_id !== input.rfp_id || ex.taken_off_at) return { ok: false, message: "That file is not on this RFP's Exhibits. Choose one that is." };
  if (a.provided && a.exhibit_id === ex.exhibit_id) return { ok: false, message: `Nothing changed: that file already goes out for ${a.name}.` };
  const file = db.select({ name: exhibit_versions.name }).from(exhibit_versions).where(eq(exhibit_versions.version_id, ex.version_id)).get()?.name ?? "the file";
  const after: ProvidedState = { provided: true, content_item_id: null, provided_by: input.actor_id, provided_at: now.toISOString(), exhibit_id: ex.exhibit_id };
  db.update(required_artifacts).set(after).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.provided",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: a.provided ? "provided" : "not_provided",
    new_state: "provided",
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, source: "exhibit", exhibit_id: ex.exhibit_id, file, before: providedState(a), after },
  });
  return { ok: true, message: `${file} goes out for ${a.name}.` };
}

export function markArtifactProvided(
  db: Db,
  input: { rfp_id: string; required_artifact_id: string; actor_id: string; note?: string },
  now: Date = new Date(),
): ArtifactActResult {
  const a = artifactFor(db, input.rfp_id, input.required_artifact_id);
  if (!a) return { ok: false, message: "That artifact is gone. Reload and try again." };
  if (!input.actor_id) return { ok: false, message: "Marking it provided needs a named person." };
  const held = holdsCopy(db, a);
  if (held) return { ok: false, message: held };
  const after: ProvidedState = { provided: true, content_item_id: null, provided_by: input.actor_id, provided_at: now.toISOString(), exhibit_id: null };
  db.update(required_artifacts).set(after).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.provided",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: a.provided ? "provided" : "not_provided",
    new_state: "provided",
    reason: input.note?.trim() || null,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, source: "outside_library", before: providedState(a), after },
  });
  return { ok: true, message: `${a.name} marked provided.` };
}

export function clearArtifact(db: Db, input: { rfp_id: string; required_artifact_id: string; actor_id: string }): ArtifactActResult {
  const a = artifactFor(db, input.rfp_id, input.required_artifact_id);
  if (!a) return { ok: false, message: "That artifact is gone. Reload and try again." };
  if (!a.provided) return { ok: false, message: `Nothing changed: ${a.name} is not marked provided.` };
  const after: ProvidedState = { provided: false, content_item_id: null, provided_by: null, provided_at: null, exhibit_id: null };
  db.update(required_artifacts).set(after).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "required_artifact.cleared",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: randomUUID(),
    previous_state: "provided",
    new_state: "not_provided",
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, content_item_id: a.content_item_id, ...(a.exhibit_id ? { exhibit_id: a.exhibit_id } : {}), before: providedState(a), after },
  });
  return { ok: true, message: `${a.name} is no longer marked provided.` };
}
