import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { decideMatch, openMatchSuggestions, copyHolding } from "@/lib/crm/match";
import { crm } from "@/lib/crm/zoho";
import type { Db } from "@/lib/domain/db";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { CLOSE_REASONS, closeRfp, crmRecordGone, duplicateCandidates, handClose, keptCrmLinkToCheck, reopenRfp, type CloseReason } from "./close";
import { createRfpRow, newRfpProblem, sameRfp } from "./create";
import { entityForLine } from "./entity";
import { CLIENT_SHORT_NAME_MAX, planRfpDetails, planShortName, saveShortName, updateRfpDetails, wallInput, type RfpDetailsInput } from "./details";
import { label } from "./labels";
import { isClosed, isDone } from "./lifecycle";
import { assignRfpOwners, ownersAfter } from "./owner";
import { planNextStep, setNextStep } from "./next-step";
import { PAST_DEADLINE_CHOICES, PAST_DEADLINE_HINTS, type PastDeadlineChoice } from "./past-deadline-choices";
import { pastDeadline, settlePastDeadline } from "./past-deadline";

/**
 * The RFP list and an RFP's header, defined once. The page's buttons
 * serve these through `serverAction` in `app/work/actions.ts`; Ask runs the same definitions.
 * Closing, reopening and settling a passed deadline are a person's word (confirm); a new RFP and a
 * CRM match go on a card; the owners, the details and the next step Ask sets itself, and Undo this
 * turn reverses.
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const rfp_id = z.string().min(1).describe("The RFP's id.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
const nope = (message: string) => refuse("invalid_input", message);
/** Every page lists RFPs by name, owner and state, so an RFP's act refreshes them all. */
const everywhere = () => ["/"];

const rfpRow = (db: Db, id: string) => db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get();
const personName = (db: Db, id: string | null) => (id ? (db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? "someone not on People") : "nobody");

/** A person's choice, as the header sends it: an id, "none" to clear, blank to keep. Ask's null keeps too. */
const choice = (what: string) => z.string().nullish().describe(`The ${what}'s person id, from People, "none" to clear it, or null to keep who it is.`);

/** The RFP's open "same RFP?" question: the one Today's button names, or, from Ask, its only one. */
const openMatch = (db: Db, i: { rfp_id: string; zoho_record_id?: string | null }) => openMatchSuggestions(db).find((s) => s.rfp_id === i.rfp_id && (!i.zoho_record_id || s.zoho_record_id === i.zoho_record_id));

function ownerPreview(db: Db, i: { rfp_id: string; owner_id?: string | null; lead_id?: string | null; writer_id?: string | null }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return refusal("act_rfp_missing");
  const c = { owner: i.owner_id?.trim() ?? "", lead: i.lead_id?.trim() ?? "", writer: i.writer_id?.trim() ?? "" };
  if (!c.owner && !c.lead && !c.writer) return nope("Name an owner, a lead or a writer.");
  for (const id of [c.owner, c.lead, c.writer]) if (id && id !== "none" && personName(db, id) === "someone not on People") return refusal("person_missing");
  const after = ownersAfter(rfp, c);
  const parts = [
    after.opportunity_owner_id !== rfp.opportunity_owner_id && (after.opportunity_owner_id ? `make ${personName(db, after.opportunity_owner_id)} the owner` : "clear the owner"),
    after.rfp_lead_id !== rfp.rfp_lead_id && (after.rfp_lead_id ? `make ${personName(db, after.rfp_lead_id)} the lead` : "clear the lead"),
    (after.proposal_writer_ids[0] ?? null) !== (rfp.proposal_writer_ids[0] ?? null) && (after.proposal_writer_ids[0] ? `make ${personName(db, after.proposal_writer_ids[0])} the writer` : "clear the writer"),
  ].filter((p): p is string => Boolean(p));
  if (!parts.length) return nope(`${rfp.rfp_name} already has those people. Nothing would change.`);
  const says = parts.join(", ");
  return {
    says: `On ${rfp.rfp_name}, ${says}`,
    shows: { owner: personName(db, after.opportunity_owner_id), lead: personName(db, after.rfp_lead_id), writer: personName(db, after.proposal_writer_ids[0] ?? null) },
    versions: { [`rfp_owners:${rfp.rfp_id}`]: digest(rfp.opportunity_owner_id, rfp.rfp_lead_id, rfp.proposal_writer_ids) },
  };
}

