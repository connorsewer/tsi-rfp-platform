import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { closedRefusal } from "@/lib/draft/draft";
import { count } from "@/lib/format/count";
import { REMOVED_STATUS } from "./outline";
import { checkedRows, setChecked } from "./checked";

/** D-523: tick or untick rows on the Plan page, one row or the rows picked, for people and Ask. Undo puts each tick back. */

const input = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  requirement_ids: z.array(z.string().min(1)).min(1).describe("Each row's id, from the RFP's Requirements page (rows[].id)."),
  checked: z.boolean().describe("True to tick the rows as worked through, false to take the tick off."),
});

type Input = z.infer<typeof input>;

function rowsOf(db: Db, i: Input) {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, i.rfp_id), inArray(requirements.requirement_id, i.requirement_ids)))
    .all()
    .filter((r) => r.status !== REMOVED_STATUS);
}

const label = (r: { source_label: string | null; ordinal: number }) => r.source_label ?? `#${r.ordinal + 1}`;

export const CHECKED_ACTIONS = {
  requirement_check: defineAction({
    name: "requirement_check",
    title: "Tick rows on the list",
    describe: "Ticks rows on Requirements as worked through, or takes the tick off, and a ticked row stays on the list.",
    // A tick is a person's word that they read the row against the RFP, and Read again keeps a ticked row, so Ask
    // only offers it on a card the person presses; an outside agent never runs it (D-523, Code review).
    class: "confirm",
    who: "writer",
    undo: "reversed",
    input,
    person: [],
    preview: (i, { db }) => {
      const closed = closedRefusal(db, i.rfp_id, "changed");
      if (closed) return refuse("invalid_input", closed);
      const rows = rowsOf(db, i);
      if (rows.length !== new Set(i.requirement_ids).size) return refuse("invalid_input", "Those rows are not on this RFP's list. Read the Requirements page again for their ids.");
      const ticked = checkedRows(db, i.rfp_id);
      const changing = rows.filter((r) => ticked.has(r.requirement_id) !== i.checked);
      if (!changing.length) return refuse("invalid_input", i.checked ? "Those rows are already checked." : "Those rows are not checked.");
      const what = changing.length === 1 ? label(changing[0]) : count(changing.length, "row");
      return {
        says: i.checked ? `Check ${what}` : `Take the check off ${what}`,
        shows: { rows: changing.length, already: rows.length - changing.length },
        versions: { [`checked:${i.rfp_id}`]: digest(changing.map((r) => [r.requirement_id, ticked.has(r.requirement_id)])) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/requirements`],
    run: (i, { db, principal }) => {
      const changed = db.transaction((tx) => {
        const t = txDb(tx);
        const ticked = checkedRows(t, i.rfp_id);
        const changing = rowsOf(t, i).filter((r) => ticked.has(r.requirement_id) !== i.checked);
        for (const r of changing) setChecked(t, principal, r, i.checked);
        return changing.length;
      });
      if (!changed) return { ok: false, message: i.checked ? "Those rows are already checked." : "Those rows are not checked." };
      const what = count(changed, "row");
      return { ok: true, message: i.checked ? `Checked ${what}.` : `Took the check off ${what}.` };
    },
  }),
};
