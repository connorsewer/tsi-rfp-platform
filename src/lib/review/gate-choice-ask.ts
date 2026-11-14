import { inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { requirement_gates, sme_questions } from "@/lib/domain/schema";
import { headingWords } from "@/lib/extract/heading-words";
import { headingPaths, inDocumentOrder } from "@/lib/extract/outline";
import { liveChoiceIds } from "@/lib/extract/live-choices";
import { gatesOfQuestion, type Verdict } from "./gate-verdicts";

/**
 * D-402. On the expert link, a one-choice gate asks the expert which choice is true for TSI. A gate sent by itself shows
 * one list; a section sent "Only confirm we can comply" shows one list for each one-choice gate in it, above the
 * section's one verdict. The list starts with nothing chosen. "We meet this" needs a choice on every list; "We cannot
 * meet this as written" needs none. The choice is the expert's own; Signet never picks one.
 */

export interface ChoiceList {
  /** The kept gate's row: the key the choice is saved under (`sme_questions.gate_choices`). */
  gate_row: string;
  /** The heading the choices sit under, as the RFP words it, or null with none. */
  title: string | null;
  /** Every choice, in document order, in the RFP's own words. */
  choices: Array<{ id: string; text: string }>;
}

/** The one-choice gates a question asks about, each with its choices. Empty for any other question. */
export function choiceLists(db: Db, q: typeof sme_questions.$inferSelect): ChoiceList[] {
  const asked = gatesOfQuestion(db, q.sme_question_id);
  if (!asked?.gate_ids.length) return [];
  const gates = db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, asked.gate_ids)).all().flatMap((g) => {
    const live = liveChoiceIds(db, g);
    return live.length ? [{ ...g, choice_requirement_ids: live }] : [];
  });
  if (!gates.length) return [];
  const all = inDocumentOrder(db, q.rfp_id);
  const paths = headingPaths(all);
  const byId = new Map(all.map((r) => [r.requirement_id, r] as const));
  const order = new Map(all.map((r, i) => [r.requirement_id, i] as const));
  return gates
    .sort((a, b) => (order.get(a.requirement_id) ?? 0) - (order.get(b.requirement_id) ?? 0))
    .map((g) => {
      const heading = paths.get(g.requirement_id)?.at(-1);
      return {
        gate_row: g.requirement_id,
        title: heading ? headingWords(heading) : null,
        choices: g.choice_requirement_ids!.flatMap((id) => {
          const r = byId.get(id);
          return r ? [{ id, text: r.requirement_text }] : [];
        }),
      };
    });
}

/** The words when a "We meet this" lacks a choice, or names one not on the list; null when the choices are complete. */
export function choiceProblem(lists: ChoiceList[], verdict: Verdict | null | undefined, picked: Readonly<Record<string, string>> | null | undefined): string | null {
  if (verdict !== "meets") return null;
  const missing = lists.findIndex((l) => !l.choices.some((c) => c.id === picked?.[l.gate_row]));
  if (missing < 0) return null;
  return lists.length === 1 ? "Choose which one is true for TSI first." : `Choose which one is true for TSI in list ${missing + 1} first.`;
}

/** What is saved with the verdict: the choices on the lists, for a "We meet this"; null otherwise. */
export function keptChoices(lists: ChoiceList[], verdict: Verdict | null | undefined, picked: Readonly<Record<string, string>> | null | undefined): Record<string, string> | null {
  if (verdict !== "meets" || !lists.length || !picked) return null;
  return Object.fromEntries(lists.flatMap((l) => (l.choices.some((c) => c.id === picked[l.gate_row]) ? [[l.gate_row, picked[l.gate_row]!] as const] : [])));
}

/** Whether two saved choice maps say the same. */
export function sameChoices(a: Readonly<Record<string, string>> | null | undefined, b: Readonly<Record<string, string>> | null | undefined): boolean {
  const x = Object.entries(a ?? {}).sort(), y = Object.entries(b ?? {}).sort();
  return x.length === y.length && x.every(([k, v], i) => y[i]![0] === k && y[i]![1] === v);
}
