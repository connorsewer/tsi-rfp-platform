import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { count } from "@/lib/format/count";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { entryQuote, type SourceQuote } from "@/lib/actions/wording";
import type { Db } from "@/lib/domain/db";
import { fact_stewardship, facts_registry, people, workflow_events } from "@/lib/domain/schema";
import { adoptProposal, dismissProposal, factProposals } from "./proposals";
import { planFactDetails, setFactDetails } from "./details";
import { applyFactWording, previewFactWording, undoFactWording } from "@/lib/library/fact-wording";
import { changeFactValue, checkedOn, confirmFact, DEFAULT_REVIEW_DAYS, isDay, setFactOwner, setFactWriter, VALID_THROUGH_WORDS } from "./stewardship";
import { monthDayYear } from "@/lib/format/date";
import { NEVER_VALUE, REVIEW_DAYS_MAX, REVIEW_DAYS_MIN, REVIEW_RANGE_WORDS } from "./terms";
import { deleteFact, factDeletePreview, statedWords, whyFactStays } from "./delete";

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

/** What the act's input says about the cycle: days, "never" (D-576), or null/absent to keep it. */
type EveryIn = number | typeof NEVER_VALUE | null | undefined;

/** The fact's owner, backup and interval after the act: each field the input names, over the row as it stands. Null days: Never. */
type KeeperIn = { fact_id: string; owner_id?: string | null; backup_id?: string | null; review_every_days?: EveryIn; valid_through?: string | null };

function keeperOf(db: Db, i: KeeperIn) {
  const row = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, i.fact_id)).get();
  const pick = (named: string | null | undefined, now: string | null) => (named == null ? now : named === NOBODY ? null : named);
  return {
    owner_id: pick(i.owner_id, row?.owner_id ?? null),
    backup_id: pick(i.backup_id, row?.backup_id ?? null),
    review_every_days: i.review_every_days === NEVER_VALUE ? null : (i.review_every_days ?? (row ? row.review_every_days : DEFAULT_REVIEW_DAYS)),
    valid_through: pick(i.valid_through, row?.valid_through ?? null),
  };
}

function ownerPreview(db: Db, i: KeeperIn): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  const row = db.select().from(fact_stewardship).where(eq(fact_stewardship.fact_id, i.fact_id)).get();
  const next = keeperOf(db, i);
  const owner = nameOf(db, next.owner_id);
  const backup = nameOf(db, next.backup_id);
  if (next.owner_id && !owner) return nope("Choose an expert from the directory.");
  if (next.backup_id && !backup) return nope("Choose a backup from the directory.");
  if (next.owner_id && next.owner_id === next.backup_id) return nope("The backup has to be someone other than the expert.");
  if (next.review_every_days !== null && (next.review_every_days < REVIEW_DAYS_MIN || next.review_every_days > REVIEW_DAYS_MAX)) return nope(REVIEW_RANGE_WORDS);
  if (next.valid_through !== null && !isDay(next.valid_through)) return nope(VALID_THROUGH_WORDS);
  const now = { owner_id: row?.owner_id ?? null, backup_id: row?.backup_id ?? null, review_every_days: row ? row.review_every_days : DEFAULT_REVIEW_DAYS, valid_through: row?.valid_through ?? null };
  if (now.owner_id === next.owner_id && now.backup_id === next.backup_id && now.review_every_days === next.review_every_days && now.valid_through === next.valid_through) return nope(`That is who keeps ${fact.label} now.`);
  // D-640: a valid-through day sets the next check, so the cycle is not said beside it.
  const when = next.valid_through ? `valid through ${monthDayYear(`${next.valid_through}T12:00:00.000Z`)} and checked that day` : next.review_every_days === null ? "never checked again by date" : `checked every ${next.review_every_days} days`;
  return {
    says: `${owner ? `Make ${owner} the expert on ${fact.label}` : `Leave ${fact.label} with no expert`}${backup ? `, with ${backup} as backup` : ", with no backup"}, ${when}`,
    shows: { fact: fact.label, owner, backup, review_every_days: next.review_every_days, valid_through: next.valid_through },
    versions: { [`fact_stewardship:${fact.fact_id}`]: digest(now.owner_id, now.backup_id, now.review_every_days, now.valid_through) },
  };
}

