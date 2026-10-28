import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { EXHIBIT_PLACE, type ExhibitPlace, type WorkflowEventType } from "@/lib/domain/enums";
import { exhibit_ties, required_artifacts, requirements, rfp_exhibits, workflow_events } from "@/lib/domain/schema";
import { destinations, type Destination } from "@/lib/extract/destinations";
import { labelFixer } from "@/lib/rfp/source-label";
import { actorName } from "@/lib/shell/people";

/**
 * D-250. Where each exhibit (a `required_artifacts` row of kind document) goes out: an appendix of our
 * Word response, or a file we upload to the buyer separately (a portal's upload field, say). A person
 * sets it; until someone does, the app suggests one. An exhibit tied to a question the buyer collects
 * as a file, or to one whose answer goes in the buyer's portal, suggests "A file we upload"; any other
 * suggests the appendix, which is where every exhibit went before. An upload is left out of the Word
 * appendices and listed on Export as a file to upload.
 */

export const EXHIBIT_PLACE_WORDS: Record<ExhibitPlace, string> = { appendix: "Word appendix", upload: "A file we upload" };

export interface ExhibitPlaceView {
  value: ExhibitPlace;
  /** `own`: a person set it. `suggested`: nobody has; `reason` says why. */
  from: "own" | "suggested";
  reason: string;
  by: string | null;
}

type Artifact = typeof required_artifacts.$inferSelect;

const EVENT = "exhibit.place_set" satisfies WorkflowEventType;

const isPlace = (v: unknown): v is ExhibitPlace => (EXHIBIT_PLACE as readonly unknown[]).includes(v);
const sendsFile = (d: Destination | undefined) => d?.value === "upload" || d?.value === "portal";

/** The suggestion for each exhibit with a tied exhibit file, from the questions it is tied to. */
function suggestions(db: Db, rfp_id: string, rows: Artifact[], places?: Map<string, Destination>): Map<string, { value: ExhibitPlace; reason: string }> {
  const out = new Map<string, { value: ExhibitPlace; reason: string }>();
  const exhibitIds = [...new Set(rows.map((a) => a.exhibit_id).filter((id): id is string => !!id))];
  if (!exhibitIds.length) return out;
  const ties = db
    .select({ exhibit_id: exhibit_ties.exhibit_id, requirement_id: exhibit_ties.requirement_id })
    .from(exhibit_ties)
    .innerJoin(rfp_exhibits, eq(rfp_exhibits.exhibit_id, exhibit_ties.exhibit_id))
    .where(and(eq(exhibit_ties.rfp_id, rfp_id), inArray(exhibit_ties.exhibit_id, exhibitIds), isNull(exhibit_ties.untied_at), isNull(rfp_exhibits.taken_off_at)))
    .all();
  if (!ties.length) return out;
  const map = places ?? destinations(db, rfp_id);
  const reqs = new Map(
    db
      .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal })
      .from(requirements)
      .where(inArray(requirements.requirement_id, [...new Set(ties.map((t) => t.requirement_id))]))
      .all()
      .map((r) => [r.id, r] as const),
  );
  const fix = labelFixer(db, rfp_id);
  for (const a of rows) {
    const tie = ties.find((t) => t.exhibit_id === a.exhibit_id && sendsFile(map.get(t.requirement_id)));
    if (!tie) continue;
    const r = reqs.get(tie.requirement_id);
    const name = r ? (fix(r.label) ?? `question ${r.ordinal + 1}`) : "a question";
    const how = map.get(tie.requirement_id)?.value === "portal" ? "goes in the buyer's portal" : "takes a file";
    out.set(a.required_artifact_id, { value: "upload", reason: `It is tied to ${name}, which ${how}.` });
  }
  return out;
}

const APPENDIX_REASON = "Exhibits go in as appendices of our Word response unless someone says they are uploaded separately.";

