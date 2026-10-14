import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { startStep } from "@/lib/chain/steps";
import { GATE_FINAL_DISPOSITION, MANDATORY_LEVEL } from "@/lib/domain/enums";
import { requirement_gates } from "@/lib/domain/schema";
import { attachLibraryDocument, clearArtifact, markArtifactProvided } from "@/lib/library/artifacts";
import { attachKeyPersonnel } from "@/lib/library/key-personnel";
import { addRequiredArtifact, addRequirement, changeRequirementKinds, editRequirement, joinWithNext, KINDS, removeRequiredArtifact, removeRequirement } from "./edit";
import { GATE_DISPOSITION_OPTIONS } from "./gate-choices";
import { GATE_BATCH_PREFIX, decideGate, type GateFinalDisposition } from "./gates";
import { confirmList } from "./list-confirm";
import { confirmWords } from "./text-check";
import * as P from "./requirement-previews";

/**
 * Requirements, defined once (WO-ask step 2, S2e). The page's buttons serve these through
 * `serverAction` in `app/rfps/[rfp_id]/requirements/actions.ts`, and Today's gate form through the
 * same lines; Ask and outside agents run the same definitions. Each refuses a closed RFP before it
 * runs. A gate's disposition and a form marked provided outside the library are a person's claims
 * (rule 12, fork 2), so they are confirm-class; recording the suggested passes together is a batch
 * of them, on the line.
 */
type Said = { ok: boolean; message: string };

// What each field is, and where its id is found: the words Ask's tools carry (WO-ask step 2).
const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The requirement's id, from the RFP's Requirements page.");
const required_artifact_id = z.string().min(1).describe("The form or exhibit's id, from the RFP's Requirements page on ?filter=artifacts.");
const gate_id = z.string().min(1).describe("The gate's id, from its row's gate on the RFP's Requirements page (?filter=gates lists every gate).");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
/** The RFP's pages and Today, which lists the questions and gates waiting on someone. */
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

/** A requirement's words and fields, as the Add and Correct forms send them. */
const fields = {
  text: z.string().describe("The requirement's words, or a heading's own words."),
  label: z.string().nullish().describe("Its number as the RFP gives it (\"3.2.1\"), or null for none."),
  mandatory_level: z.string().describe(`How required it is: one of ${MANDATORY_LEVEL.join(", ")}.`),
  kind: z.string().describe(`One of ${KINDS.join(", ")}.`),
  heading_level: z.number().int().nullish().describe("The heading's level, 1 to 4, when kind is heading, or null for any other kind."),
};

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a run starts. */
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

