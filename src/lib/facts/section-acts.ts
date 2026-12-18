import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { count } from "@/lib/format/count";
import { addRefusal, addSection, cleanName, factSections, NAME_MAX, PLACE_MAX, placeFacts, placePlan, removeSection, renameRefusal, renameSection, reorderRefusal, reorderSection, sectionNamed, undoSectionBatch } from "./sections";

/**
 * D-637. The acts on Library › Facts's sections, defined once: the page serves them through `serverAction`, Ask and
 * MCP take them as tools. Anyone who edits takes them (D-536). A section is named by its name, as it reads on the
 * page, so a caller needs no id. Each is undone by its reverser (`./sections`), on the page's toast or Undo this turn.
 */

type Said = { ok: boolean; message: string; batch?: string };
type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);

const everywhere = () => ["/content/facts"];
const section = z.string().min(1).describe("The section's name, as Library › Facts shows it (case does not matter).");

/** Every section's name and order, the version an act on sections reads. */
const sectionsVersion = (db: Db) => ({ fact_sections: digest(factSections(db).map((s) => `${s.section_id}:${s.name}:${s.position}`)) });
const done = (r: { ok: boolean; message: string }, batch: string): Said => (r.ok ? { ...r, batch } : r);

function placePreview(db: Db, i: { fact_ids: string[]; section: string | null }): Preview {
  const plan = placePlan(db, i);
  if ("refused" in plan) return nope(plan.refused!);
  const what = plan.moves.length === 1 ? `“${plan.moves[0].label}”` : count(plan.moves.length, "fact");
  return {
    says: plan.to ? `Move ${what} to the section ${plan.to.name}` : `Take ${what} out of ${plan.moves.length === 1 ? "its section" : "their sections"}, under Other facts`,
    shows: { section: plan.to?.name ?? null, facts: plan.moves.map((m) => m.label) },
    versions: { ...sectionsVersion(db), fact_section_facts: digest(plan.moves.map((m) => `${m.fact_id}:${m.from}`)) },
  };
}

export const FACT_SECTION_ACTIONS = {
  fact_section_add: defineAction({
    name: "fact_section_add",
    title: "Add a fact section",
    describe: "Adds a section on Library › Facts, a heading the team puts facts under (such as Headcount), after the last one.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ name: z.string().min(1).max(NAME_MAX).describe("The section's name.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const why = addRefusal(db, i);
      return why ? nope(why) : { says: `Add the section ${cleanName(i.name)} on Facts`, shows: { name: cleanName(i.name) }, versions: sectionsVersion(db) };
    },
    run: (i, { db, principal }): Said => done(addSection(db, principal, i), principal.correlation_id),
  }),

  fact_section_rename: defineAction({
    name: "fact_section_rename",
    title: "Rename a fact section",
    describe: "Gives a section on Library › Facts a new name; its facts stay in it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ section, name: z.string().min(1).max(NAME_MAX).describe("The new name.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const why = renameRefusal(db, i);
      return why ? nope(why) : { says: `Rename the section ${sectionNamed(db, i.section)!.name} to ${cleanName(i.name)}`, shows: { before: sectionNamed(db, i.section)!.name, after: cleanName(i.name) }, versions: sectionsVersion(db) };
    },
    run: (i, { db, principal }): Said => done(renameSection(db, principal, i), principal.correlation_id),
  }),

  fact_section_reorder: defineAction({
    name: "fact_section_reorder",
    title: "Move a fact section up or down",
    describe: "Puts a section on Library › Facts in a new place in the order of sections; 1 is first, under Certifications.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ section, position: z.number().int().min(1).describe("The section's new place, 1 for first.") }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const why = reorderRefusal(db, i);
      return why ? nope(why) : { says: `Put the section ${sectionNamed(db, i.section)!.name} in place ${i.position} of ${factSections(db).length}`, shows: { section: sectionNamed(db, i.section)!.name, position: i.position }, versions: sectionsVersion(db) };
    },
    run: (i, { db, principal }): Said => done(reorderSection(db, principal, i), principal.correlation_id),
  }),

  fact_section_remove: defineAction({
    name: "fact_section_remove",
    title: "Remove a fact section",
    describe: "Removes a section on Library › Facts and puts its facts under Other facts; no fact is deleted.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ section }),
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const s = factSections(db).find((x) => x.section_id === sectionNamed(db, i.section)?.section_id);
      if (!s) return nope(`There is no section named “${cleanName(i.section)}”.`);
      return { says: s.fact_ids.length ? `Remove the section ${s.name}; its ${count(s.fact_ids.length, "fact")} go under Other facts` : `Remove the section ${s.name}`, shows: { section: s.name, facts: s.fact_ids.length }, versions: sectionsVersion(db) };
    },
    run: (i, { db, principal }): Said => done(removeSection(db, principal, i), principal.correlation_id),
  }),

  fact_section_place: defineAction({
    name: "fact_section_place",
    title: "Move facts into a section",
    describe: "Puts one or many facts in a section on Library › Facts, or under Other facts with a null section; certifications stay in their own group.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      fact_ids: z.array(z.string().min(1)).min(1).max(PLACE_MAX).describe("The facts' ids, from Facts."),
      section: section.nullable().describe("The section's name, as Library › Facts shows it, or null to put the facts under Other facts."),
    }),
    refresh: everywhere,
    preview: (i, { db }) => placePreview(db, i),
    run: (i, { db, principal }): Said => done(placeFacts(db, principal, i), principal.correlation_id),
  }),

  /** The toast's Undo after any act above, by the batch it returned. Ask's own Undo this turn covers the same. */
  fact_section_undo: defineAction({
    name: "fact_section_undo",
    title: "Undo a change to fact sections",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ batch: z.string().min(1) }),
    refresh: everywhere,
    run: (i, { db, principal }): Said => undoSectionBatch(db, principal, i),
  }),
} as const;