/** Where every live exhibit on the RFP goes, by required_artifact_id. Forms and requirements aren't in it. */
export function exhibitPlaces(db: Db, rfp_id: string, opts: { places?: Map<string, Destination>; roster?: Map<string, string> } = {}): Map<string, ExhibitPlaceView> {
  const rows = db
    .select()
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .filter((a) => a.kind === "document" && !a.merged_into);
  const suggested = suggestions(db, rfp_id, rows.filter((a) => !a.goes_in), opts.places);
  const out = new Map<string, ExhibitPlaceView>();
  for (const a of rows) {
    if (a.goes_in) {
      out.set(a.required_artifact_id, { value: a.goes_in, from: "own", reason: "", by: lastSetBy(db, a, opts.roster) });
      continue;
    }
    const s = suggested.get(a.required_artifact_id);
    out.set(a.required_artifact_id, { value: s?.value ?? "appendix", from: "suggested", reason: s?.reason ?? APPENDIX_REASON, by: null });
  }
  return out;
}

function lastSetBy(db: Db, a: Artifact, roster?: Map<string, string>): string | null {
  const e = db
    .select({ actor_id: workflow_events.actor_id })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, a.rfp_id), eq(workflow_events.event_type, EVENT), eq(workflow_events.related_object_id, a.required_artifact_id)))
    .orderBy(desc(workflow_events.sequence))
    .get();
  return e?.actor_id ? actorName(e.actor_id, roster) : null;
}

/** The exhibits that go out as files we upload, which the Word appendices leave out. */
export function uploadedExhibits(db: Db, rfp_id: string): Set<string> {
  return new Set([...exhibitPlaces(db, rfp_id)].filter(([, p]) => p.value === "upload").map(([id]) => id));
}

/** One exhibit's place, or none (`null`), which hands it back to the suggestion. */
export function setExhibitPlace(db: Db, principal: Principal, input: { rfp_id: string; required_artifact_id: string; goes_in: string | null }): { ok: boolean; message: string } {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id || a.merged_into) return { ok: false, message: "That exhibit is no longer on the list. Reload and try again." };
  if (a.kind !== "document") return { ok: false, message: "Only an exhibit goes in as an appendix or an upload. Move it to Exhibits first." };
  const after = input.goes_in || null;
  if (after !== null && !isPlace(after)) return { ok: false, message: "Choose where it goes: a Word appendix, or a file we upload." };
  if (after === a.goes_in) return { ok: false, message: after ? `Nothing changed: ${a.name} already goes in as ${after === "upload" ? "a file we upload" : "a Word appendix"}.` : "Nothing changed: nobody had set where it goes." };
  db.update(required_artifacts).set({ goes_in: after }).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  appendEvent(db, principal, {
    rfp_id: a.rfp_id,
    event_type: EVENT,
    previous_state: a.goes_in,
    new_state: after,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, before: a.goes_in, after },
  });
  if (!after) return { ok: true, message: `${a.name} goes back to the suggestion.` };
  return { ok: true, message: after === "upload" ? `${a.name} is a file we upload, so it is left out of the Word appendices.` : `${a.name} goes in as an appendix of our Word response.` };
}

/** A place Ask set goes back to what it was, while the exhibit still has the one it was given. */
const reverseExhibitPlace: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { before?: ExhibitPlace | null; after?: ExhibitPlace | null };
  const a = e.related_object_id ? db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, e.related_object_id)).get() : undefined;
  if (!a || a.merged_into) return { ok: false, why: "That exhibit is no longer on the list, so there is nothing to put back." };
  if ((a.goes_in ?? null) !== (m.after ?? null)) return { ok: false, why: "Where it goes has changed since, so it stays as it is now." };
  db.update(required_artifacts).set({ goes_in: m.before ?? null }).where(eq(required_artifacts.required_artifact_id, a.required_artifact_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: EVENT,
    previous_state: a.goes_in,
    new_state: m.before ?? null,
    reason: UNDID,
    related_object_type: "required_artifact",
    related_object_id: a.required_artifact_id,
    metadata: { artifact: a.name, before: a.goes_in, after: m.before ?? null, ...reverses(e, by) },
  });
  return { ok: true };
};

export const EXHIBIT_PLACE_REVERSERS = { [EVENT]: reverseExhibitPlace } satisfies Partial<Record<WorkflowEventType, Reverser>>;
