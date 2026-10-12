import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { WorkflowEventType } from "@/lib/domain/enums";
import { domain_owners, people } from "@/lib/domain/schema";

/**
 * WO-ask step 2 (slice D): the reverse of each expert-directory act Ask runs, for Undo this turn.
 * Each puts back what its event changed only while the record still holds what the event left.
 */

/** Away through a date, or back, goes back to what it was. */
const reverseAway: Reverser = (db, e, by) => {
  const p = db.select().from(people).where(eq(people.person_id, e.related_object_id ?? "")).get();
  if (!p) return { ok: false, why: "That person is no longer on People, so there is nothing to put back." };
  if ((p.away_until ?? null) !== (e.new_state ?? null)) return { ok: false, why: `${p.name}'s away dates have changed since, so they stay as they are now.` };
  db.update(people).set({ away_until: e.previous_state ?? null }).where(eq(people.person_id, p.person_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: null,
    event_type: "person.away_set",
    previous_state: p.away_until,
    new_state: e.previous_state ?? null,
    reason: UNDID,
    related_object_type: "person",
    related_object_id: p.person_id,
    metadata: { name: p.name, ...reverses(e, by) },
  });
  return { ok: true };
};

/** An owner or backup named for an area that had none comes off, while it is still that person in that role. */
const reverseNamed: Reverser = (db, e, by) => {
  const m = (e.metadata ?? {}) as { domain?: string; subject?: string | null; person_id?: string; name?: string; role?: string };
  const row = db.select().from(domain_owners).where(eq(domain_owners.domain_owner_id, e.related_object_id ?? "")).get();
  const who = m.name ?? "That person";
  if (!row || row.effective_to) return { ok: false, why: `${who} no longer covers that area, so there is nothing to take back.` };
  if (row.person_id !== m.person_id || row.role_type !== m.role) return { ok: false, why: `Who covers that area has changed since, so it stays as it is now.` };
  db.delete(domain_owners).where(eq(domain_owners.domain_owner_id, row.domain_owner_id)).run();
  appendEvent(db, by.principal, {
    rfp_id: null,
    event_type: "domain_owner.changed",
    previous_state: who,
    new_state: null,
    reason: UNDID,
    related_object_type: "domain_owner",
    related_object_id: row.domain_owner_id,
    metadata: {
      domain: row.domain,
      subject: row.subdomain,
      line_of_business: row.line_of_business,
      role: row.role_type,
      person_id: null,
      replaced: [{ person_id: row.person_id, role: row.role_type, since: row.effective_from }],
      row,
      ...reverses(e, by),
    },
  });
  return { ok: true };
};

export const DIRECTORY_REVERSERS = {
  "person.away_set": reverseAway,
  "domain_owner.named": reverseNamed,
} satisfies Partial<Record<WorkflowEventType, Reverser>>;
