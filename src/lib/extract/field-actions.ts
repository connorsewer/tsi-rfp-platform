import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { cardQuotes, referenceOf, type SourceQuote } from "@/lib/actions/wording";
import type { Db } from "@/lib/domain/db";
import { extracted_fields, source_references } from "@/lib/domain/schema";
import { labelInSentence } from "@/lib/rfp/state-words";
import { fieldLabel, mayBeNotStated, NOT_STATED_CONFIRMED, NOT_STATED_REFUSAL } from "@/lib/today/fields";
import { confirmField, markNotStated, undoNotStated } from "./confirm";

/**
 * Fields, defined once. A person vouching for the value the reader found,
 * or typing the right one, is the point of the step, so it is a confirm act: on Ask's always-human
 * card the person reads Ask's wording beside the reader's passages and presses.
 */
type Said = { ok: boolean; message: string };

/** The reader's passages a card shows beside a field's value: at most this many of the places it read it. */
const PASSAGES = 3;

const fieldOn = (db: Db, i: { rfp_id: string; extracted_field_id: string }) => {
  const row = db.select().from(extracted_fields).where(eq(extracted_fields.extracted_field_id, i.extracted_field_id)).get();
  return row && row.rfp_id === i.rfp_id ? row : undefined;
};

/**
 * Confirming a field on Ask's card. The card shows Ask's wording of the value beside the words the reader
 * found it in (the field's source references, from the buyer's file), so the person checks one against the other.
 */
function confirmPreview(db: Db, actor_id: string, i: { rfp_id: string; extracted_field_id: string; human_value: string }): ActionPreview | ActionRefusal {
  const row = fieldOn(db, i);
  if (!row) return refuse("invalid_input", "That extracted field is gone. Reload and try again.");
  if (!i.human_value.trim()) return refuse("invalid_input", "Enter the value you are confirming.");
  const quotes = row.source_reference_ids
    .map((id) => referenceOf(db, id, actor_id))
    .filter((q): q is SourceQuote => !!q)
    .slice(0, PASSAGES);
  return {
    says: `${row.status === "human_confirmed" ? "Confirm again" : "Confirm"} the ${labelInSentence(row.field_name, fieldLabel)} for this RFP, under your name`,
    shows: { field: fieldLabel(row.field_name), status: row.status },
    versions: { [`extracted_fields:${row.extracted_field_id}`]: digest(row.status, row.human_value, row.normalized_value ?? row.extracted_value) },
    quotes,
  };
}

/**
 * The words a card showed beside the value, written as the field's own source references under the presser's name, so the
 * field says what the person checked it against (2c, review addition 4), as an accepted proposed change carries its sources.
 */
function keepWhatItShowed(db: Db, principal: Principal, extracted_field_id: string): void {
  const card = principal.wording?.card;
  const quotes = card ? cardQuotes(db, card) : [];
  if (!quotes.length) return;
  const ids = quotes.map((q) => {
    const source_reference_id = randomUUID();
    db.insert(source_references)
      .values({ source_reference_id, ...q.ref, evidence_text: q.words, captured_by: principal.actor_id })
      .run();
    return source_reference_id;
  });
  const row = db.select({ refs: extracted_fields.source_reference_ids }).from(extracted_fields).where(eq(extracted_fields.extracted_field_id, extracted_field_id)).get();
  db.update(extracted_fields)
    .set({ source_reference_ids: [...(row?.refs ?? []), ...ids] })
    .where(eq(extracted_fields.extracted_field_id, extracted_field_id))
    .run();
}

export const FIELD_ACTIONS = {
  extracted_field_confirm: defineAction({
    name: "extracted_field_confirm",
    title: "Confirm an extracted field",
    describe: "Records a person's value for a field the reader extracted from the RFP, writing it to the RFP when the field has a column.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id: z.string().min(1),
      extracted_field_id: z.string().min(1),
      human_value: z.string().trim().min(1, { error: "Enter the value you are confirming." }),
    }),
    // The value is the record. The card shows Ask's wording of it beside the reader's passages, and the
    // person may change it; the press is their word that it's so.
    person: [],
    wording: [{ name: "human_value", label: "Value", kind: "line" }],
    ownSource: true,
    preview: (i, { db, principal }) => confirmPreview(db, principal.actor_id, i),
    rfp: (i) => i.rfp_id,
    run: (i, { db, principal }): Said => {
      // The closed check reads the RFP the input names, so the field has to be that RFP's.
      if (!fieldOn(db, i)) return { ok: false, message: "That extracted field is gone. Reload and try again." };
      const r = confirmField(db, { extracted_field_id: i.extracted_field_id, human_value: i.human_value, confirmed_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error ?? "Could not confirm that field." };
      keepWhatItShowed(db, principal, i.extracted_field_id);
      return { ok: true, message: r.applied_column ? `Confirmed. ${fieldLabel(r.field_name ?? "")} was written to the RFP.` : "Confirmed." };
    },
  }),
  /**
   * D-382. A person's word that the RFP does not give a field (an award date it never names). It settles the field under
   * their name so Today stops asking; the plan's own dates can't be settled this way. A confirm act: the card shows what
   * the reader found, and the person presses.
   */
  extracted_field_not_stated: defineAction({
    name: "extracted_field_not_stated",
    title: "Record that the RFP does not state a field",
    describe: "Records a person's word that the RFP does not state a field, so it is no longer asked for; never for the deadlines or the time zone.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id: z.string().min(1),
      extracted_field_id: z.string().min(1),
      undo: z.boolean().nullish().describe("True takes back an earlier \"not stated\", so the field is asked for again; or null to record it as not stated."),
    }),
    person: [],
    preview: (i, { db }) => {
      const row = fieldOn(db, i);
      if (!row) return refuse("invalid_input", "That extracted field is gone. Reload and try again.");
      if (i.undo) {
        if (row.status !== "not_applicable") return refuse("invalid_input", "This field is not marked as not stated, so there is nothing to undo.");
        return {
          says: `Take back that the RFP does not state the ${labelInSentence(row.field_name, fieldLabel)}, so it is asked for again`,
          shows: { field: fieldLabel(row.field_name), status: row.status },
          versions: { [`extracted_fields:${row.extracted_field_id}`]: digest(row.status, row.human_value, row.normalized_value ?? row.extracted_value) },
        };
      }
      if (!mayBeNotStated(row.field_name)) return refuse("invalid_input", NOT_STATED_REFUSAL);
      if (row.status === "human_confirmed") return refuse("invalid_input", NOT_STATED_CONFIRMED);
      return {
        says: `Record that the RFP does not state the ${labelInSentence(row.field_name, fieldLabel)}, under your name`,
        shows: { field: fieldLabel(row.field_name), status: row.status },
        versions: { [`extracted_fields:${row.extracted_field_id}`]: digest(row.status, row.human_value, row.normalized_value ?? row.extracted_value) },
      };
    },
    rfp: (i) => i.rfp_id,
    run: (i, { db, principal }): Said => {
      if (!fieldOn(db, i)) return { ok: false, message: "That extracted field is gone. Reload and try again." };
      const r = (i.undo ? undoNotStated : markNotStated)(db, { extracted_field_id: i.extracted_field_id, confirmed_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error ?? "Could not record that." };
      return { ok: true, message: i.undo ? `${fieldLabel(r.field_name ?? "")} is asked for again.` : `Recorded. ${fieldLabel(r.field_name ?? "")} is not stated in the RFP.` };
    },
  }),
};
