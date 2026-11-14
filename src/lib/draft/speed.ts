import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { DraftingSpeed } from "@/lib/domain/enums";
import { recordEvent } from "@/lib/domain/events";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { SPEED_SAME, SPEED_WORDS } from "./speed-words";

export { otherSpeed, SPEED_MEANS, SPEED_NOTE, SPEED_SAME, SPEED_WORDS } from "./speed-words";

/**
 * D-515. Drafting speed: how fully a draft answers. Standard is short and direct (the drafting
 * every RFP had before); Full answers every part in depth, for the deal owners who want it
 * (Nikki's grades, 2026-11-13: the drafts she held back as "the deal owner wants more detail" were
 * all Healthcare, Education and Government bids). An RFP's own setting wins; with none it follows
 * its deal owner's setting on People, and with neither it drafts Standard. First drafts start by
 * themselves, before anyone opens the RFP, which is why the deal owner's setting is read at all.
 * Every drafting path reads the speed through `speedOf`, inside `draftResponse`.
 */

export type SpeedSource = "rfp" | "owner" | "default";

export interface SpeedRead {
  speed: DraftingSpeed;
  from: SpeedSource;
  /** The deal owner's name, when the speed is theirs. */
  owner: string | null;
}

/** The speed one RFP drafts at, and where it comes from. Null when the RFP does not exist. */
export function speedOf(db: Db, rfp_id: string): SpeedRead | null {
  const rfp = db.select({ speed: rfp_opportunities.drafting_speed, owner_id: rfp_opportunities.opportunity_owner_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  if (rfp.speed) return { speed: rfp.speed, from: "rfp", owner: null };
  const owner = rfp.owner_id ? db.select({ name: people.name, speed: people.drafting_speed }).from(people).where(eq(people.person_id, rfp.owner_id)).get() : undefined;
  if (owner?.speed) return { speed: owner.speed, from: "owner", owner: owner.name };
  return { speed: "standard", from: "default", owner: null };
}

/** Where the speed comes from, when a deal owner's setting set it. */
export function speedFromWords(read: SpeedRead): string | null {
  return read.from === "owner" ? `from ${read.owner}'s setting` : null;
}

export type SpeedResult = { ok: true; message: string } | { ok: false; message: string };

/** Sets an RFP's speed. Answers already drafted stay as they are until a person applies it. */
export function setDraftingSpeed(db: Db, input: { rfp_id: string; speed: DraftingSpeed; actor_id: string }): SpeedResult {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get();
  if (!rfp) return { ok: false, message: "That RFP does not exist." };
  if (isClosed(rfp.lifecycle_state)) return { ok: false, message: "This RFP is closed." };
  if (rfp.drafting_speed === input.speed) return { ok: false, message: SPEED_SAME(input.speed) };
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
