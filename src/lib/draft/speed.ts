import { and, asc, eq } from "drizzle-orm";
import { withoutReversed } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import type { DraftingSpeed } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { people, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { SPEED_SAME, SPEED_WORDS } from "./speed-words";

export { otherSpeed, SPEED_MEANS, SPEED_NOTE, SPEED_SAME, SPEED_WORDS } from "./speed-words";

/**
 * D-515. Drafting speed: how fully a draft answers. Standard is short and direct (the drafting
 * every RFP had before); Full answers every part in depth, for the deal owners who want it. An
 * RFP's own setting wins; with none it follows
 * its deal owner's setting on People, and with neither it drafts Standard. First drafts start by
 * themselves, before anyone opens the RFP, which is why the deal owner's setting is read at all.
 * Every drafting path reads the speed through `speedFor`, inside `draftResponse`.
 */

export type SpeedSource = "rfp" | "owner" | "default";

export interface SpeedRead {
  speed: DraftingSpeed;
  from: SpeedSource;
  /** The deal owner's name, when the speed is theirs. */
  owner: string | null;
}

/** The speed one RFP drafts at, and where it comes from, from its row as loaded. */
export function speedFor(db: Db, rfp: { drafting_speed: DraftingSpeed | null; opportunity_owner_id: string | null }): SpeedRead {
  if (rfp.drafting_speed) return { speed: rfp.drafting_speed, from: "rfp", owner: null };
  const owner = rfp.opportunity_owner_id ? db.select({ name: people.name, speed: people.drafting_speed }).from(people).where(eq(people.person_id, rfp.opportunity_owner_id)).get() : undefined;
  if (owner?.speed) return { speed: owner.speed, from: "owner", owner: owner.name };
  return { speed: "standard", from: "default", owner: null };
}

/** `speedFor` by id. Null when the RFP does not exist. */
export function speedOf(db: Db, rfp_id: string): SpeedRead | null {
  const rfp = db.select({ drafting_speed: rfp_opportunities.drafting_speed, opportunity_owner_id: rfp_opportunities.opportunity_owner_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return rfp ? speedFor(db, rfp) : null;
}

/**
 * When a person last set the RFP's own speed, or null when it follows the deal owner. Answers
 * drafted before then were written at the other speed; Apply brings those, and only those, to it.
 * A speed that comes from the deal owner is never applied: when the owner's setting or the owner
 * changes, new drafts follow and answers already drafted stay as they are (D-515).
 */
export function speedSetAt(db: Db, rfp_id: string): string | null {
  const rfp = db.select({ speed: rfp_opportunities.drafting_speed }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp?.speed) return null;
  // A set that Undo took back reads as never made, so after an Undo the time is that of the set it brought back.
  const sets = db
    .select({ event_id: workflow_events.event_id, metadata: workflow_events.metadata, at: workflow_events.event_at })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "drafting.speed_set")))
    .orderBy(asc(workflow_events.sequence))
    .all();
  return withoutReversed(sets).at(-1)?.at ?? null;
}

export type SpeedResult = { ok: true; message: string } | { ok: false; message: string };

/** Sets an RFP's speed. Answers already drafted stay as they are until a person applies it. */
export function setDraftingSpeed(db: Db, input: { rfp_id: string; speed: DraftingSpeed; actor_id: string }): SpeedResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isClosed(rfp.lifecycle_state)) return { ok: false, message: "This RFP is closed." };
  // Already in effect, the RFP's own or its deal owner's: no change, and the RFP keeps following its deal owner.
  if (speedFor(db, rfp).speed === input.speed) return { ok: false, message: SPEED_SAME(input.speed) };
  const at = new Date().toISOString();
  db.transaction((tx) => {
    tx.update(rfp_opportunities).set({ drafting_speed: input.speed, updated_at: at }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
    recordEvent(tx, {
      correlation_id: `drafting-speed-${input.rfp_id}`,
      rfp_id: input.rfp_id,
      event_type: "drafting.speed_set",
      actor_type: "user",
      actor_id: input.actor_id,
      previous_state: rfp.drafting_speed ?? null,
      new_state: input.speed,
      related_object_type: "rfp_opportunity",
      related_object_id: input.rfp_id,
      // So Undo this turn puts the RFP's last change back too, while nothing has changed it since (`drafting-undo.ts`).
      metadata: { updated_at: at, updated_at_before: rfp.updated_at },
    });
  });
  return { ok: true, message: `New drafts on this RFP are ${SPEED_WORDS[input.speed]}. Answers already drafted stay as they are until you apply it.` };
}
