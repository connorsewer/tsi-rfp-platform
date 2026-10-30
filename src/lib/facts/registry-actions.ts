import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { count } from "@/lib/format/count";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { entryQuote, type SourceQuote } from "@/lib/actions/wording";
import type { Db } from "@/lib/domain/db";
import { fact_stewardship, facts_registry, people } from "@/lib/domain/schema";
import { adoptProposal, dismissProposal, factProposals } from "./proposals";
import { planFactDetails, setFactDetails } from "./details";
import { APP_SOURCE, changeFactValue, confirmFact, DEFAULT_REVIEW_DAYS, setFactOwner } from "./stewardship";

/**
 * The facts registry's super-admin acts, defined once (D-101): who keeps a
 * fact, the keeper's word that it still holds, a new value for a fact added in the app, and the
 * figures the library states that become facts or are dismissed, and a fact's name and unit (D-213). Library › Facts and Draft › Facts
 * registry serve them through `serverAction`. The number check reads these values in every answer.
 *
 * Saying a fact holds, giving it a new value, and making a figure a verified fact are a person's
 * word on TSI's numbers, so they are confirm acts Ask never takes. A new value and a new fact also
 * read the library's answers against the figure again, writing their verdicts outside the record,
 * so nothing reverses those reads. A fact's owner, name and unit Ask may set for a super admin, and
 * Undo this turn puts them back (`./registry-undo`); dismissing a figure goes on a card.
 */

type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);

/** Every page reads the registry (the number check), so each act refreshes them all; Library › Facts is where its rows are. */
const everywhere = () => ["/content/facts", "/"];

const fact_id = z.string().min(1).describe("The fact's id, from Facts.");
/** Nobody, for an owner or a backup: null keeps who it is now. */
export const NOBODY = "none";

const factOf = (db: Db, id: string) => db.select().from(facts_registry).where(eq(facts_registry.fact_id, id)).get();
const factVersion = (fact: typeof facts_registry.$inferSelect) => ({ [`facts_registry:${fact.fact_id}`]: digest(fact.value_text, fact.source, fact.as_of) });
const nameOf = (db: Db, id: string | null) => (id ? (db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? null) : null);
const proposalOf = (db: Db, key: string) => factProposals(db).find((p) => p.key === key);

/** The fact's owner, backup and interval after the act: each field the input names, over the row as it stands. */
function keeperOf(db: Db, i: { fact_id: string; owner_id?: string | null; backup_id?: string | null; review_every_days?: number | null }) {
  const row = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, i.fact_id)).get();
  const pick = (named: string | null | undefined, now: string | null) => (named == null ? now : named === NOBODY ? null : named);
  return {
    owner_id: pick(i.owner_id, row?.owner_id ?? null),
    backup_id: pick(i.backup_id, row?.backup_id ?? null),
    review_every_days: i.review_every_days ?? row?.review_every_days ?? DEFAULT_REVIEW_DAYS,
  };
}

function ownerPreview(db: Db, i: { fact_id: string; owner_id?: string | null; backup_id?: string | null; review_every_days?: number | null }): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  const row = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, i.fact_id)).get();
  const next = keeperOf(db, i);
  const owner = nameOf(db, next.owner_id);
  const backup = nameOf(db, next.backup_id);
  if (next.owner_id && !owner) return nope("Choose an owner from the directory.");
  if (next.backup_id && !backup) return nope("Choose a backup from the directory.");
  if (next.owner_id && next.owner_id === next.backup_id) return nope("The backup has to be someone other than the owner.");
  if (next.review_every_days < 7 || next.review_every_days > 730) return nope("Check it every 7 to 730 days.");
  const now = { owner_id: row?.owner_id ?? null, backup_id: row?.backup_id ?? null, review_every_days: row?.review_every_days ?? DEFAULT_REVIEW_DAYS };
  if (now.owner_id === next.owner_id && now.backup_id === next.backup_id && now.review_every_days === next.review_every_days) return nope(`That is who keeps ${fact.label} now.`);
  return {
    says: `${owner ? `Make ${owner} the owner of ${fact.label}` : `Leave ${fact.label} with no owner`}${backup ? `, with ${backup} as backup` : ", with no backup"}, checked every ${next.review_every_days} days`,
    shows: { fact: fact.label, owner, backup, review_every_days: next.review_every_days },
    versions: { [`fact_stewardship:${fact.fact_id}`]: digest(now.owner_id, now.backup_id, now.review_every_days) },
  };
}

function dismissPreview(db: Db, i: { key: string }): Preview {
  const p = proposalOf(db, i.key);
  if (!p) return nope("That figure is not proposed as a fact any more.");
  return {
    says: `Dismiss ${p.label}, so it is never proposed as a fact again`,
    shows: { figure: p.label, answers: p.answers, values: p.values.map((v) => v.text) },
    versions: { [`fact_proposals:${p.key}`]: digest(p.answers, p.values.map((v) => v.text)) },
  };
}

