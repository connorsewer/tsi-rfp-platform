import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { MATRIX_COMPLY } from "@/lib/domain/enums";
import { requirement_links, requirements, rfp_opportunities } from "@/lib/domain/schema";
import { estimatedDraftCostUsd } from "@/lib/draft/batch";
import { named } from "@/lib/extract/requirement-previews";
import { count } from "@/lib/format/count";
import { usdFine } from "@/lib/format/money";
import { clipAtWord } from "@/lib/text/clip";
import { complyHold, complyWords, linkMatrixRow, matrixLinks, onMatrix, printsRow, setMatrixComply, setMatrixPrint, switchMatrix, unlinkMatrixRow } from "./matrix";
import { approveNote, currentNote, editNote } from "./matrix-notes";
import { notesDraftRefusal, notesToDraft, startNotesDraft } from "./matrix-draft";

/**
 * D-298. The compliance matrix's acts. Turning it on, what prints and taking a link off are do acts
 * Undo this turn reverses. Comply and a link are a person's word on what the buyer reads, so Ask
 * offers them on an always-human card. Drafting notes is a background run charged to the presser,
 * with its cost on the card. Approving notes is a line act: no Ask way and no agent key, by design,
 * because AI never approves what goes to the buyer.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The row's id: a question or instruction, from the RFP's compliance matrix (get_compliance_matrix).");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
const matrixPage = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, `/rfps/${i.rfp_id}/drafting/matrix`];
const nope = (message: string) => refuse("invalid_input", message);
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

function row(db: Db, rfp_id: string, id: string) {
  const r = db.select().from(requirements).where(and(eq(requirements.requirement_id, id), eq(requirements.rfp_id, rfp_id))).get();
  return r && onMatrix(r) ? r : undefined;
}

const GONE = "That row is gone, or is not a question or instruction. Reload the matrix and try again.";

function switchPreview(db: Db, i: { rfp_id: string; on: boolean; after_requirement_id?: string | null }): Preview {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, i.rfp_id)).get();
  if (!rfp) return nope("That RFP is gone.");
  const after = i.after_requirement_id === undefined ? rfp.matrix_after_requirement_id : i.after_requirement_id;
  const heading = after ? db.select().from(requirements).where(eq(requirements.requirement_id, after)).get() : undefined;
  if (after && (!heading || heading.rfp_id !== i.rfp_id || heading.kind !== "heading")) return nope("Choose a heading from this RFP for the matrix to follow.");
  if (rfp.matrix_on === i.on && (rfp.matrix_after_requirement_id ?? null) === (after ?? null)) return nope(i.on ? "The response already carries the matrix there." : "The response carries no matrix.");
  const where = heading ? ` after ${quoted(clipAtWord(heading.requirement_text, 60))}` : " at the end";
  return {
    says: i.on ? `Put a compliance matrix in the response${where}` : "Take the compliance matrix out of the response; every tick, Comply and link stays",
    shows: { on: i.on, after: heading?.requirement_text ?? null },
    versions: { [`rfp_opportunities:${i.rfp_id}`]: digest(rfp.matrix_on, rfp.matrix_after_requirement_id) },
  };
}

function printPreview(db: Db, i: { rfp_id: string; requirement_id: string; print: boolean }): Preview {
  const r = row(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(GONE);
  if (printsRow(r) === i.print && r.matrix_print !== null) return nope(`${named(r)} is already ${i.print ? "in" : "left out of"} the matrix.`);
  return {
    says: i.print ? `Include ${named(r)} in the compliance matrix` : `Leave ${named(r)} out of the compliance matrix`,
    shows: { requirement: named(r), before: printsRow(r), after: i.print },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.matrix_print, r.kind, r.mandatory_level) },
  };
}

function complyPreview(db: Db, i: { rfp_id: string; requirement_id: string; comply: string | null }): Preview {
  const r = row(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(GONE);
  const comply = (i.comply ?? null) as (typeof MATRIX_COMPLY)[number] | null;
  if (comply === "yes") {
    const hold = complyHold(db, r.requirement_id).yes;
    if (hold) return nope(`${named(r)}: ${hold}`);
  }
  if (r.matrix_comply === comply) return nope(`${named(r)} already says ${complyWords(comply)}.`);
  return {
    says: comply ? `Comply on ${named(r)} reads ${quoted(complyWords(comply))} in the matrix the buyer receives` : `Clear Comply on ${named(r)}`,
    shows: { requirement: named(r), before: r.matrix_comply, after: comply },
    versions: { [`requirements:${r.requirement_id}`]: digest(r.matrix_comply) },
  };
}

function linkPreview(db: Db, i: { rfp_id: string; requirement_id: string; answered_by: string }): Preview {
  const r = row(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(GONE);
  const to = db.select().from(requirements).where(and(eq(requirements.requirement_id, i.answered_by), eq(requirements.rfp_id, i.rfp_id))).get();
  if (!to || (to.kind !== "question" && to.kind !== "heading") || to.requirement_id === r.requirement_id) return nope("Link a question, or a heading such as an exhibit, that answers this row.");
  const toRef = to.kind === "heading" ? to.requirement_text : named(to);
  const standing = matrixLinks(db, i.rfp_id).get(r.requirement_id) ?? [];
  if (standing.some((l) => l.answered_by === to.requirement_id)) return nope(`${named(r)} is already answered by ${toRef}.`);
  return {
    says: `${named(r)} is answered by ${quoted(clipAtWord(toRef, 60))}; the matrix the buyer receives names it under Where answered`,
    shows: { requirement: named(r), answered_by: toRef },
    versions: { [`requirements:${r.requirement_id}`]: digest(standing.map((l) => l.link_id)) },
  };
}

function unlinkPreview(db: Db, i: { rfp_id: string; link_id: string }): Preview {
  const l = db.select().from(requirement_links).where(eq(requirement_links.link_id, i.link_id)).get();
  if (!l || l.rfp_id !== i.rfp_id || l.removed_at) return nope("That link is already off. Reload the matrix to see its links.");
  const r = db.select().from(requirements).where(eq(requirements.requirement_id, l.requirement_id)).get();
  const to = db.select().from(requirements).where(eq(requirements.requirement_id, l.answered_by_requirement_id)).get();
  const toRef = to ? (to.kind === "heading" ? to.requirement_text : named(to)) : "that question";
  return {
    says: `Take ${quoted(clipAtWord(toRef, 60))} off ${r ? named(r) : "the row"}`,
    shows: { requirement: r ? named(r) : null, answered_by: toRef },
    versions: { [`requirement_links:${l.link_id}`]: digest(l.removed_at) },
  };
}

async function draftPreview(db: Db, i: { rfp_id: string }): Promise<Preview> {
  const held = notesDraftRefusal(db, i.rfp_id);
  if (held) return nope(held);
  const ids = notesToDraft(db, i.rfp_id);
  const each = await estimatedDraftCostUsd(db, i.rfp_id);
  const cost = each ? usdFine(each * ids.length) : null;
  return {
    says: `Draft notes for ${count(ids.length, "row")} with no answer yet.${cost ? ` Cost: about ${cost}.` : ""} Each note waits for a person to approve it`,
    shows: { rows: ids.length, cost },
    versions: { [`matrix_notes:${i.rfp_id}`]: digest([...ids].sort(), cost) },
  };
}

function editPreview(db: Db, i: { rfp_id: string; requirement_id: string; note_text: string }): Preview {
  const r = row(db, i.rfp_id, i.requirement_id);
  if (!r) return nope(GONE);
  if (!i.note_text.trim()) return nope("Notes need words. Say how TSI's response meets this row.");
  const n = currentNote(db, r.requirement_id);
  if (n && n.note_text.trim() === i.note_text.trim()) return nope("The notes already read that way.");
  return {
    says: `Save new notes for ${named(r)}: ${quoted(clipAtWord(i.note_text.trim(), 120))}; they go in the matrix once a person approves them`,
    shows: { requirement: named(r), before: n?.note_text ?? null, after: i.note_text.trim() },
    versions: { [`matrix_notes:${r.requirement_id}`]: n?.version ?? 0 },
  };
}

export const MATRIX_ACTIONS = {
  matrix_switch: defineAction({
    name: "matrix_switch",
    title: "Turn the compliance matrix on or off",
    describe: "Puts a compliance matrix in the RFP's Word response after a chosen heading, or takes it out while keeping every row's settings.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      on: z.boolean(),
      after_requirement_id: z.string().min(1).nullish().describe("The heading the matrix goes after, from the RFP's Requirements page, or null for the end of the response; left out keeps the place it has."),
    }),
    preview: (i, { db }) => switchPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => switchMatrix(db, principal, { rfp_id: i.rfp_id, on: i.on, ...(i.after_requirement_id !== undefined ? { after_requirement_id: i.after_requirement_id } : {}) }),
  }),

  matrix_print: defineAction({
    name: "matrix_print",
    title: "Set whether a row is included in the matrix",
    describe: "Ticks one compliance matrix row in or out of the matrix the buyer receives; dates and instructions to bidders are usually not included.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, print: z.boolean() }),
    preview: (i, { db }) => printPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => setMatrixPrint(db, principal, i),
  }),

  matrix_comply: defineAction({
    name: "matrix_comply",
    title: "Set what Comply says",
    describe: "Records a person's word on what a compliance matrix row's Comply column says: Yes, Yes with exception, or nothing.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id,
      comply: z
        .enum(MATRIX_COMPLY)
        .nullable()
        .describe("yes (Yes) or exception (Yes, with exception, with notes that say how); null clears it. Never Yes while the row's gate is undecided."),
    }),
    // The press alone is the person's word on what the buyer reads.
    person: [],
    preview: (i, { db }) => complyPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => setMatrixComply(db, principal, i),
  }),

  matrix_link: defineAction({
    name: "matrix_link",
    title: "Link a row to where it is answered",
    describe: "Records a person's word that a question, or a heading such as an exhibit, answers a compliance matrix row, so the matrix the buyer receives names it.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "matrix_unlink" },
    input: z.object({ rfp_id, requirement_id, answered_by: z.string().min(1).describe("The answering question's or heading's id, from the RFP's Requirements page.") }),
    person: [],
    preview: (i, { db }) => linkPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => linkMatrixRow(db, principal, i),
  }),

  matrix_unlink: defineAction({
    name: "matrix_unlink",
    title: "Take a link off a matrix row",
    describe: "Takes one link off a compliance matrix row; the row keeps it in its history.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, link_id: z.string().min(1).describe("The link's id, from the row's links on the compliance matrix.") }),
    preview: (i, { db }) => unlinkPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => unlinkMatrixRow(db, principal, i),
  }),

  matrix_notes_draft: defineAction({
    name: "matrix_notes_draft",
    title: "Draft notes for matrix rows",
    describe: "Drafts notes from the library for every included compliance matrix row nothing answers yet, in one background run charged to the person.",
    class: "show",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => draftPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      return startNotesDraft(db, await gatewayOf(gateway), i.rfp_id, chargedToStarter(principal.actor_id));
    },
  }),

  matrix_note_edit: defineAction({
    name: "matrix_note_edit",
    title: "Edit a matrix row's notes",
    describe: "Saves new words as the next version of a compliance matrix row's notes, which go in the matrix once a person approves them.",
    class: "do",
    who: "writer",
    undo: "none",
    lasting: "The words are saved as the next version of the notes, waiting for approval.",
    input: z.object({ rfp_id, requirement_id, note_text: z.string(), open: z.number().int().positive().nullish().describe("The notes version the person has open, so a newer save is not written over, or null when the row has no notes yet.") }),
    preview: (i, { db }) => editPreview(db, i),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => editNote(db, principal, { rfp_id: i.rfp_id, requirement_id: i.requirement_id, note_text: i.note_text, ...(i.open ? { open: i.open } : {}) }),
  }),

  /** No Ask way by design: approving notes is a person's word on what the buyer reads, and AI never approves. */
  matrix_note_approve: defineAction({
    name: "matrix_note_approve",
    title: "Approve a matrix row's notes",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_id, version: z.number().int().positive() }),
    rfp: onRfp,
    refresh: matrixPage,
    run: (i, { db, principal }): Said => approveNote(db, principal, i),
  }),
};
