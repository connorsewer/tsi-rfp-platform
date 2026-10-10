import { and, eq, inArray, notExists, sql } from "drizzle-orm";
import { ask_conversation_rfps, practice_rfps, rfp_opportunities } from "@/lib/domain/schema";
import type { Tx } from "@/lib/domain/tx";
import { ITEMS_PART, pinsRead } from "./pins";

/**
 * R8 (D-188). Which RFPs a conversation touched, from what was saved: the RFP a message was sent
 * from, an RFP page Ask read, an RFP an act worked on, and a pinned record that read. Written in the
 * saving transaction, each once. A practice RFP (its person's own, D-132) and an id with no RFP are
 * never linked, and a read of the RFPs list links none: only a page of one RFP does.
 */

type Part = { type: string; state?: string; input?: unknown; output?: unknown; data?: unknown };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RFP_PAGE = /^\/rfps\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i;

const field = (v: unknown, key: string): unknown => (v && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined);
const idOf = (v: unknown): string | null => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null);

/** The RFP ids a turn's saved parts and message context name, before checking they are real. */
export function rfpsIn(parts: readonly unknown[], context?: Record<string, unknown> | null): string[] {
  const out = new Set<string>();
  const add = (id: string | null) => id && out.add(id);
  add(idOf(context?.rfp_id));
  for (const raw of parts) {
    const p = raw as Part;
    if (!p || typeof p.type !== "string") continue;
    if (p.type === ITEMS_PART) {
      for (const item of pinsRead(p.data)) add(idOf(item.rfp_id));
      continue;
    }
    if (!p.type.startsWith("tool-") || p.state !== "output-available" || field(p.output, "ok") === false) continue;
    const path = field(p.input, "path");
    if (p.type === "tool-page_read" && typeof path === "string") add(idOf(RFP_PAGE.exec(path)?.[1]));
    // An act names the RFP it worked on, in what it took or what it returned.
    add(idOf(field(p.output, "rfp_id")));
    if (p.type !== "tool-page_read") add(idOf(field(p.input, "rfp_id")));
  }
  return [...out];
}

/** Links each RFP the parts name to the conversation, once, inside the caller's transaction. Returns how many were new. */
export function linkRfps(tx: Tx, conversation_id: string, parts: readonly unknown[], context: Record<string, unknown> | null | undefined, at: string): number {
  const ids = rfpsIn(parts, context);
  if (!ids.length) return 0;
  const real = tx
    .select({ id: rfp_opportunities.rfp_id })
    .from(rfp_opportunities)
    .where(and(inArray(rfp_opportunities.rfp_id, ids), notExists(tx.select({ one: sql`1` }).from(practice_rfps).where(eq(practice_rfps.rfp_id, rfp_opportunities.rfp_id)))))
    .all()
    .map((r) => r.id);
  if (!real.length) return 0;
  return tx
    .insert(ask_conversation_rfps)
    .values(real.map((rfp_id) => ({ conversation_id, rfp_id, first_at: at })))
    .onConflictDoNothing()
    .run().changes;
}