function confirmPreview(db: Db, i: { fact_id: string }): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  return { says: `Confirm ${fact.label} still reads ${fact.value_text}, as of today`, shows: { fact: fact.label, value: fact.value_text }, versions: factVersion(fact) };
}

/**
 * A fact's new value on Ask's always-human card. The sentence names the fact and its value now, the
 * record's own words; the new value is Ask's wording, shown beside the words it came from, and where it comes from is the
 * person's to say (`where`, empty on the card until they fill it).
 */
function changePreview(db: Db, i: { fact_id: string; value_text: string; where?: string }): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  if (fact.source !== APP_SOURCE) return nope("This fact comes from the registry file. Change it there, or the next import puts the old value back.");
  const to = i.value_text.trim();
  if (!to) return nope("Give the new value.");
  if (to === fact.value_text) return nope("That is the value it already has.");
  if (i.where !== undefined && !i.where.trim()) return nope("Say where the new value comes from.");
  return {
    says: `Change ${fact.label} from ${fact.value_text} to the new value on this card, and read every library answer that states it again`,
    shows: { fact: fact.label, from: fact.value_text },
    versions: factVersion(fact),
  };
}

/** The library's own words a proposed figure was read from: a few of the answers that state it. */
const proposalQuotes = (p: NonNullable<ReturnType<typeof proposalOf>>) =>
  p.examples.map((e) => entryQuote({ content_item_id: e.content_item_id, title: e.title, words: e.context })).filter((q): q is SourceQuote => !!q);

/**
 * A proposed figure made a fact on Ask's always-human card. Its name and value are Ask's wording, shown
 * beside the library answers the proposal read the figure in (its own source, review addition 1); where it comes from is the
 * person's to say.
 */
function adoptPreview(db: Db, i: { key: string; label: string; value_text: string; where?: string; owner_id: string | null }): Preview {
  const p = proposalOf(db, i.key);
  if (!p) return nope("That figure is not proposed as a fact any more.");
  const label = i.label.trim();
  const value = i.value_text.trim();
  if (!label || !value) return nope("A fact needs a name and a value.");
  if (i.where !== undefined && !i.where.trim()) return nope("Say where the value comes from, so the next person can check it.");
  const owner = nameOf(db, i.owner_id);
  return {
    says: `Add the figure that ${count(p.answers, "library answer")} ${p.answers === 1 ? "states" : "state"} as a verified fact, named and valued as on this card${owner ? `, kept by ${owner}` : ""}, and link the answers that state it`,
    shows: { owner, answers: p.answers },
    versions: { [`fact_proposals:${p.key}`]: digest(p.answers, p.values.map((v) => v.text)) },
    quotes: proposalQuotes(p),
  };
}

function detailsPreview(db: Db, i: { fact_id: string; label?: string | null; unit?: string | null }): Preview {
  const plan = planFactDetails(db, { fact_id: i.fact_id, label: i.label ?? undefined, unit: unitOf(i.unit) });
  if (!plan.ok) return nope(plan.message);
  const { fact, before, after, changed } = plan;
  const parts = changed.map((f) => (f === "label" ? `rename ${before.label} to ${after.label}` : after.unit ? `give ${after.label} the unit ${after.unit}` : `clear the unit of ${after.label}`));
  return {
    says: `${parts.join(" and ").replace(/^./, (c) => c.toUpperCase())}${changed.includes("unit") ? ", so the number check reads figures against it in that unit" : ""}`,
    shows: { fact: before.label, before: { name: before.label, unit: before.unit }, after: { name: after.label, unit: after.unit } },
    versions: { [`facts_registry:${fact.fact_id}`]: digest(fact.label, fact.unit) },
  };
}

/** The unit as the act's input gives it: "none" clears it, null keeps it. */
const unitOf = (u: string | null | undefined) => (u === null || u === undefined ? undefined : u === NOBODY || !u.trim() ? null : u);