/** The details form's fields: each one Ask leaves out stays as the RFP has it now. */
const detail = (what: string) => z.string().nullish().describe(`${what}, or null to keep it.`);
const DetailsInput = z.object({
  rfp_id,
  rfp_name: detail("The RFP's name"),
  issuer_name: detail("The issuer"),
  client_short_name: detail('The client\'s short name the drafts use, such as "FAU"; empty clears it'),
  solicitation_number: detail("The buyer's solicitation number"),
  line_of_business: detail(`One of ${LINE_OF_BUSINESS.join(", ")}`),
  entity: detail("The TSI entity that bids"),
  submission_deadline: detail("When it is due, as YYYY-MM-DDTHH:MM in the RFP's time zone; empty clears it"),
  submission_timezone: detail("The deadline's IANA time zone, such as America/Chicago"),
  questions_deadline: detail("The buyer's questions deadline, as YYYY-MM-DDTHH:MM; empty clears it"),
  rfx_type: detail("The RFP type"),
  account_type: detail("The account type"),
  estimated_annual_value: detail("The estimated annual value in dollars"),
  estimated_total_value: detail("The estimated total value in dollars"),
  strategic_value: detail("The strategic value"),
  complexity: detail("The complexity"),
  service_scope: z.array(z.string()).nullish().describe("What TSI would do, in the team's words, or null to keep it."),
  proposal_writer_ids: z.array(z.string()).nullish().describe("The proposal writers' person ids, the writer first, or null to keep them."),
  submission_method: z.array(z.string()).nullish().describe("How it is submitted, or null to keep it."),
});
type Details = z.output<typeof DetailsInput>;

/** The form as the save reads it: what Ask names, over the RFP as it is now (S2e-3's partial input). */
function detailsOver(rfp: typeof rfp_opportunities.$inferSelect, i: Details): Omit<RfpDetailsInput, "actor_id"> {
  const zone = i.submission_timezone ?? rfp.submission_timezone ?? "";
  const keep = <T,>(v: T | null | undefined) => (v === null ? undefined : v);
  return {
    rfp_id: rfp.rfp_id,
    rfp_name: i.rfp_name ?? rfp.rfp_name,
    issuer_name: i.issuer_name ?? rfp.issuer_name,
    client_short_name: keep(i.client_short_name),
    solicitation_number: i.solicitation_number ?? rfp.solicitation_number ?? "",
    line_of_business: i.line_of_business ?? rfp.line_of_business,
    // An RFP the CRM brought in may have no entity yet: the save needs one, so it takes the line's usual one, and the card shows it.
    entity: i.entity ?? rfp.entity ?? entityForLine(i.line_of_business ?? rfp.line_of_business),
    submission_timezone: zone,
    submission_deadline: i.submission_deadline ?? wallInput(rfp.submission_deadline, rfp.submission_timezone),
    questions_deadline: i.questions_deadline ?? wallInput(rfp.questions_deadline, rfp.submission_timezone),
    rfx_type: keep(i.rfx_type),
    account_type: keep(i.account_type),
    estimated_annual_value: keep(i.estimated_annual_value),
    estimated_total_value: keep(i.estimated_total_value),
    strategic_value: keep(i.strategic_value),
    complexity: keep(i.complexity),
    service_scope: keep(i.service_scope),
    proposal_writer_ids: keep(i.proposal_writer_ids),
    submission_method: keep(i.submission_method),
  };
}

function detailsPreview(db: Db, i: Details): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return refusal("act_rfp_missing");
  const plan = planRfpDetails(db, detailsOver(rfp, i));
  if (!plan.ok) return nope(plan.message);
  const changed = Object.keys(plan.after);
  if (!changed.length) return nope(`${rfp.rfp_name}'s details already say that. Nothing would change.`);
  return {
    says: `Change ${changed.map((k) => label(k).toLowerCase()).join(", ")} on ${rfp.rfp_name}`,
    shows: { before: plan.before, after: plan.after },
    versions: { [`rfp_details:${rfp.rfp_id}`]: digest(rfp.updated_at) },
  };
}

const shortNameSame = (rfp: typeof rfp_opportunities.$inferSelect) => (rfp.client_short_name ? `${rfp.rfp_name}'s short name is already "${rfp.client_short_name}". Nothing would change.` : `${rfp.rfp_name} has no short name. Nothing would change.`);

