import { and, eq, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reversal, type Reverser, type Reversing } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { WorkflowEventType } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { exhibit_ties, rfp_exhibits } from "@/lib/domain/schema";
import { startWhenDone } from "@/lib/export/final-qa-start";

/**
 * D-222. The reverse of each exhibit act, for Undo this turn (`@/lib/actions/reverse`). An exhibit
 * added comes off the RFP (its file is kept); one taken off goes back on; a tie comes undone and an
 * untie is tied again; a version change puts the version that was in use back. Each runs only while
 * the record still holds what its event left.
 */

const meta = (e: WorkflowEventRow) => (e.metadata ?? {}) as Record<string, unknown>;
const named = (e: WorkflowEventRow) => `“${typeof meta(e).exhibit === "string" ? meta(e).exhibit : "That exhibit"}”`;
const stays = (e: WorkflowEventRow): Reversal => ({ ok: false, why: `${named(e)} has changed since, so it stays as it is now.` });
const gone = (e: WorkflowEventRow): Reversal => ({ ok: false, why: `${named(e)} is no longer on the RFP, so there is nothing to put back.` });

const row = (db: Db, id: string) => db.select().from(rfp_exhibits).where(eq(rfp_exhibits.exhibit_id, id)).get();
const common = (e: WorkflowEventRow, by?: Reversing) => ({ rfp_id: e.rfp_id, reason: by?.reason ?? UNDID, related_object_type: "exhibit", related_object_id: e.related_object_id }) as const;

/** On or off the RFP: an add or a put-back comes off; a take-off goes back on. */
const reverseOnOff =
  (off: boolean): Reverser =>
  (db, e, by) => {
    const x = row(db, e.related_object_id ?? "");
    if (!x) return gone(e);
    if (off ? !!x.taken_off_at : !x.taken_off_at) return stays(e);
    const at = new Date().toISOString();
    db.update(rfp_exhibits)
      .set(off ? { taken_off_by: by.principal.actor_id, taken_off_at: at } : { taken_off_by: null, taken_off_at: null })
      .where(eq(rfp_exhibits.exhibit_id, x.exhibit_id))
      .run();
    appendEvent(db, by.principal, {
      ...common(e, by),
      event_type: off ? "exhibit.taken_off" : "exhibit.put_back",
      previous_state: off ? "on_rfp" : "taken_off",
      new_state: off ? "taken_off" : "on_rfp",
      metadata: { exhibit: meta(e).exhibit, ...reverses(e, by) },
    });
    return { ok: true };
  };

const reverseTied: Reverser = (db, e, by) => {
  const m = meta(e);
  const tie = db.select().from(exhibit_ties).where(eq(exhibit_ties.tie_id, String(m.tie_id ?? ""))).get();
  if (!tie) return gone(e);
  if (tie.untied_at) return stays(e);
  db.update(exhibit_ties).set({ untied_by: by.principal.actor_id, untied_at: new Date().toISOString() }).where(eq(exhibit_ties.tie_id, tie.tie_id)).run();
  appendEvent(db, by.principal, { ...common(e, by), event_type: "exhibit.untied", previous_state: "tied", new_state: "untied", metadata: { exhibit: m.exhibit, tie_id: tie.tie_id, requirement_id: tie.requirement_id, label: m.label, ...reverses(e, by) } });
  return { ok: true };
};

const reverseUntied: Reverser = (db, e, by) => {
  const m = meta(e);
  const tie = db.select().from(exhibit_ties).where(eq(exhibit_ties.tie_id, String(m.tie_id ?? ""))).get();
  if (!tie) return gone(e);
  const again = db
    .select({ id: exhibit_ties.tie_id })
    .from(exhibit_ties)
    .where(and(eq(exhibit_ties.exhibit_id, tie.exhibit_id), eq(exhibit_ties.requirement_id, tie.requirement_id), isNull(exhibit_ties.untied_at)))
    .get();
  if (!tie.untied_at || again) return stays(e);
  db.update(exhibit_ties).set({ untied_by: null, untied_at: null }).where(eq(exhibit_ties.tie_id, tie.tie_id)).run();
  appendEvent(db, by.principal, { ...common(e, by), event_type: "exhibit.tied", previous_state: "untied", new_state: "tied", metadata: { exhibit: m.exhibit, tie_id: tie.tie_id, requirement_id: tie.requirement_id, label: m.label, ...reverses(e, by) } });
  // D-528: tying it again can make the last question done again, which starts final QA as a tie does.
  startWhenDone(db, { rfp_id: tie.rfp_id, actor_id: by.principal.actor_id, correlation_id: by.principal.correlation_id, by: { tie_id: tie.tie_id } });
  return { ok: true };
};

/** A version change goes back to the version that was in use, while the one it put in use still is. */
const reverseVersion: Reverser = (db, e, by) => {
  const m = meta(e);
  const x = row(db, e.related_object_id ?? "");
  if (!x) return gone(e);
  if (typeof m.before !== "string" || x.version_id !== m.after) return stays(e);
  db.update(rfp_exhibits).set({ version_id: m.before }).where(eq(rfp_exhibits.exhibit_id, x.exhibit_id)).run();
  appendEvent(db, by.principal, { ...common(e, by), event_type: "exhibit.version_restored", metadata: { exhibit: m.exhibit, before: m.after, after: m.before, ...reverses(e, by) } });
  return { ok: true };
};

/**
 * A file from Ask goes on only on a card its person pressed, which Undo this turn doesn't take back. So
 * does an expert's copy put in for a form (D-401): its own Undo takes the form's mark back with it.
 */
const fromAskFile = (e: WorkflowEventRow) => meta(e).how === "ask_file" || meta(e).how === "expert_file";
const added = reverseOnOff(true);
added.takes = (e) => !fromAskFile(e);
const versionAdded: Reverser = (db, e, by) => reverseVersion(db, e, by);
versionAdded.takes = (e) => !fromAskFile(e);

/** Each exhibit event Undo this turn can reverse, by type. */
export const EXHIBIT_REVERSERS = {
  "exhibit.added": added,
  "exhibit.put_back": reverseOnOff(true),
  "exhibit.taken_off": reverseOnOff(false),
  "exhibit.tied": reverseTied,
  "exhibit.untied": reverseUntied,
  "exhibit.version_added": versionAdded,
  "exhibit.version_restored": reverseVersion,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
