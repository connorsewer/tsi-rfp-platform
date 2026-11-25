import { eq } from "drizzle-orm";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { rfp_opportunities } from "@/lib/domain/schema";
import { txDb, type Tx } from "@/lib/domain/tx";
import { undoesItsOwnClose } from "@/lib/rfp/close-undo";
import { isClosed } from "@/lib/rfp/lifecycle";
import type { Reversing } from "./reverse";
import { reverserOf } from "./reversers";

/**
 * The one way recorded changes come back (D-506). Ask's Undo this turn and Take back this run both
 * hand it a list of changes, newest first, each change the events one act wrote on one record. Each
 * change comes back whole, its events under one savepoint, or not at all. A change on an RFP closed
 * since stays, apart from the hand close itself (D-568). A change whose reverser says it stays `alone` stays by itself; any other change that
 * stays stops the stack there, so nothing older is reversed under a newer change, unless the caller
 * says its changes never build on each other (`independent`: the drafts of one run).
 */

/** One change left in place, and why, in the app's words. */
export interface Kept {
  what: string;
  why: string;
}

/** What a stack of reverses did: the changes taken back, newest first, the ones that stay, and the pages to refresh. */
export interface Reversed {
  reversed: string[];
  kept: Kept[];
  /** The change that stopped the stack, when one did. */
  stop: Kept | null;
  /** Changes left because the stack stopped at a newer one. */
  older: number;
  refresh: string[];
}

/** One change: the events one act wrote on one record share its correlation id and the record. */
export const changeOf = (e: Pick<WorkflowEventRow, "correlation_id" | "related_object_id">) => `${e.correlation_id}|${e.related_object_id ?? ""}`;

/** Why nothing on a closed RFP comes back. */
export const CLOSED = "The RFP is closed now, so nothing on it changes.";

/** A reverse that can't run: the savepoint rolls back whatever the change's other events did. `alone`: the stack goes on past it. */
class Stays extends Error {
  constructor(
    readonly why: string,
    readonly alone = false,
  ) {
    super(why);
  }
}

/** Reverses a stack of changes inside the caller's transaction; each change gets a savepoint of its own. */
export function reverseChanges(
  tx: Tx,
  changes: Iterable<readonly WorkflowEventRow[]>,
  by: Reversing,
  opts: { what: (events: readonly WorkflowEventRow[]) => string; independent?: boolean },
): Reversed {
  const t = txDb(tx);
  const reversed: string[] = [];
  const kept: Kept[] = [];
  const refresh = new Set<string>();
  let stop: Kept | null = null;
  let older = 0;

  for (const events of changes) {
    const what = opts.what(events);
    const rfp_id = events[0]?.rfp_id;
    if (stop) {
      kept.push({ what, why: "Undo stopped at a newer change, so this one stays too." });
      older++;
      continue;
    }
    try {
      const state = rfp_id ? t.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.s : null;
      // D-568: the one change on a closed RFP that comes back is the hand close that closed it.
      if (isClosed(state) && !undoesItsOwnClose(t, events, state)) throw new Stays(CLOSED);
      tx.transaction((sp) => {
        for (const e of events) {
          const done = reverserOf(e)!(txDb(sp), e, by);
          if (!done.ok) throw new Stays(done.why, done.alone);
        }
      });
      reversed.push(what);
      if (rfp_id) refresh.add(`/rfps/${rfp_id}`);
    } catch (err) {
      if (!(err instanceof Stays)) throw err;
      if (err.alone || opts.independent) {
        kept.push({ what, why: err.why });
        continue;
      }
      stop = { what, why: err.why };
      kept.push(stop);
    }
  }
  return { reversed, kept, stop, older, refresh: [...refresh] };
}