function shortNamePreview(db: Db, i: { rfp_id: string; client_short_name: string }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return refusal("act_rfp_missing");
  const plan = planShortName(db, i.rfp_id, i.client_short_name);
  if (!plan.ok) return nope(plan.message);
  if (!Object.keys(plan.after).length) return nope(shortNameSame(rfp));
  const to = plan.after.client_short_name as string | null;
  return {
    says: to ? `Set ${rfp.rfp_name}'s short name to "${to}"` : `Clear ${rfp.rfp_name}'s short name`,
    shows: { before: plan.before, after: plan.after },
    versions: { [`rfp_details:${rfp.rfp_id}`]: digest(rfp.updated_at) },
  };
}

const NewRfpInput = z.object({
  rfp_name: z.string().describe("The RFP's name, as the buyer gives it."),
  issuer_name: z.string().describe("The buyer issuing it."),
  line_of_business: z.string().describe(`One of ${LINE_OF_BUSINESS.join(", ")}.`),
  entity: z.string().nullish().describe("The TSI entity that bids, or null for the line's usual one."),
  submission_deadline: z.string().nullish().describe("When it is due, as YYYY-MM-DDTHH:MM, or null when there is none yet."),
  submission_timezone: z.string().nullish().describe("The deadline's IANA time zone, such as America/Chicago, or null when there is no deadline."),
});
const newRfp = (i: z.output<typeof NewRfpInput>) => ({ ...i, entity: i.entity ?? "", submission_deadline: i.submission_deadline ?? "", submission_timezone: i.submission_timezone ?? "" });

/** The header's Close form says what closing as a duplicate means under its choice. */
const CLOSE_HINT: Partial<Record<CloseReason, string>> = { duplicate: "It will not count as a bid." };

/**
 * A hand close on Ask's always-human card. The person picks why, writes the line, and for a duplicate picks
 * the RFP it copies from those the header's Close form offers (the same buyer or number). With none to offer, the card doesn't
 * ask for one, as the form doesn't.
 */
function closePreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return refusal("act_rfp_missing");
  if (isClosed(rfp.lifecycle_state)) return nope("This RFP is already closed.");
  const copies = duplicateCandidates(db, rfp.rfp_id);
  return {
    says: `Close ${rfp.rfp_name} by hand`,
    versions: { [`rfp_state:${rfp.rfp_id}`]: rfp.lifecycle_state, [`rfp_duplicates:${rfp.rfp_id}`]: digest(copies.map((c) => [c.rfp_id, c.name, c.crm])) },
    offers: { keep_rfp_id: copies.length ? { options: copies.map((c) => ({ value: c.rfp_id, label: c.crm ? `${c.name} · in the CRM` : c.name })) } : { asked: false } },
  };
}

/** D-088 on Ask's always-human card: only an RFP still open whose deadline has passed is asked what happened. */
function settlePreview(db: Db, i: { rfp_id: string }): Preview {
  const rfp = rfpRow(db, i.rfp_id);
  if (!rfp) return refusal("act_rfp_missing");
  if (isDone(rfp.lifecycle_state)) return nope("This RFP is already sent or closed.");
  if (!pastDeadline(rfp, new Date())) return nope(`${rfp.rfp_name}'s deadline has not passed.`);
  return { says: `Record what happened to ${rfp.rfp_name} after its deadline, under your name`, versions: { [`rfp_state:${rfp.rfp_id}`]: digest(rfp.lifecycle_state, rfp.submission_deadline) } };
}

function nextStepPreview(db: Db, i: { rfp_id: string; text: string | null; due?: string | null }): Preview {
  const plan = planNextStep(db, { rfp_id: i.rfp_id, text: i.text, due: dueOf(i.due) });
  if (!plan.ok) return plan.message === "That RFP does not exist." ? refusal("act_rfp_missing") : nope(plan.message);
  const { rfp, before, after } = plan;
  return {
    says:
      i.text === null
        ? `Take your next step off ${rfp.rfp_name}, so the RFP list shows the app's again`
        : `Set ${rfp.rfp_name}'s next step to ${quoted(after.next_action ?? "")}${after.next_action_due_at ? `, due ${after.next_action_due_at.slice(0, 10)}` : ""}`,
    shows: { rfp: rfp.rfp_name, before: before.next_action, after: after.next_action },
    versions: { [`rfp_next_step:${rfp.rfp_id}`]: digest(before.next_action, before.next_action_due_at) },
  };
}

