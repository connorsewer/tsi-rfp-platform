import { inArray } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import { domain_owners } from "@/lib/domain/schema";
import { areaNameTaken } from "./directory";

/**
 * WO-ask (slice D): Undo this turn names a renamed subject area back, while its rows still carry
 * the new name and no other area has taken the old one since. A rename from before the event kept
 * its rows' ids was never Undo's (`takes`).
 */
export const reverseRename: Reverser = Object.assign(
  ((db, e, by) => {
    const m = (e.metadata ?? {}) as { domain?: string; line_of_business?: string | null; ids?: string[] };
    const ids = m.ids ?? [];
    const rows = ids.length ? db.select().from(domain_owners).where(inArray(domain_owners.domain_owner_id, ids)).all() : [];
    const live = rows.filter((r) => !r.effective_to);
    if (!live.length) return { ok: false, why: `${e.new_state ?? "That subject area"} is no longer on People, so there is nothing to name back.` };
    if (live.some((r) => r.subdomain !== e.new_state)) return { ok: false, why: `${e.new_state ?? "That subject area"} has been renamed since, so it keeps its name now.` };
    const back = e.previous_state;
    if (!back) return { ok: false, why: "That rename has no earlier name to put back." };
    if (areaNameTaken(db, back, m.line_of_business ?? null, live)) return { ok: false, why: `Another subject area is called ${back} now, so this one keeps its new name.` };
    db.update(domain_owners)
      .set({ subdomain: back })
      .where(inArray(domain_owners.domain_owner_id, live.map((r) => r.domain_owner_id)))
      .run();
    appendEvent(db, by.principal, {
      rfp_id: null,
      event_type: "subject_area.renamed",
      previous_state: e.new_state,
      new_state: back,
      reason: UNDID,
      related_object_type: "subject_area",
      related_object_id: live[0].domain_owner_id,
      metadata: { domain: m.domain, line_of_business: m.line_of_business ?? null, ids: live.map((r) => r.domain_owner_id), ...reverses(e, by) },
    });
    return { ok: true };
  }) as Reverser,
  { takes: (e: { metadata: unknown }) => Array.isArray((e.metadata as { ids?: unknown } | null)?.ids) },
);
