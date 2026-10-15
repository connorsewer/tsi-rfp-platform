import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { isActionRefusal, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { addTable, keptTable, removeTable, tableToKeep } from "./kept";

/**
 * D-217: keeping one of Ask's tables on the person's Insights, and taking one off, defined once.
 * The table's own button and Insights' Remove reach these through `/api/insights/tables` (a viewer,
 * who has no acts, through the same functions); Ask runs the same definitions, and Undo this turn
 * takes them back (`./kept-undo`). Each is the person's own: nobody else's table is read or changed.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const insights = () => ["/insights"];
const ID = z.string().min(1).max(200);

export const INSIGHT_ACTIONS = {
  insights_keep_table: defineAction({
    name: "insights_keep_table",
    title: "Keep a table on Insights",
    describe: "Keeps a table ask_show drew on the person's own Insights, named by the keep in its result, filled again from its page each time they open it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      call: ID.describe("The keep ask_show's result gave for the table."),
      turn_id: ID.nullish().describe("Null means the table's turn is found from its keep."),
    }),
    refresh: insights,
    preview: async (i, { db, principal }): Promise<Preview> => {
      const table = await tableToKeep(db, principal, i);
      if (isActionRefusal(table)) return table;
      return { says: `Keep ${table.title} on your Insights`, versions: { [`insight_tables:${principal.actor_id}`]: digest(table.kept) } };
    },
    run: async (i, { db, principal }): Promise<Said | ActionRefusal> => {
      const kept = await addTable(db, principal, i);
      if (isActionRefusal(kept)) return kept;
      if (kept.already) return refusal("insight_kept", { title: kept.title });
      return { ok: true, message: `${kept.title} is on your Insights, under Mine.` };
    },
  }),

  insights_remove_table: defineAction({
    name: "insights_remove_table",
    title: "Take a table off Insights",
    describe: "Takes one of the person's own kept tables off their Insights, by its id on /insights?view=mine.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ table_id: ID.describe("The table's id, from /insights?view=mine.") }),
    refresh: insights,
    preview: (i, { db, principal }): Preview => {
      const row = keptTable(db, principal, i.table_id);
      if (!row) return refusal("insight_missing");
      return { says: `Take ${row.title} off your Insights`, versions: { [`insight_tables:${row.table_id}`]: digest(row.title) } };
    },
    run: (i, { db, principal }): Said | ActionRefusal => {
      const gone = removeTable(db, principal, i.table_id);
      return isActionRefusal(gone) ? gone : { ok: true, message: `${gone.title} is off your Insights.` };
    },
  }),
};