/** D-554. The writer keeps a fact up to date: one person, or nobody. */
function writerPreview(db: Db, i: { fact_id: string; writer_id: string | null }): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  const now = db.select({ w: fact_stewardship.writer_id }).from(fact_stewardship).where(eq(fact_stewardship.fact_id, i.fact_id)).get()?.w ?? null;
  const writer = i.writer_id?.trim() || null;
  const name = nameOf(db, writer);
  if (writer && !name) return nope("Choose a writer from the directory.");
  if (now === writer) return nope("That is already the writer.");
  return {
    says: writer ? `Make ${name} the writer of ${fact.label}` : `Leave ${fact.label} with no writer`,
    shows: { fact: fact.label, before: nameOf(db, now), after: name },
    versions: { [`fact_stewardship:${fact.fact_id}:writer`]: digest(now) },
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

function confirmPreview(db: Db, i: { fact_id: string; on?: string | null }): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  const when = checkedOn(i.on);
  if ("refused" in when) return nope(when.refused);
  return { says: `Confirm ${fact.label} still reads ${fact.value_text}, as of ${when.day ? monthDayYear(when.at) : "today"}`, shows: { fact: fact.label, value: fact.value_text, ...(when.day ? { checked_on: when.day } : {}) }, versions: factVersion(fact) };
}

/**
 * A fact's new value on Ask's always-human card. The sentence names the fact and its value now, the
 * record's own words; the new value is Ask's wording, shown beside the words it came from, and where it comes from is the
 * person's to say (`where`, empty on the card until they fill it).
 */
/** D-580. What deleting a fact takes with it, said before; Certifications is refused (D-553). */
function deletePreview(db: Db, i: { fact_id: string }): Preview {
  const fact = factOf(db, i.fact_id);
  const p = fact ? factDeletePreview(db, i.fact_id) : null;
  if (!fact || !p) return nope("No registry fact with this id.");
  const why = whyFactStays(p);
  if (why) return nope(why);
  const goes = p.goes.map((g) => `${g.count} ${g.label}`);
  const back = p.uncovers ? ` ${p.label} then reads ${p.uncovers.value_text}, from the registry.` : "";
  return {
    says: `Delete ${p.label} (${p.value_text})${goes.length ? `, with ${goes.join(", ")}` : ""}.${back}${statedWords(p) ? ` ${statedWords(p)}` : ""} Undo puts it back.`,
    shows: { fact: p.label, value: p.value_text, stated_by: p.stated_by.map((a) => a.title) },
    versions: factVersion(fact),
  };
}