export const REQUIREMENT_ACTIONS = {
  /** The only UI path to a final disposition. A person and a rationale, every time. */
  gate_record: defineAction({
    name: "gate_record",
    title: "Record a gate's disposition",
    describe: "Records a person's disposition on one gate requirement, with their rationale.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, gate_id, final_disposition: z.string(), notes: z.string() }),
    // WO-ask step 3 (2b): the disposition and its rationale are the person's, on Ask's card drawn as the page's gate form.
    person: [
      { name: "final_disposition", label: "Disposition", kind: "choice", required: true, options: GATE_DISPOSITION_OPTIONS },
      { name: "notes", label: "Rationale", required: true },
    ],
    form: "gate",
    preview: (i, { db }) => P.gatePreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      if (!GATE_FINAL_DISPOSITION.includes(i.final_disposition as GateFinalDisposition)) return { ok: false, message: "Pick a disposition." };
      // package.md: the rationale is required (rule 12 acts carry a reason). decideGate itself still accepts none.
      if (!i.notes.trim()) return { ok: false, message: "Say what settled it. The rationale stays on the record with your name." };
      const gate = db.select({ rfp_id: requirement_gates.rfp_id }).from(requirement_gates).where(eq(requirement_gates.gate_id, i.gate_id)).get();
      if (!gate || gate.rfp_id !== i.rfp_id) return { ok: false, message: "That gate is gone. Reload and try again." };
      const result = decideGate(db, { gate_id: i.gate_id, final_disposition: i.final_disposition as GateFinalDisposition, decided_by: principal.actor_id, notes: i.notes });
      if (!result.ok) return { ok: false, message: result.error ?? "Could not record that disposition." };
      return { ok: true, message: "Disposition recorded." };
    },
  }),

  /**
   * Accept the system's pass suggestion for several gates at once, with one rationale the person
   * wrote for all of them. Each gate is still decided through `decideGate`, so each gets its own
   * disposition and its own event under the person's name. Only gates the system suggested as pass
   * qualify: anything else needs its own reason.
   */
  gate_record_passes: defineAction({
    name: "gate_record_passes",
    title: "Record the suggested passes",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, gate_ids: z.array(z.string()), notes: z.string() }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const gate_ids = [...new Set(i.gate_ids.filter(Boolean))];
      if (gate_ids.length === 0) return { ok: false, message: "Pick at least one gate." };
      if (!i.notes.trim()) return { ok: false, message: "Say what settled them. The rationale stays on every gate with your name." };
      const rows = db.select().from(requirement_gates).where(inArray(requirement_gates.gate_id, gate_ids)).all();
      if (rows.length !== gate_ids.length || rows.some((g) => g.rfp_id !== i.rfp_id)) return { ok: false, message: "One of those gates is gone. Reload and try again." };
      if (rows.some((g) => g.system_classification !== "pass_candidate")) return { ok: false, message: "Only gates suggested as pass can be recorded together. Decide the others one at a time." };
      if (rows.some((g) => g.final_disposition !== "unresolved")) return { ok: false, message: "Someone already decided one of those gates. Reload and try again." };
      let recorded = 0;
      const correlation_id = `${GATE_BATCH_PREFIX}${i.rfp_id}-${Date.now()}`;
      for (const gate_id of gate_ids) {
        const result = decideGate(db, { gate_id, final_disposition: "pass", decided_by: principal.actor_id, notes: i.notes, correlation_id });
        if (!result.ok) return { ok: false, message: `${recorded} recorded, then: ${result.error ?? "a disposition failed."}` };
        recorded += 1;
      }
      return { ok: true, message: `${recorded} ${recorded === 1 ? "gate" : "gates"} recorded as pass.` };
    },
  }),

  /** D-021: the library's current file for a required form. Refuses expired or replaced files. */
  artifact_attach_file: defineAction({
    name: "artifact_attach_file",
    title: "Attach a library file to a form",
    describe: "Marks a required form or exhibit provided by the library's current file for it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id, content_item_id: z.string().min(1).describe("The library file's id, from the form's line on Requirements (library_has).") }),
    preview: (i, { db }) => P.attachFilePreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => attachLibraryDocument(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-021: provided some other way (a signed form, a notarized page). The person's word is the record (fork 2: confirm). */
  artifact_mark_provided: defineAction({
    name: "artifact_mark_provided",
    title: "Mark a form provided outside the library",
    describe: "Records a person's word that a required form is provided some other way than a library file.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => P.markProvidedPreview(db, i),
    // The press is the person's word; there is nothing else for them to fill (WO-ask step 3).
    person: [],
    rfp: onRfp,
    run: (i, { db, principal }): Said => markArtifactProvided(db, { ...i, actor_id: principal.actor_id }),
  }),

  artifact_clear: defineAction({
    name: "artifact_clear",
    title: "Clear a form's provided mark",
    describe: "Takes a required form or exhibit back to not provided, with its file or people.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => P.clearPreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => clearArtifact(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-024: the people whose resumes or bios go in, one current file each. */
  artifact_attach_people: defineAction({
    name: "artifact_attach_people",
    title: "Attach key personnel's files",
    describe: "Attaches the current resume or bio of each named person to a form that asks for key personnel.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      required_artifact_id,
      content_item_ids: z.array(z.string().min(1)).min(1).describe("Each person's file id, from the form's line on Requirements (people_files.on_file)."),
    }),
    preview: (i, { db }) => P.attachPeoplePreview(db, i),
    rfp: onRfp,
    run: (i, { db, principal }): Said => attachKeyPersonnel(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** AE-2: a question extraction missed, added by a person. */
  requirement_add: defineAction({
    name: "requirement_add",
    title: "Add a requirement",
    describe: "Adds a requirement or heading the reading missed, under a given row or where its number falls.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, ...fields, after: z.string().nullish().describe("The id of the row to add it under, from the RFP's Requirements page, or null to place it by its number or at the end.") }),
    preview: (i, { db }) => P.addPreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => addRequirement(db, { ...i, actor_id: principal.actor_id, after: i.after ?? null }),
  }),

  /** AE-2: a question extraction got wrong, corrected in place. A re-run keeps the correction. */
  requirement_edit: defineAction({
    name: "requirement_edit",
    title: "Correct a requirement",
    describe: "Changes a requirement's words, number, how required it is or its kind.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, ...fields }),
    preview: (i, { db }) => P.editPreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => editRequirement(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** Several requirements' kind at once (WR Berkley, 6 Oct). */
  requirement_set_kinds: defineAction({
    name: "requirement_set_kinds",
    title: "Mark requirements as one kind",
    describe: "Marks several requirements as one kind at once; a question with a draft or an expert question stays a question.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page."),
      kind: fields.kind,
      heading_level: fields.heading_level,
    }),
    preview: (i, { db }) => P.kindsPreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => changeRequirementKinds(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * A5-05: "Read the RFP again", on Files and Requirements. The files, fields, requirements and forms
   * are read again with the current reader, keeping what a person confirmed (requirements as D-168).
   * D-182: charged to the person who starts it (S2e, fork 5).
   */
  rfp_read_again: defineAction({
    name: "rfp_read_again",
    title: "Read the RFP again",
    describe: "Reads the RFP's files, fields, requirements and forms again in a background run, keeping what people worked on.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.rereadPreview(db, i),
    lasting: "Reading again runs a model, charged to you, and requirements nobody worked on are replaced by what the reader finds now.",
    rfp: onRfp,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance");
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "reread", { after: "person", actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * Read this file, on a file's row on Files: the read its type calls for, for that file alone. An addendum
   * is read for the buyer's answers and new questions; a file read for requirements, for requirements,
   * replacing only the untouched rows that came only from it (reread.ts). Charged to the person who starts it.
   */
  rfp_read_file: defineAction({
    name: "rfp_read_file",
    title: "Read this file again",
    describe: "Reads one file again in a background run, as its type calls for, and replaces only the untouched requirements that came only from it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, package_item_id: z.string().min(1).describe("The file's id, from the RFP's Files page.") }),
    preview: (i, { db }) => P.readFilePreview(db, i),
    lasting: "Reading the file runs a model, charged to you, and requirements from that file nobody worked on are replaced by what the reader finds now.",
    rfp: onRfp,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance");
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "reread", { after: "person", actor_id: principal.actor_id, file: i.package_item_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * Parsing step 3 (D-196): a person's word that one file's requirements list matches the RFP, read
   * beside its pages. A person's claim (rule 12), so confirm-class with no card: Ask names who does it
   * and where, and never confirms. Refused while the file isn't read whole or the two reads differ on a row.
   */
  rfp_requirements_confirm: defineAction({
    name: "rfp_requirements_confirm",
    title: "Confirm the requirements list",
    describe: "Records that a person checked one file's requirements list against the RFP and it is right, under their name.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, package_item_id: z.string().min(1).describe("The file's id, from the RFP's Requirements page.") }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }) => confirmList(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * Parsing step 4: a person's word that a row's words match the scanned page they were read from. A person's claim
   * (rule 12), so confirm-class with no card: Ask names who does it and where, and never confirms. The screen holds it
   * for Undo, so taking it back writes nothing; its event counts only when a person pressed it.
   */
  requirement_words_confirm: defineAction({
    name: "requirement_words_confirm",
    title: "Confirm a scanned row's words",
    describe: "Records that a person checked the words of rows read from a scanned page against the page and they match, under their name.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page.") }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => confirmWords(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** AE-2: a soft remove, refused while a draft, an expert question or a gate depends on it. */
  requirement_remove: defineAction({
    name: "requirement_remove",
    title: "Remove a requirement",
    describe: "Takes a requirement off the list, which works only while no draft, expert question or gate depends on it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id }),
    preview: (i, { db }) => P.removePreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => removeRequirement(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-174: one question the extraction split in two, joined back into the row above. */
  requirement_join_next: defineAction({
    name: "requirement_join_next",
    title: "Join with the next requirement",
    describe: "Puts the next requirement's words on the end of this one and takes the next one off the list.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, next_id: z.string().min(1).describe("The id of the row just below it, from the RFP's Requirements page.") }),
    preview: (i, { db }) => P.joinPreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => joinWithNext(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** AE-2: a form or attachment the instructions name that extraction missed. */
  artifact_add: defineAction({
    name: "artifact_add",
    title: "Add a form or exhibit",
    describe: "Adds a required form or exhibit the reading missed, by its name.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, name: z.string().describe("The form or exhibit's name, as the RFP gives it.") }),
    preview: (i, { db }) => P.formAddPreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => addRequiredArtifact(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** AE-2: one the RFP doesn't ask for after all. Refused while it's marked provided. */
  artifact_remove: defineAction({
    name: "artifact_remove",
    title: "Take a form off the list",
    describe: "Takes a required form or exhibit off the list, which works only while it isn't marked provided.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => P.formRemovePreview(db, i),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => removeRequiredArtifact(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-069: reads the library against every question, in the background. Jev only; nothing is drafted. */
  requirement_read_coverage: defineAction({
    name: "requirement_read_coverage",
    title: "Check library coverage",
    describe: "Reads how well the library answers each of the RFP's questions, in a background run, and keeps the read.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.coveragePreview(db, i),
    lasting: "The read replaces the RFP's last library read, and each question it reads counts toward the day's library reads.",
    rfp: onRfp,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      // Jev's reads have their own daily count, apart from anyone's week, so nothing is checked against the allowance first.
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "coverage", { actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),
};
