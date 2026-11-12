import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { departments, people, requirements } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { closedRefusal } from "@/lib/draft/draft";
import { count } from "@/lib/format/count";
import { expertState, setExpert, type ExpertState } from "./expert-undo";
import { OWNABLE_KINDS } from "./ownable";

/**
 * D-509. A row's expert, as a person chooses it on Triage: a person, a department, or no expert (the RFP's writer
 * drafts it). One act for one row or the rows picked, for people and Ask. Choosing Signet's suggestion stores it.
 * Each row's change is one event, before and after, so Undo this turn and the page's Undo put each row back.
 */

const rfp_id = z.string().min(1).describe("The RFP's id.");

const input = z
  .object({
    rfp_id,
    requirement_ids: z.array(z.string().min(1)).min(1).describe("Each question's or instruction's id, from the RFP's Requirements page (rows[].id)."),
    person_id: z.string().min(1).nullish().describe("The expert's id, from the People list; null for a department or no expert."),
    department_id: z.string().min(1).nullish().describe("The department's id, from the People list's departments; null for a person or no expert."),
    none: z.boolean().nullish().describe("True for no expert: the RFP's writer drafts it with no one asked. Null for a person or a department."),
  })
  .refine((i) => [i.person_id, i.department_id, i.none].filter(Boolean).length === 1, { error: "Choose one: a person, a department, or no expert." });

type Input = z.infer<typeof input>;

const targetOf = (i: Input): Exclude<ExpertState, null> => (i.person_id ? `person:${i.person_id}` : i.department_id ? `department:${i.department_id}` : "none");

function rowsOf(db: Db, i: Input) {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, i.rfp_id), inArray(requirements.requirement_id, i.requirement_ids)))
    .all()
    .filter((r) => OWNABLE_KINDS.includes(r.kind));
}

/** "Neil Carter", "the Legal department", "no expert", or why the choice cannot be used. */
function targetWords(db: Db, i: Input): { words: string } | { refusal: string } {
  if (i.person_id) {
    const p = db.select({ name: people.name }).from(people).where(eq(people.person_id, i.person_id)).get();
    return p ? { words: p.name } : { refusal: "Choose someone on People." };
  }
  if (i.department_id) {
    const d = db.select({ name: departments.name }).from(departments).where(and(eq(departments.department_id, i.department_id), isNull(departments.archived_at))).get();
    return d ? { words: `the ${d.name} department` } : { refusal: "Choose a department on People." };
  }
  return { words: "no expert" };
}

const label = (r: { source_label: string | null; ordinal: number }) => r.source_label ?? `#${r.ordinal + 1}`;

export const EXPERT_ACTIONS = {
  requirement_expert_set: defineAction({
    name: "requirement_expert_set",
    title: "Choose the expert for requirements",
    describe: "Names the expert, a person or a department, for questions and instructions on Requirements, or says they need no expert.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input,
    preview: (i, { db }) => {
      const closed = closedRefusal(db, i.rfp_id, "changed");
      if (closed) return refuse("invalid_input", closed);
      const rows = rowsOf(db, i);
      if (rows.length !== new Set(i.requirement_ids).size) return refuse("invalid_input", "Only questions and instructions on this RFP take an expert. Read the Requirements page again for their ids.");
      const to = targetWords(db, i);
      if ("refusal" in to) return refuse("invalid_input", to.refusal);
      const target = targetOf(i);
      const changing = rows.filter((r) => expertState(r) !== target);
      if (!changing.length) return refuse("invalid_input", rows.length === 1 ? `${label(rows[0])} already has ${to.words}.` : "Those rows already have that expert.");
      const what = changing.length === 1 ? label(changing[0]) : count(changing.length, "requirement");
      return {
        says: target === "none" ? `Say ${what} needs no expert; the writer drafts it` : `Make ${to.words} the expert for ${what}`,
        shows: { expert: to.words, requirements: changing.length, already: rows.length - changing.length },
        versions: { [`experts:${i.rfp_id}`]: digest(changing.map((r) => [r.requirement_id, expertState(r)])) },
      };
    },
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today"],
    run: (i, { db, principal }) => {
      const to = targetWords(db, i);
      if ("refusal" in to) return { ok: false, message: to.refusal };
      const target = targetOf(i);
      const at = new Date().toISOString();
      const changed = db.transaction((tx) => {
        const t = txDb(tx);
        const changing = rowsOf(t, i).filter((r) => expertState(r) !== target);
        for (const r of changing) setExpert(t, principal, r, target, at);
        return changing.length;
      });
      if (!changed) return { ok: false, message: "Those rows already have that expert." };
      const what = changed === 1 && i.requirement_ids.length === 1 ? "this requirement" : count(changed, "requirement");
      return { ok: true, message: target === "none" ? `No expert for ${what}. The writer drafts ${changed === 1 ? "it" : "them"}.` : `${to.words[0].toUpperCase()}${to.words.slice(1)} is now the expert for ${what}.` };
    },
  }),
};