/** A due day as Ask gives it: "none" for no due date, null to keep the line's. */
const dueOf = (d: string | null | undefined) => (d === null || d === undefined ? undefined : d === "none" || !d.trim() ? null : d);

export const WORK_ACTIONS = {
  /** D-213: a person's next step on the handoff card, or theirs taken off. */
  rfp_set_next_step: defineAction({
    name: "rfp_set_next_step",
    title: "Set an RFP's next step",
    describe: "Sets an RFP's next step on the RFP list and handoff card in the person's words, with a due day if any, or takes their line off.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      text: z.string().nullable().describe("The next step as one line, or null to take the person's line off."),
      due: z.string().nullish().describe('The day it is due as YYYY-MM-DD, "none" for no due day, or null to keep the one it has.'),
    }),
    rfp: onRfp,
    refresh: () => ["/rfps", "/today"],
    preview: (i, { db }) => nextStepPreview(db, i),
    run: (i, { db, principal }): Said => setNextStep(db, { rfp_id: i.rfp_id, text: i.text, due: dueOf(i.due), actor_id: principal.actor_id }),
  }),


  rfp_create: defineAction({
    name: "rfp_create",
    title: "Add an RFP",
    describe: "Adds an RFP by hand to the RFP list, with its name, issuer, line of business and deadline.",
    class: "do",
    who: "writer",
    undo: "none",
    input: NewRfpInput,
    refresh: () => ["/today", "/rfps"],
    preview: (i, { db }): Preview => {
      const r = newRfp(i);
      const problem = newRfpProblem(r);
      if (problem) return nope(problem);
      const twin = sameRfp(db, r);
      return {
        says: `Add ${quoted(r.rfp_name.trim())} from ${r.issuer_name.trim()} to RFPs${twin ? ", beside the one already there with the same name and issuer" : ""}`,
        shows: { rfp_name: r.rfp_name.trim(), issuer_name: r.issuer_name.trim(), line_of_business: label(r.line_of_business), due: r.submission_deadline || null, zone: r.submission_timezone || null },
        versions: { [`rfps:${r.rfp_name.trim()}|${r.issuer_name.trim()}`]: digest(twin?.id ?? null) },
      };
    },
    lasting: "The RFP goes on the list for everyone, and its record keeps that it was added.",
    run: (i, { db, principal }) => {
      const r = createRfpRow(db, { ...newRfp(i), actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, rfp_id: r.rfp_id, message: r.message } : { ok: false as const, error: r.message, message: r.message };
    },
  }),

  rfp_assign_owner: defineAction({
    name: "rfp_assign_owner",
    title: "Set an RFP's deal owner, lead or writer",
    describe: "Sets an RFP's deal owner (the salesperson on the deal), RFP lead or writer, as Change does on Plan & assign's Who works on it card, and keeps the others.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, owner_id: choice("owner"), lead_id: choice("lead"), writer_id: choice("writer") }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/today", "/rfps"],
    preview: (i, { db }) => ownerPreview(db, i),
    run: (i, { db, principal }) => {
      // The header's picker sends people from the roster; anyone else names them by id, so each must be on People.
      if (principal.via !== "button" && [i.owner_id, i.lead_id, i.writer_id].some((id) => id && id !== "none" && personName(db, id) === "someone not on People")) return refusal("person_missing");
      const r = assignRfpOwners(db, { rfp_id: i.rfp_id, owner: i.owner_id ?? "", lead: i.lead_id ?? "", writer: i.writer_id ?? "", actor_id: principal.actor_id });
      return r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message, message: r.message };
    },
  }),

  rfp_save_details: defineAction({
    name: "rfp_save_details",
    title: "Save an RFP's details",
    describe: "Changes an RFP's name, issuer, client short name, number, line, entity, dates, type or values; every field left out stays as it is.",
    class: "do",
    who: "super_admin",
    undo: "reversed",
    input: DetailsInput,
    rfp: onRfp,
    refresh: everywhere,
    preview: (i, { db }) => detailsPreview(db, i),
    run: (i, { db, principal }): Said | ActionRefusal => {
      const rfp = rfpRow(db, i.rfp_id);
      if (!rfp) return refusal("act_rfp_missing");
      const input = detailsOver(rfp, i);
      // A save that changes nothing says so at the button; anyone else is refused, so nothing is recorded as done.
      if (principal.via !== "button") {
        const plan = planRfpDetails(db, input);
        if (plan.ok && !Object.keys(plan.after).length) return nope(`${rfp.rfp_name}'s details already say that. Nothing was changed.`);
      }
      const r = updateRfpDetails(db, { ...input, actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * D-415. The client's short name alone, which a writer sets on Draft › Proposal: the proposal and
   * the drafts use it after the client's full name. The rest of the details stay a super admin's.
   */
  rfp_short_name_save: defineAction({
    name: "rfp_short_name_save",
    title: "Set the client's short name",
    describe: 'Sets the short name the proposal and the drafts use for the client after its full name, as it reads in a sentence ("the City", "FAU"); empty clears it.',
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      client_short_name: z.string().max(CLIENT_SHORT_NAME_MAX, `Keep the short name to ${CLIENT_SHORT_NAME_MAX} characters, like FAU.`).describe('The short name as it reads inside a sentence, such as "the City" or "FAU"; empty clears it.'),
    }),
    rfp: onRfp,
    refresh: everywhere,
    preview: (i, { db }) => shortNamePreview(db, i),
    run: (i, { db, principal }): Said | ActionRefusal => {
      const rfp = rfpRow(db, i.rfp_id);
      if (!rfp) return refusal("act_rfp_missing");
      // A save that changes nothing says so at the button; anyone else is refused, so nothing is recorded as done.
      if (principal.via !== "button") {
        const plan = planShortName(db, i.rfp_id, i.client_short_name);
        if (plan.ok && !Object.keys(plan.after).length) return nope(shortNameSame(rfp));
      }
      const r = saveShortName(db, { rfp_id: i.rfp_id, value: i.client_short_name, actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /** A hand close: withdrawn, cancelled or a duplicate (D-144). Always-human (manual's Who does it). */
  rfp_close: defineAction({
    name: "rfp_close",
    title: "Close an RFP by hand",
    describe: "Closes an RFP that was withdrawn, cancelled or is a duplicate of another, with a line on why.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    input: z.object({
      rfp_id,
      reason: z.enum(Object.keys(CLOSE_REASONS) as [CloseReason, ...CloseReason[]], { error: "Choose why it is closing." }).describe("withdrawn, cancelled or duplicate."),
      note: z.string().describe("A line on why, for the record."),
      keep_rfp_id: z.string().nullish().describe("For a duplicate, the RFP it copies, or null for any other reason."),
    }),
    // Why it closes, the line for the record and the RFP a duplicate copies are the person's, as the header's
    // Close form asks them. A line is needed for every reason but a duplicate: `closeRfp` says so when it's missing.
    person: [
      { name: "reason", label: "Why it is closing", kind: "choice", required: true, options: (Object.keys(CLOSE_REASONS) as CloseReason[]).map((r) => ({ value: r, label: CLOSE_REASONS[r].label, ...(CLOSE_HINT[r] ? { hint: CLOSE_HINT[r] } : {}) })) },
      { name: "note", label: "Why, for the record", kind: "line" },
      { name: "keep_rfp_id", label: "Keep this one instead", kind: "choice", required: true, when: { field: "reason", is: ["duplicate"] } },
    ],
    rfp: onRfp,
    refresh: everywhere,
    preview: (i, { db }) => closePreview(db, i),
    lasting: "It leaves the live list and Today until a super admin reopens it, and a duplicate hands its CRM link to the RFP it copies.",
    run: async (i, { db, principal }): Promise<Said> => {
      const input = { rfp_id: i.rfp_id, reason: i.reason, note: i.note, actor_id: principal.actor_id, keep_rfp_id: i.keep_rfp_id || undefined };
      // D-348: when both are linked, the copy's link replaces the kept one's only if the CRM deleted that record.
      const check = keptCrmLinkToCheck(db, input);
      const keep_crm_gone = check && (await crmRecordGone(crm(), check)) ? check : undefined;
      return closeRfp(db, { ...input, keep_crm_gone });
    },
  }),

  rfp_reopen: defineAction({
    name: "rfp_reopen",
    title: "Reopen an RFP closed by hand",
    describe: "Reopens an RFP that was closed by hand, back to the stage it closed from.",
    class: "confirm",
    who: "super_admin",
    closedOk: true,
    undo: "none",
    input: z.object({ rfp_id }),
    rfp: onRfp,
    refresh: everywhere,
    person: [],
    preview: (i, { db }): Preview => {
      const rfp = rfpRow(db, i.rfp_id);
      if (!rfp) return refusal("act_rfp_missing");
      const closed = handClose(db, rfp.rfp_id);
      if (!closed) return nope(isClosed(rfp.lifecycle_state) ? "Only an RFP closed by hand reopens here. An outcome is changed from Debrief." : `${rfp.rfp_name} is open.`);
      return { says: `Reopen ${rfp.rfp_name} at ${label(closed.from).toLowerCase()}`, versions: { [`rfp_state:${rfp.rfp_id}`]: rfp.lifecycle_state } };
    },
    run: (i, { db, principal }): Said => reopenRfp(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id }),
  }),

  /** D-088: the deadline passed, and a person says what happened. Sent outside the app, so a person's word. */
  rfp_settle_past_deadline: defineAction({
    name: "rfp_settle_past_deadline",
    title: "Say what happened after the deadline",
    describe: "Records whether an RFP whose deadline passed went out, was withdrawn or was never bid.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    input: z.object({
      rfp_id,
      choice: z.enum(Object.keys(PAST_DEADLINE_CHOICES) as [PastDeadlineChoice, ...PastDeadlineChoice[]], { error: "Choose what happened." }).describe("sent, withdrawn or no_bid."),
      note: z.string().describe("A line for the record, or empty."),
    }),
    // What happened and the line for the record are the person's, as Today's form asks them.
    person: [
      { name: "choice", label: "What happened", kind: "choice", required: true, options: (Object.keys(PAST_DEADLINE_CHOICES) as PastDeadlineChoice[]).map((c) => ({ value: c, label: PAST_DEADLINE_CHOICES[c], hint: PAST_DEADLINE_HINTS[c] })) },
      { name: "note", label: "Note", kind: "line" },
    ],
    rfp: onRfp,
    refresh: everywhere,
    preview: (i, { db }) => settlePreview(db, i),
    lasting: "The RFP moves on for good: sent waits on its outcome, withdrawn and not bid close it.",
    run: (i, { db, principal }): Said => settlePastDeadline(db, { rfp_id: i.rfp_id, choice: i.choice, note: i.note, actor_id: principal.actor_id }),
  }),

  /** D-148: whether a CRM record is an RFP started in the app. Any writer: the person on the RFP knows. */
  crm_match_decide: defineAction({
    name: "crm_match_decide",
    title: "Say whether a CRM record is this RFP",
    describe: "Answers Today's \"same RFP?\" question: whether a CRM record is the same bid as an RFP in the app.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      zoho_record_id: z.string().nullish().describe("The CRM record's id, as Today's question sends it, or null for the RFP's one open \"same RFP?\" question."),
      same: z.boolean({ error: "Pick whether they are the same RFP." }).describe("true when they are the same bid."),
    }),
    rfp: onRfp,
    refresh: everywhere,
    preview: (i, { db }): Preview => {
      const open = openMatch(db, i);
      if (!open) return nope("That question was already answered, or one of the two RFPs has closed.");
      const copy = i.same ? copyHolding(db, open.zoho_record_id) : null;
      const closes = copy && copy.rfp_id !== i.rfp_id ? `, and close ${copy.rfp_name}, the copy the CRM sync added, as a duplicate` : "";
      return {
        says: i.same ? `Tie the CRM record ${quoted(open.crm_name)} to ${open.rfp_name}${closes}` : `Keep the CRM record ${quoted(open.crm_name)} apart from ${open.rfp_name}`,
        shows: { crm: open.crm_name, crm_issuer: open.crm_issuer, rfp: open.rfp_name, same: i.same },
        versions: { [`crm_match:${open.zoho_record_id}`]: digest(open.rfp_id, copy?.rfp_id ?? null, copy?.lifecycle_state ?? null) },
        // The record's name and buyer are the CRM's words.
        from: "crm_note",
      };
    },
    lasting: "Nobody is asked again: tied, the next sync links the record here, and kept apart, it comes in as its own RFP.",
    run: (i, { db, principal }): Said => {
      const zoho_record_id = i.zoho_record_id || openMatch(db, i)?.zoho_record_id;
      if (!zoho_record_id) return { ok: false, message: "That question was already answered, or one of the two RFPs has closed." };
      return decideMatch(db, { zoho_record_id, rfp_id: i.rfp_id, same: i.same, actor_id: principal.actor_id });
    },
  }),
};
