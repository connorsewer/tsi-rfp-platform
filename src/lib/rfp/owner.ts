import { eq } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import { canonical } from "@/lib/actions/preview";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { onWritingTeam } from "@/lib/people/directory";

/**
 * WO item 5. An RFP's owner, lead and writer, from its header or Today. Each choice is a person's
 * id, "none" to clear it, or blank to keep what's there. D-149: the writer is the first proposal
 * writer; any others stay after it.
 */
export interface OwnerChoice {
  rfp_id: string;
  owner: string;
  lead: string;
  writer: string;
  actor_id: string;
}

export type OwnerResult = { ok: true; message: string; changed: boolean } | { ok: false; message: string };

const pick = (chosen: string, current: string | null) => (chosen === "none" ? null : chosen || current);

/** The owner, lead and writer list a choice leaves, without writing anything. */
export function ownersAfter(rfp: Pick<typeof rfp_opportunities.$inferSelect, "opportunity_owner_id" | "rfp_lead_id" | "proposal_writer_ids">, c: Pick<OwnerChoice, "owner" | "lead" | "writer">) {
  return {
    opportunity_owner_id: pick(c.owner, rfp.opportunity_owner_id),
    rfp_lead_id: pick(c.lead, rfp.rfp_lead_id),
    proposal_writer_ids: !c.writer ? rfp.proposal_writer_ids : c.writer === "none" ? rfp.proposal_writer_ids.slice(1) : [c.writer, ...rfp.proposal_writer_ids.filter((w) => w !== c.writer)],
  };
}

/**
 * D-614. An RFP's writer is on the writing team (a working writer or super admin sign-in), as the
 * header's writer picker offers them; the words that refuse anyone else, or null.
 */
export function writerRefusal(db: Db, writer: string): string | null {
  if (!writer || writer === "none" || onWritingTeam(db, writer)) return null;
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, writer)).get()?.name;
  return `${name ?? "That person"} is not on the writing team, so they cannot be the writer. Choose someone who writes in Signet.`;
}

export function assignRfpOwners(db: Db, c: OwnerChoice, now: Date = new Date()): OwnerResult {
  const owner = c.owner.trim();
  const lead = c.lead.trim();
  const writer = c.writer.trim();
  if (!c.rfp_id) return { ok: false, message: "No RFP." };
  if (!owner && !lead && !writer) return { ok: false, message: "Name an owner, a lead or a writer." };
  const before = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, c.rfp_id)).get();
  if (!before) return { ok: false, message: "That RFP does not exist." };
  const notWriter = writer !== before.proposal_writer_ids[0] ? writerRefusal(db, writer) : null;
  if (notWriter) return { ok: false, message: notWriter };
  const after = ownersAfter(before, { owner, lead, writer });
  const changed = canonical(after) !== canonical({ opportunity_owner_id: before.opportunity_owner_id, rfp_lead_id: before.rfp_lead_id, proposal_writer_ids: before.proposal_writer_ids });
  const stamp = now.toISOString();

  db.update(rfp_opportunities)
    .set({ ...after, updated_at: stamp })
    .where(eq(rfp_opportunities.rfp_id, c.rfp_id))
    .run();

  recordEvent(db, {
    event_id: crypto.randomUUID(),
    correlation_id: c.rfp_id,
    rfp_id: c.rfp_id,
    event_type: "rfp.owner_assigned",
    actor_type: "user",
    actor_id: c.actor_id,
    reason: "Owner and lead set from the RFP header.",
    related_object_type: "rfp_opportunity",
    related_object_id: c.rfp_id,
    metadata: {
      previous_owner_id: before.opportunity_owner_id,
      previous_lead_id: before.rfp_lead_id,
      opportunity_owner_id: after.opportunity_owner_id,
      rfp_lead_id: after.rfp_lead_id,
      ...(writer ? { previous_writer_ids: before.proposal_writer_ids, writer_id: writer === "none" ? null : writer, writer_ids: after.proposal_writer_ids } : {}),
      // WO-ask (slice D): the row's stamp before and after, so Undo this turn leaves the row exactly as it was.
      updated_at_before: before.updated_at,
      updated_at: stamp,
    },
  });
  return { ok: true, message: "Owner and lead saved.", changed };
}

/**
 * Undo this turn: the owner, lead and writer list go back while the RFP still holds what the event
 * left. An event from before the stamp was kept, or one that changed writers without saying the list
 * it left, was never Undo's (`takes`).
 */
export const reverseOwners: Reverser = Object.assign(
  ((db, e, by) => {
    const m = (e.metadata ?? {}) as Record<string, unknown>;
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, e.related_object_id ?? "")).get();
    if (!rfp) return { ok: false, why: "That RFP no longer exists, so there is nothing to put back." };
    const writers = Object.hasOwn(m, "writer_ids");
    const now = { opportunity_owner_id: rfp.opportunity_owner_id, rfp_lead_id: rfp.rfp_lead_id, ...(writers ? { proposal_writer_ids: rfp.proposal_writer_ids } : {}) };
    const left = { opportunity_owner_id: m.opportunity_owner_id ?? null, rfp_lead_id: m.rfp_lead_id ?? null, ...(writers ? { proposal_writer_ids: m.writer_ids } : {}) };
    if (canonical(now) !== canonical(left)) return { ok: false, why: `“${rfp.rfp_name}”'s owners have changed since, so they stay as they are now.` };
    const back = {
      opportunity_owner_id: (m.previous_owner_id as string | null) ?? null,
      rfp_lead_id: (m.previous_lead_id as string | null) ?? null,
      ...(writers ? { proposal_writer_ids: (m.previous_writer_ids as string[]) ?? [] } : {}),
    };
    db.update(rfp_opportunities)
      .set({ ...back, updated_at: m.updated_at_before as string })
      .where(eq(rfp_opportunities.rfp_id, rfp.rfp_id))
      .run();
    appendEvent(db, by.principal, {
      rfp_id: rfp.rfp_id,
      event_type: "rfp.owner_assigned",
      reason: UNDID,
      related_object_type: "rfp_opportunity",
      related_object_id: rfp.rfp_id,
      metadata: {
        previous_owner_id: rfp.opportunity_owner_id,
        previous_lead_id: rfp.rfp_lead_id,
        opportunity_owner_id: back.opportunity_owner_id,
        rfp_lead_id: back.rfp_lead_id,
        ...(writers ? { previous_writer_ids: rfp.proposal_writer_ids, writer_ids: back.proposal_writer_ids } : {}),
        updated_at_before: rfp.updated_at,
        updated_at: m.updated_at_before,
        ...reverses(e, by),
      },
    });
    return { ok: true };
  }) as Reverser,
  { takes: (e: { metadata: unknown }) => typeof (e.metadata as Record<string, unknown> | null)?.updated_at_before === "string" && (!Object.hasOwn((e.metadata ?? {}) as object, "writer_id") || Object.hasOwn((e.metadata ?? {}) as object, "writer_ids")) },
);