export const REGISTRY_ACTIONS = {
  /** A fact's name and unit, corrected. The value has its own act; a KB re-import keeps these. */
  fact_set_details: defineAction({
    name: "fact_set_details",
    title: "Rename a fact or change its unit",
    describe: "Changes a registry fact's name or unit, the unit the number check reads its figures in, and leaves its value as it is.",
    class: "do",
    who: "super_admin",
    undo: "reversed",
    input: z.object({
      fact_id,
      label: z.string().nullish().describe("The fact's new name, or null to keep it."),
      unit: z.string().nullish().describe(`The fact's unit as figures are written with it (USD, %, employees), "${NOBODY}" for none, or null to keep it.`),
    }),
    refresh: everywhere,
    preview: (i, { db }) => detailsPreview(db, i),
    run: (i, { db, principal }): Said => setFactDetails(db, { fact_id: i.fact_id, label: i.label ?? undefined, unit: unitOf(i.unit), actor_id: principal.actor_id }),
  }),


  fact_confirm: defineAction({
    name: "fact_confirm",
    title: "Confirm a fact is still true",
    describe: "Records, under the person's name, that a registry fact's value was checked today and is still correct.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    input: z.object({ fact_id }),
    refresh: everywhere,
    person: [],
    preview: (i, { db }) => confirmPreview(db, i),
    lasting: "The fact reads as checked today, under the person's name, until its next check falls due.",
    run: (i, { db, principal }): Said => confirmFact(db, { fact_id: i.fact_id, actor_id: principal.actor_id }),
  }),

  /** The fact's owner, their backup, and how often it is checked. Each field left out keeps what it is now. */
  fact_set_owner: defineAction({
    name: "fact_set_owner",
    title: "Set a fact's owner",
    describe: "Sets the owner who keeps a registry fact true, their backup, and how often it is checked.",
    class: "do",
    who: "super_admin",
    undo: "reversed",
    input: z.object({
      fact_id,
      owner_id: z.string().min(1).nullish().describe(`Who keeps it: a person's id from the People list or app_search, "${NOBODY}" for nobody, or null to keep who it is now.`),
      backup_id: z.string().min(1).nullish().describe(`Their backup, the same way: a person's id, "${NOBODY}" for no backup, or null to keep the backup it has now.`),
      review_every_days: z.number().int().nullish().describe("How many days between checks, 7 to 730, or null to keep how often it is checked now."),
    }),
    refresh: everywhere,
    preview: (i, { db }) => ownerPreview(db, i),
    run: (i, { db, principal }): Said => setFactOwner(db, { fact_id: i.fact_id, ...keeperOf(db, i), actor_id: principal.actor_id }),
  }),

  /** A new value for a fact added in the app. Every library answer that states it is read again against the new value (D-085). */
  fact_change_value: defineAction({
    name: "fact_change_value",
    title: "Change a fact's value",
    describe: "Gives a fact added in the app a new value, with where it comes from; every library answer that states it is read again against it.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    input: z.object({ fact_id, value_text: z.string().describe("The new value, as it should read."), where: z.string().describe("Where the new value comes from: a document or a person.") }),
    // The value is TSI's record. Ask words it from a record it read; where it comes from is the person's.
    person: [{ name: "where", label: "Where the new value comes from", kind: "line", required: true, fromSource: true }],
    wording: [{ name: "value_text", label: "New value", kind: "line" }],
    refresh: everywhere,
    preview: (i, { db }) => changePreview(db, i),
    lasting: "Every library answer that states the fact is read again against the new value, and those verdicts are not put back.",
    run: (i, { db, principal }): Said => changeFactValue(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** A figure the library states often, made a verified fact: the person names it and vouches for the value. */
  fact_adopt_proposal: defineAction({
    name: "fact_adopt_proposal",
    title: "Add a proposed figure as a fact",
    describe: "Adds a figure the library states often as a verified registry fact, with its name, value and source, and links the answers that state it.",
    class: "confirm",
    who: "super_admin",
    undo: "none",
    input: z.object({
      key: z.string().min(1).describe("The proposed figure's key, from Facts (library_proposes[].key)."),
      label: z.string().describe("The fact's name."),
      value_text: z.string().describe("The value the person vouches for."),
      where: z.string().describe("Where the value comes from: a document or a person."),
      owner_id: z.string().min(1).nullable().describe("Who keeps it, from the People list, or null for nobody yet."),
    }),
    // The name and value are TSI's record, worded beside the answers the proposal read; where is the person's.
    person: [{ name: "where", label: "Where the value comes from", kind: "line", required: true, fromSource: true }],
    wording: [
      { name: "label", label: "Name", kind: "line" },
      { name: "value_text", label: "Value", kind: "line" },
    ],
    ownSource: true,
    refresh: everywhere,
    preview: (i, { db }) => adoptPreview(db, i),
    lasting: "The figure is a verified fact, and the library answers that state it are linked to it; those links are not put back.",
    run: (i, { db, principal }): Said => adoptProposal(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** A figure dismissed: it is never proposed again. */
  fact_dismiss_proposal: defineAction({
    name: "fact_dismiss_proposal",
    title: "Dismiss a proposed figure",
    describe: "Dismisses a figure the library states often, so Facts never proposes it as a fact again.",
    class: "do",
    who: "super_admin",
    undo: "none",
    input: z.object({ key: z.string().min(1).describe("The proposed figure's key, from Facts (library_proposes[].key).") }),
    refresh: everywhere,
    preview: (i, { db }) => dismissPreview(db, i),
    lasting: "The figure is never proposed as a fact again.",
    run: (i, { db, principal }): Said => dismissProposal(db, { key: i.key, actor_id: principal.actor_id }),
  }),
};
