import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { appendEvent } from "@/lib/actions/events";
import { digest, quoted } from "@/lib/actions/preview";
import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { requirements } from "@/lib/domain/schema";
import { rowNamer } from "@/lib/extract/row-name";
import { checkboxOptions } from "./checkbox-options";

/**
 * D-333. Which boxes of a Checkbox question TSI marks. The marked boxes go to the buyer, so Ask offers
 * this on a confirm card the writer presses; AI never marks a box. Marking a box passes no gate and
 * writes no answer words.
 */
type Said = { ok: boolean; message: string };
type Requirement = typeof requirements.$inferSelect;

const listed = (options: readonly string[]) => (options.length ? options.map(quoted).join(", ") : "no box");

function question(db: Db, rfp_id: string, requirement_id: string): Requirement | { refusal: string } {
  const named = rowNamer(db, rfp_id);
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, requirement_id), eq(requirements.rfp_id, rfp_id))).get();
  if (!r || r.kind !== "question") return { refusal: "That question is gone. Reload and try again." };
  if (r.response_type !== "checkbox") return { refusal: `${named(r)}'s Answer type is not Checkbox. Set it on Requirements first.` };
  return r;
}

/**
 * The options to save, in the question's order and its spelling, or the refusal that names a box the words
 * don't have. A mark already saved whose box has left the words may stay, after the rest, until a person
 * leaves it out.
 */
function wanted(r: Requirement, options: readonly string[], name: string): string[] | { refusal: string } {
  const all = checkboxOptions(r.requirement_text);
  const want = new Set(options.map((o) => o.trim().toLowerCase()));
  const kept = (r.options_chosen ?? []).filter((c) => want.has(c.toLowerCase()) && !all.some((a) => a.toLowerCase() === c.toLowerCase()));
  const missing = options.filter((o) => ![...all, ...kept].some((a) => a.toLowerCase() === o.trim().toLowerCase()));
  if (missing.length) return { refusal: all.length ? `${name} has no box for ${listed(missing)}. Its boxes are ${listed(all)}.` : `${name}'s words have no boxes to mark. Write the answer in words instead.` };
  return [...all.filter((a) => want.has(a.toLowerCase())), ...kept];
}

const same = (a: readonly string[] | null, b: readonly string[]) => (a ?? []).length === b.length && (a ?? []).every((x, i) => x === b[i]);

/** A person's word on which boxes TSI marks: the whole set, so a press, its Undo and Ask's card are one act. */
export function markOptions(db: Db, principal: Principal, input: { rfp_id: string; requirement_id: string; options: string[] }): Said {
  const named = rowNamer(db, input.rfp_id);
  const r = question(db, input.rfp_id, input.requirement_id);
  if ("refusal" in r) return { ok: false, message: r.refusal };
  const next = wanted(r, input.options, named(r));
  if ("refusal" in next) return { ok: false, message: next.refusal };
  if (same(r.options_chosen, next)) return { ok: true, message: `${named(r)} already marks ${listed(next)}.` };
  db.transaction((tx) => {
    tx.update(requirements).set({ options_chosen: next.length ? next : null }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    appendEvent(tx, principal, {
      rfp_id: input.rfp_id,
      event_type: "requirement.options_chosen_set",
      previous_state: r.options_chosen?.join(", ") || null,
      new_state: next.join(", ") || null,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { label: r.source_label, before: r.options_chosen ?? [], after: next },
    });
  });
  return { ok: true, message: next.length ? `${named(r)} marks ${listed(next)}.` : `${named(r)} marks no box.` };
}

function markPreview(db: Db, i: { rfp_id: string; requirement_id: string; options: string[] }): ActionPreview | ActionRefusal {
  const named = rowNamer(db, i.rfp_id);
  const r = question(db, i.rfp_id, i.requirement_id);
  if ("refusal" in r) return refuse("invalid_input", r.refusal);
  const next = wanted(r, i.options, named(r));
  if ("refusal" in next) return refuse("invalid_input", next.refusal);
  if (same(r.options_chosen, next)) return refuse("invalid_input", `${named(r)} already marks ${listed(next)}.`);
  return {
    says: next.length ? `Mark ${listed(next)} on ${named(r)}; the response the buyer receives shows ${next.length === 1 ? "that box" : "those boxes"} marked` : `Unmark every box on ${named(r)}`,
    shows: { requirement: named(r), before: r.options_chosen ?? [], after: next },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.options_chosen, r.requirement_text, r.response_type) },
  };
}

export const CHECKBOX_ACTIONS = {
  answer_choose_option: defineAction({
    name: "answer_choose_option",
    title: "Mark a question's boxes",
    describe: "Records which boxes TSI marks on a question whose Answer type is Checkbox, named by each option's words, so the response prints those boxes marked.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id."),
      requirement_id: z.string().min(1).describe("The question's id, from the RFP's requirements or Document page."),
      options: z.array(z.string().trim().min(1)).describe("Every option TSI marks, by its words as the question's boxes show them (get_answer lists them); an empty list unmarks every box. Only the person names which."),
    }),
    // The press alone is the person's word on what the buyer reads.
    person: [],
    preview: (i, { db }) => markPreview(db, i),
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting`, `/rfps/${i.rfp_id}/drafting/document`],
    run: (i, { db, principal }): Said => markOptions(db, principal, i),
  }),
};
