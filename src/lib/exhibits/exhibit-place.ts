import { and, desc, eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { EXHIBIT_PLACE, type ExhibitPlace, type WorkflowEventType } from "@/lib/domain/enums";
import { required_artifacts, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";

/**
 * D-250, amended by D-419. Where each exhibit (a `required_artifacts` row of kind document) goes out: a
 * separate file beside the Word response (the .zip, or a portal's upload field), or inside the Word file.
 * A person sets it; until someone does, it goes as a separate file (the team's call on Nov 6: evaluators
 * read appendices apart, and a SOC report or financials add 200 pages). One set inside the Word file
 * gets its own appendix page in the proposal; a separate file is listed there and goes in the .zip
 * (separate-files.ts names both).
 */

export const EXHIBIT_PLACE_WORDS: Record<ExhibitPlace, string> = { appendix: "Inside the Word file", upload: "Separate file" };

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

const SEPARATE_REASON = "Exhibits go to the buyer as separate files unless someone puts one inside the Word file.";

/** Where every live exhibit on the RFP goes, by required_artifact_id. Forms and requirements aren't in it. */
export function exhibitPlaces(db: Db, rfp_id: string, opts: { roster?: Map<string, string> } = {}): Map<string, ExhibitPlaceView> {
  const rows = db
    .select()
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .filter((a) => a.kind === "document" && !a.merged_into);
  const out = new Map<string, ExhibitPlaceView>();
  for (const a of rows) {
    if (a.goes_in) {
      out.set(a.required_artifact_id, { value: a.goes_in, from: "own", reason: "", by: lastSetBy(db, a, opts.roster) });
      continue;
    }
    out.set(a.required_artifact_id, { value: "upload", from: "suggested", reason: SEPARATE_REASON, by: null });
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

/** One exhibit's place, or none (`null`), which hands it back to the suggestion. */
export function setExhibitPlace(db: Db, principal: Principal, input: { rfp_id: string; required_artifact_id: string; goes_in: string | null }): { ok: boolean; message: string } {
  const a = db.select().from(required_artifacts).where(eq(required_artifacts.required_artifact_id, input.required_artifact_id)).get();
  if (!a || a.rfp_id !== input.rfp_id || a.merged_into) return { ok: false, message: "That exhibit is no longer on the list. Reload and try again." };
  if (a.kind !== "document") return { ok: false, message: "Only an exhibit goes as a separate file or inside the Word file. Move it to Exhibits first." };
  const after = input.goes_in || null;
  if (after !== null && !isPlace(after)) return { ok: false, message: "Choose where it goes: a separate file, or inside the Word file." };
  if (after === a.goes_in) return { ok: false, message: after ? `Nothing changed: ${a.name} already goes ${after === "upload" ? "as a separate file" : "inside the Word file"}.` : "Nothing changed: nobody had set where it goes." };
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
  return { ok: true, message: after === "upload" ? `${a.name} goes to the buyer as a separate file.` : `${a.name} goes inside the Word file, on a separate appendix page.` };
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