function changePreview(db: Db, i: { fact_id: string; value_text: string; where?: string }): Preview {
  const fact = factOf(db, i.fact_id);
  if (!fact) return nope("No registry fact with this id.");
  const to = i.value_text.trim();
  if (!to) return nope("Give the new value.");
  // D-579: the same value with other words changes only where it comes from.
  if (to === fact.value_text) {
    const note = i.where?.trim() || null;
    if (i.where !== undefined && (!note || note === (fact.note?.trim() || null))) return nope("Change the value or the source to save.");
    return { says: fact.note?.trim() ? `Change where ${fact.label} comes from, to the words on this card` : `Add where ${fact.label} comes from, in the words on this card`, shows: { fact: fact.label, value: fact.value_text }, versions: factVersion(fact) };
  }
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

/**
 * D-379. The chosen answers' wording matched to the Facts list. The new words come from fixed rules
 * on the facts' values (`@/lib/library/fact-wording`), shown on the card as before and after.
 */
function wordingPreview(db: Db, i: { content_item_ids: string[] }): Preview {
  const ids = [...new Set(i.content_item_ids)];
  const groups = previewFactWording(db, { ids }).groups;
  const items = groups.flatMap((g) => g.items);
  const byId = new Map(items.map((it) => [it.id, it] as const));
  const chosen = ids.map((id) => byId.get(id)).filter((it): it is NonNullable<typeof it> => !!it);
  if (!chosen.length) return nope("None of these answers has wording the Facts list would change.");
  const review = chosen.filter((it) => it.trust_status === "approved_trusted" || it.trust_status === "approved_with_conditions").length;
  const sent = chosen.filter((it) => it.sent_before).length;
  return {
    says: `Change the wording of ${count(chosen.length, "library answer")} to match the Facts list, each by every Facts list rule that applies to it, as its next version${review ? `; ${count(review, "approved answer")} ${review === 1 ? "goes" : "go"} back to review` : ""}${sent ? `; ${count(sent, "answer")} ${sent === 1 ? "loses" : "lose"} Sent before until ${sent === 1 ? "it is" : "they are"} sent again` : ""}`,
    shows: { answers: chosen.map((it) => ({ id: it.id, title: it.title, changes: it.changes.map((c) => ({ before: c.before, after: c.after })) })), back_to_review: review, lose_sent_before: sent },
    // The words written rest on the facts' values as the person read them: a fact changed or confirmed again since moves the card on.
    versions: {
      ...Object.fromEntries(chosen.map((it) => [`content_items:${it.id}`, digest(it.version)])),
      ...Object.fromEntries(groups.filter((g) => g.items.some((it) => ids.includes(it.id))).map((g) => [`facts_registry:${g.fact_id}`, digest(g.value, g.checked_at)])),
    },
  };
}

function undoPreview(db: Db, i: { batch_id: string }): Preview {
  const n = db.select({ n: sql<number>`count(*)` }).from(workflow_events).where(and(eq(workflow_events.event_type, "content.edited"), sql`json_extract(${workflow_events.metadata}, '$.batch_id') = ${i.batch_id}`)).get()?.n ?? 0;
  if (!n) return nope("There is nothing to undo for these changes.");
  return { says: `Put back the words this change replaced in ${count(n, "library answer")}, for every answer nobody has edited since`, shows: { answers: n }, versions: { [`fact_wording:${i.batch_id}`]: digest(n) } };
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
    who: "writer",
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
    describe: "Records, under the person's name, that a registry fact's value was checked, today or on an earlier day, and is still correct.",
    class: "confirm",
    who: "writer",
    undo: "reversed",
    input: z.object({ fact_id, on: z.string().nullish().describe("The day it was checked, yyyy-mm-dd, today or earlier; null for today.") }),
    refresh: everywhere,
    person: [],
    preview: (i, { db }) => confirmPreview(db, i),
    run: (i, { db, principal }): Said => confirmFact(db, { fact_id: i.fact_id, on: i.on, actor_id: principal.actor_id }),
  }),

  /** The fact's owner, their backup, how often it is checked, and the day it runs out (D-640). Each field left out keeps what it is now. */
  fact_set_owner: defineAction({
    name: "fact_set_owner",
    title: "Set a fact's expert",
    describe: "Sets a registry fact's expert, backup, how often it is checked, and the last day its value holds, which is then its next check.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({
      fact_id,
      owner_id: z.string().min(1).nullish().describe(`The expert: a person's id from the People list or app_search, "${NOBODY}" for nobody, or null to keep who it is now.`),
      backup_id: z.string().min(1).nullish().describe(`Their backup, the same way: a person's id, "${NOBODY}" for no backup, or null to keep the backup it has now.`),
      review_every_days: z
        .union([z.number().int(), z.literal(NEVER_VALUE)])
        .nullish()
        .describe(`How many days between checks, ${REVIEW_DAYS_MIN} to ${REVIEW_DAYS_MAX}; "${NEVER_VALUE}" for a fact that does not change and is not checked again by date; or null to keep how often it is checked now.`),
      valid_through: z.string().min(1).nullish().describe(`The last day the value holds, yyyy-mm-dd, such as a license's end date; the fact's next check is that day. "${NOBODY}" for no such day, or null to keep the day it has now.`),
    }),
    refresh: everywhere,
    preview: (i, { db }) => ownerPreview(db, i),
    run: (i, { db, principal }): Said => setFactOwner(db, { fact_id: i.fact_id, ...keeperOf(db, i), actor_id: principal.actor_id }),
  }),

  /** D-554. The writer keeps a registry fact up to date. */
  fact_set_writer: defineAction({
    name: "fact_set_writer",
    title: "Set a fact's writer",
    describe: "Names the writer who keeps a registry fact up to date, or clears its writer.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({ fact_id, writer_id: z.string().min(1).nullable().describe("The writer's id, from the People list or app_search, or null for no writer.") }),
    refresh: everywhere,
    preview: (i, { db }) => writerPreview(db, i),
    run: (i, { db, principal }): Said => setFactWriter(db, { fact_id: i.fact_id, writer_id: i.writer_id, actor_id: principal.actor_id }),
  }),

  /** A new value for any fact (D-574). Every library answer that states it is read again against the new value (D-085). */
  fact_change_value: defineAction({
    name: "fact_change_value",
    title: "Change a fact's value",
    describe: "Gives any registry fact a new value, or new words on its source; it stays through registry file imports, and answers that state a new value are read again.",
    class: "confirm",
    who: "writer",
    undo: "reversed",
    input: z.object({ fact_id, value_text: z.string().describe("The new value, as it should read."), where: z.string().describe("Where the new value comes from: a document or a person. Empty when nobody knows yet.") }),
    // The value is TSI's record. Ask words it from a record it read; where it comes from is the person's.
    person: [{ name: "where", label: "Where the new value comes from", kind: "line", fromSource: true }],
    wording: [{ name: "value_text", label: "New value", kind: "line" }],
    refresh: everywhere,
    preview: (i, { db }) => changePreview(db, i),
    run: (i, { db, principal }): Said => changeFactValue(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * D-580 (planned by D-539). A fact nobody needs, deleted with what only it gives meaning to. Answers that state it
   * never stop it (D-574): their figures then read as not in the registry. Undo, on the page's toast or this turn in
   * Ask, puts the fact back whole and links those answers again (`./delete`).
   */
  fact_delete: defineAction({
    name: "fact_delete",
    title: "Delete a fact",
    describe: "Deletes a registry fact with who keeps it, its values for one RFP or line of business and its open change requests, and Undo puts it back whole.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ fact_id }),
    refresh: everywhere,
    preview: (i, { db }) => deletePreview(db, i),
    run: (i, { db, principal }) => deleteFact(db, principal, i),
  }),

  /** A figure the library states often, made a verified fact: the person names it and vouches for the value. */
  fact_adopt_proposal: defineAction({
    name: "fact_adopt_proposal",
    title: "Add a proposed figure as a fact",
    describe: "Adds a figure the library states often as a registry fact, with its name, value and any source, and links the answers that state it.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      key: z.string().min(1).describe("The proposed figure's key, from Facts (library_proposes[].key)."),
      label: z.string().describe("The fact's name."),
      value_text: z.string().describe("The value the person vouches for."),
      where: z.string().describe("Where the value comes from: a document or a person. Empty when nobody knows yet."),
      owner_id: z.string().min(1).nullable().describe("Who keeps it, from the People list, or null for nobody yet."),
    }),
    // The name and value are TSI's record, worded beside the answers the proposal read; where is the person's.
    person: [{ name: "where", label: "Where the value comes from", kind: "line", fromSource: true }],
    wording: [
      { name: "label", label: "Name", kind: "line" },
      { name: "value_text", label: "Value", kind: "line" },
    ],
    ownSource: true,
    refresh: everywhere,
    preview: (i, { db }) => adoptPreview(db, i),
    lasting: "The figure is a fact, and the library answers that state it are linked to it; those links are not put back.",
    run: (i, { db, principal }): Said => adoptProposal(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-379. Library answers' wording matched to the Facts list, from fixed rules. A person reads every change and presses. */
  fact_wording_apply: defineAction({
    name: "fact_wording_apply",
    title: "Match library answers to the Facts list",
    describe: "Changes the chosen library answers' wording to match the Facts list, from fixed rules on the facts' values, each as its next version.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "fact_wording_undo" },
    input: z.object({
      content_item_ids: z.array(z.string().min(1)).min(1, { error: "Select at least one answer." }).describe("The answers to change, from the Facts list wording preview (fact_wording)."),
      reason: z.string().nullish().describe("Why, in the person's words, or null for none."),
    }),
    person: [{ name: "reason", label: "Why", kind: "line" }],
    items: "content_item_ids",
    refresh: () => [...everywhere(), "/content"],
    preview: (i, { db }) => wordingPreview(db, i),
    lasting: "Each changed answer keeps its new words as its next version, and approved ones stay in review until someone approves them.",
    run: (i, { db, principal }) => {
      const versions = new Map(previewFactWording(db, { ids: i.content_item_ids }).groups.flatMap((g) => g.items).map((it) => [it.id, it.version] as const));
      const r = applyFactWording(db, { items: [...versions].map(([id, version]) => ({ id, version })), actor_id: principal.actor_id, reason: i.reason ?? undefined });
      return r.ok ? { ok: true as const, message: r.message, batch_id: r.batch_id } : nope(r.message);
    },
  }),

  /** D-379. Puts back the words a Facts list wording change wrote, for every answer nobody has edited since. */
  fact_wording_undo: defineAction({
    name: "fact_wording_undo",
    title: "Undo a Facts list wording change",
    describe: "Puts back the words a Facts list wording change replaced, as each answer's next version, for every answer nobody has edited since.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ batch_id: z.string().min(1).describe("The change's batch id, from fact_wording_apply's result.") }),
    refresh: () => [...everywhere(), "/content"],
    preview: (i, { db }) => undoPreview(db, i),
    lasting: "Each answer keeps its old words back as its next version, and answers that went back to review stay there until someone approves them.",
    run: (i, { db, principal }) => {
      const r = undoFactWording(db, { batch_id: i.batch_id, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message } : nope(r.message);
    },
  }),

  /** A figure dismissed: it is never proposed again. */
  fact_dismiss_proposal: defineAction({
    name: "fact_dismiss_proposal",
    title: "Dismiss a proposed figure",
    describe: "Dismisses a figure the library states often, so Facts never proposes it as a fact again.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ key: z.string().min(1).describe("The proposed figure's key, from Facts (library_proposes[].key).") }),
    refresh: everywhere,
    preview: (i, { db }) => dismissPreview(db, i),
    lasting: "The figure is never proposed as a fact again.",
    run: (i, { db, principal }): Said => dismissProposal(db, { key: i.key, actor_id: principal.actor_id }),
  }),
};
