import { ADD_TRUST, ONLY_A_PERSON_APPROVES } from "./add-trust";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview, type PersonField } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { judge } from "@/lib/ai-gateway/judge";
import { decideProposed, pageDecision } from "@/lib/changes/proposed";
import type { Db } from "@/lib/domain/db";
import { content_items, people } from "@/lib/domain/schema";
import { APPROVED_TRUST } from "@/lib/retrieve/trust";
import { isRetired } from "@/lib/domain/trust-sets";
import { emailLink, linkNote } from "@/lib/email/send";
import { emailOn } from "@/lib/email/setting";
import { decideFactEdits, factEdits } from "@/lib/facts/edits";
import { domainTagsFor } from "@/lib/retrieve/domains";
import { keepSeparate } from "@/lib/retrieve/refine";
import { createReviewRequest } from "@/lib/review/review-links";
import { endOfDayOrNull } from "@/lib/time/zone";
import { mayEdit } from "@/lib/auth/may";
import { bulkAssignOwner, bulkRetag, bulkSetReviewDate, bulkTrustDecision, undoBulkChange, BULK_TRUST_CHOICES, BULK_TRUST_SPEC, TAG_FIELDS, type TagField } from "./bulk";
import { TAG_VALUES } from "./bulk-choices";
import { cleanupStatus, latestCleanupJob, startCleanup } from "./cleanup-run";
import { comparePair, resolvePair } from "./compare";
import { createContentItem, editContentItem } from "./edit";
import { decideEditProposal, editProposals, lastEditSweep, runEditProposalSweep } from "./edit-proposals";
import { acceptSuggestions, editAndApprove, openSuggestions, replaceEntry, setEntryRecheck, setEntryTags, setEntryType, SETTABLE_TYPES } from "./entry-acts";
import { decideCandidate, inboxReadEstimate, libraryInbox, readInboxMatches } from "./inbox";
import { decideCandidates, undoCandidateBatch } from "./inbox-decide";
import { undoDocumentBatch } from "./document-batch-undo";
import { holdOf } from "./inbox-hold";
import { sentBidsToAdd, setBidSkipped, skippedBids } from "./sent-bids";
import { batchSummary, confirmApprovals, othersApprovals, takenFromRfps, undoCarry } from "./carry";
import { assignContentOwner, assignContentWriter } from "./owner";
import { archiveView, assignView, checkArchive, checkAssign, checkView, cleanParams, listViews, saveView, VIEW_NAME_MAX, type ViewActor } from "./views";
import { acceptEveryOwnerSuggestion, acceptOwnerSuggestions, everySuggested, suggestedEntries } from "./owner-suggest";
import { createReviewPacket } from "./recheck-packets";
import { applyReplace, previewReplace } from "./replace";
import { RESTRICTED_REASONS, restrictedOf, restrictedWords, setRestricted } from "./restricted";
import { oneClientMark, oneClientRead, setOneClient } from "./one-client";
import { DOCUMENT_ENTITIES, planDocumentDetails, setDocumentDetails, type DocumentEntity } from "./document-details";
import { ENTRY_CYCLE_CHOICES, isEntryCycleChoice } from "./review-cadence";
import { NEVER } from "./keeping-terms";
import { undoKeeping } from "./keeping";

import { isJobLive } from "@/lib/extract/jobs";
import { reviewDateIso } from "./bulk";
import { verdictsFor } from "./expert-verdicts";
import { ENTRY_CHOICES, entryChoiceSpec } from "./trust-decision";
import { recordTrustDecisionCore } from "./trust-decision-record";
import { entryVerdict, trustLead } from "./trust-lead";

/**
 * The Library's acts, defined once: an entry's page, the Library's bulk
 * changes, its Inbox, owners and review queue. None belongs to an RFP, so none has a closed check.
 *
 * - An entry's own fields (owner, topics, line of business, type, recheck, restricted mark, one-client
 *   mark, a document's date, entity and person, words)
 *   and the bulk changes of owner, tags and review date run, and Undo this turn takes them back
 *   (`./library-undo`).
 * - What can't be taken back goes on a card a person presses: a new entry, a fold undone, the edit
 *   sweep, the Inbox's decisions, find and replace, and the two paid reads (cleanup, Jev's read).
 * - Every trust decision is a person's word on the ledger (rule 12: AI never approves), so it is a
 *   confirm act, and so is a review link, which a person opens with no account.
 * - Deciding a proposed change and the bulk toast's own Undo are a person's, never Ask's.
 */

type Preview = ActionPreview | ActionRefusal;
type Item = typeof content_items.$inferSelect;
type Said = { ok: true; message: string };

const nope = (message: string) => refuse("invalid_input", message);
/** A library function's own refusal, in the one shape: a missing entry or a change that changes nothing refuses, never reads as done. */
const said = <R extends { ok: boolean; message: string }>(r: R): R | ActionRefusal => (r.ok ? r : nope(r.message));

const content_item_id = z.string().min(1).describe("The library entry's id, from the Library, the entry's page or app_search.");
const content_item_ids = z.array(z.string().min(1)).min(1, { error: "Choose the entries to change." }).describe("The library entries' ids, from the Library or app_search.");
const person_id = z.string().min(1).describe("A person's id, from the People list or app_search.");
const reason = z.string().nullish().describe("Why, in the person's words, or null for none.");
const due_at = z.string().nullish().describe("The date it is due, as YYYY-MM-DD, or null for none.");

const entryOf = (db: Db, id: string): Item | undefined => db.select().from(content_items).where(eq(content_items.content_item_id, id)).get();
const entriesOf = (db: Db, ids: readonly string[]): Item[] => {
  const unique = [...new Set(ids)];
  const out: Item[] = [];
  for (let i = 0; i < unique.length; i += 500) out.push(...db.select().from(content_items).where(inArray(content_items.content_item_id, unique.slice(i, i + 500))).all());
  return out;
};
const viewActor = (p: { actor_id: string; person_id: string; role: ViewActor["role"] }): ViewActor => ({ actor_id: p.actor_id, person_id: p.person_id, role: p.role });
const nameOf = (db: Db, id: string) => db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name;
const MISSING = "No such library item.";

/** An entry's title is a document's words until someone has reviewed it, so a card's sentence that names it comes back labelled. */
const fromOf = (items: readonly { trust_status: string }[]) => (items.some((i) => i.trust_status === "imported_unreviewed") ? { from: "library_import" as const } : {});
const entries = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "entry" : "entries"}`;
const titled = (i: Pick<Item, "title">) => quoted(i.title.trim());
const isApproved = (trust: string) => (APPROVED_TRUST as readonly string[]).includes(trust);
const entryPages = (id: string) => ["/content", `/content/${id}`];
const library = () => ["/content"];

/** Each picked entry at the fields a bulk change reads, so a press refuses `moved_on` once any of them moved. */
const versionsOf = (rows: readonly Item[], fields: (r: Item) => unknown[]) => Object.fromEntries(rows.map((r) => [`content_items:${r.content_item_id}`, digest(...fields(r))]));
const sample = (rows: readonly Item[]) => rows.slice(0, 12).map((r) => r.title);

function ownerPreview(db: Db, i: { content_item_id: string; owner_id: string | null }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const owner = i.owner_id?.trim() || null;
  const name = owner ? nameOf(db, owner) : null;
  if (owner && !name) return nope("That person is not in the roster.");
  if ((item.owner_id ?? null) === owner) return nope("That is already the expert.");
  return {
    says: owner ? `Make ${name} the expert on ${titled(item)}` : `Clear the expert on ${titled(item)}`,
    shows: { entry: item.title, before: item.owner_id ? (nameOf(db, item.owner_id) ?? item.owner_id) : null, after: name },
    versions: { [`content_items:${item.content_item_id}`]: digest(item.owner_id) },
    ...fromOf([item]),
  };
}

/** D-554. The writer keeps the entry up to date; one person, or nobody. */
function writerPreview(db: Db, i: { content_item_id: string; writer_id: string | null }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const writer = i.writer_id?.trim() || null;
  const name = writer ? nameOf(db, writer) : null;
  if (writer && !name) return nope("That person is not in the roster.");
  if ((item.writer_id ?? null) === writer) return nope("That is already the writer.");
  return {
    says: writer ? `Make ${name} the writer of ${titled(item)}` : `Clear the writer of ${titled(item)}`,
    shows: { entry: item.title, before: item.writer_id ? (nameOf(db, item.writer_id) ?? item.writer_id) : null, after: name },
    versions: { [`content_items:${item.content_item_id}:writer`]: digest(item.writer_id) },
    ...fromOf([item]),
  };
}

const FIELD_WORDS: Record<TagField, string> = { topic: "topics", lob: "line of business" };

function tagsPreview(db: Db, i: { content_item_id: string; field: TagField; values: string[] }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const want = [...new Set(i.values)];
  const unknown = want.find((v) => !TAG_VALUES[i.field].includes(v));
  if (unknown) return nope(`"${unknown}" is not one of the ${i.field === "topic" ? "topics" : "lines of business"}.`);
  const before = item[TAG_FIELDS[i.field]] ?? [];
  if (want.length === before.length && want.every((v) => before.includes(v))) return nope("Nothing changed.");
  return {
    says: `Set the ${FIELD_WORDS[i.field]} of ${titled(item)} to ${want.length ? want.join(", ") : "none"}`,
    shows: { entry: item.title, before, after: want },
    versions: { [`content_items:${item.content_item_id}`]: digest(before) },
    ...fromOf([item]),
  };
}

function typePreview(db: Db, i: { content_item_id: string; content_type: string }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  if (!(SETTABLE_TYPES as readonly string[]).includes(item.content_type)) return nope("A document's type comes from its file.");
  if (item.content_type === i.content_type) return nope("Nothing changed.");
  return {
    says: `Make ${titled(item)} a ${i.content_type.replace(/_/g, " ")}`,
    shows: { entry: item.title, before: item.content_type, after: i.content_type },
    versions: { [`content_items:${item.content_item_id}`]: digest(item.content_type) },
    ...fromOf([item]),
  };
}

function suggestionsPreview(db: Db, i: { content_item_id: string }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const s = openSuggestions(item);
  if (!s.topic && !s.lob) return nope("No suggestions left to take.");
  const what = [s.topic ? `the topic ${s.topic}` : null, s.lob ? `the line of business ${s.lob}` : null].filter(Boolean).join(" and ");
  return {
    says: `Add the tagging pass's suggestion to ${titled(item)}: ${what}`,
    shows: { entry: item.title, topic: s.topic, lob: s.lob },
    versions: { [`content_items:${item.content_item_id}`]: digest(item.domain_tags, item.line_of_business_tags) },
    ...fromOf([item]),
  };
}

/** "none" clears a field; null or left out keeps it (the fact owner's convention). */
const NONE = "none";
const keepOrClear = (v: string | null | undefined) => (v === null || v === undefined ? undefined : v === NONE || v === "" ? null : v);

function recheckPreview(db: Db, i: { content_item_id: string; date?: string | null; cadence?: string | null }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  if (item.content_type === "attachment") return nope("A document renews from its valid-through date.");
  const date = keepOrClear(i.date);
  const cadence = keepOrClear(i.cadence);
  if (cadence && !isEntryCycleChoice(cadence)) return nope("Pick how often it is rechecked.");
  if (cadence === NEVER && date) return nope("An entry on Never has no next recheck date.");
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(new Date(reviewDateIso(date)).getTime()))) return nope("Choose a date.");
  const next = date === undefined ? undefined : date ? reviewDateIso(date) : null;
  const dateChanges = next !== undefined && next !== (item.next_review_due_at ?? null);
  const cadenceChanges = cadence !== undefined && cadence !== (item.review_cadence ?? null);
  if (!dateChanges && !cadenceChanges) return nope("Nothing changed.");
  const parts = [dateChanges ? (date ? `next recheck on ${date}` : "no next recheck date") : null, cadenceChanges ? (cadence === NEVER ? "not rechecked by date" : cadence ? `rechecked ${cadence.replace(/_/g, " ")}` : "checked again on its topics' schedule") : null];
  return {
    says: `Set ${titled(item)} to ${parts.filter(Boolean).join(", ")}`,
    shows: { entry: item.title, before: { date: item.next_review_due_at, cadence: item.review_cadence }, after: { date: next ?? item.next_review_due_at, cadence: cadence === undefined ? item.review_cadence : cadence } },
    versions: { [`content_items:${item.content_item_id}`]: digest(item.next_review_due_at, item.review_cadence) },
    ...fromOf([item]),
  };
}

function oneClientPreview(db: Db, i: { content_item_id: string; one_client: boolean | null }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const before = oneClientMark(item.metadata);
  if (i.one_client === null && !before) return nope("It already follows the tagging pass's read.");
  if (i.one_client !== null && before?.value === i.one_client) return nope(i.one_client ? "It is already marked as written for one client." : "It is already marked as general.");
  const read = oneClientRead(item.metadata, item.content_hash);
  return {
    says:
      i.one_client === null
        ? `Take your mark off ${titled(item)}, so it follows the tagging pass's read: ${read ? "written for one client, ranked lower in drafting" : "general"}`
        : i.one_client
          ? `Mark ${titled(item)} as written for one client, so drafting ranks it lower and takes only what holds for TSI in general`
          : `Mark ${titled(item)} as general, so drafting ranks it as usual`,
    shows: { entry: item.title, read: read ? "written for one client" : "general", before: before ? (before.value ? "one client" : "general") : null, after: i.one_client === null ? null : i.one_client ? "one client" : "general" },
    versions: { [`content_items:${item.content_item_id}`]: digest((item.metadata as Record<string, unknown>).one_client ?? null) },
    ...fromOf([item]),
  };
}

function documentPreview(db: Db, i: { content_item_id: string; valid_through?: string | null; entity?: string | null; person?: string | null }): Preview {
  const plan = planDocumentDetails(db, { content_item_id: i.content_item_id, valid_through: keepOrClear(i.valid_through), entity: (i.entity ?? undefined) as DocumentEntity | undefined, person: keepOrClear(i.person) });
  if (!plan.ok) return nope(plan.message);
  const { item, before, after } = plan;
  const parts = plan.changed.map((f) =>
    f === "valid_through" ? (after.valid_through ? `good through ${new Date(`${after.valid_through}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}` : "no expiry") : f === "entity" ? `for ${after.entity}` : after.person ? `about ${after.person}` : "about nobody in particular",
  );
  const expiry = after.trust_status !== before.trust_status ? (after.trust_status === "stale" ? "; that date has passed, so it reads as expired" : "; it no longer reads as expired") : "";
  return {
    says: `Set the document ${titled(item)} to ${parts.join(", ")}${expiry}`,
    shows: { document: item.title, before: { valid_through: before.valid_through, entity: before.entity, person: before.person }, after: { valid_through: after.valid_through, entity: after.entity, person: after.person } },
    versions: { [`content_items:${item.content_item_id}`]: digest(before.valid_through, before.entity, before.person, item.trust_status) },
    ...fromOf([item]),
  };
}

function restrictedPreview(db: Db, i: { content_item_id: string; restricted: boolean; reasons?: string[] | null }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const before = restrictedOf(item.metadata);
  const reasons = (i.reasons ?? []) as (typeof RESTRICTED_REASONS)[number][];
  if (i.restricted && !reasons.length) return nope("Choose what it holds.");
  if (!i.restricted && !before) return nope("It is not restricted.");
  if (i.restricted && before && before.reasons.length === reasons.length && reasons.every((r) => before.reasons.includes(r))) return nope("It is already restricted.");
  const m = item.metadata as Record<string, unknown>;
  return {
    says: i.restricted ? `Mark ${titled(item)} restricted: it holds ${restrictedWords({ reasons })}` : `Lift the restriction on ${titled(item)}, so drafts that cite it no longer say it is restricted`,
    shows: { entry: item.title, before: before?.reasons ?? [], after: i.restricted ? reasons : [] },
    versions: { [`content_items:${item.content_item_id}`]: digest(m.restricted ?? null, m.restricted_lifted ?? null) },
    ...fromOf([item]),
  };
}

/** Which of the two ways to save an entry's new words: saved alone, or saved and approved in one act. */
type EditAct = "save" | "save_and_approve";

function editPreview(db: Db, i: { content_item_id: string; title?: string | null; body: string; base_version?: number | null }, act: EditAct): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  if (i.base_version != null && i.base_version !== item.version) return nope(`Someone saved version ${item.version} while you were editing. Reload to see it, then edit again.`);
  const body = i.body.replace(/\r\n/g, "\n").trim();
  if (!body) return nope("An entry needs text.");
  const title = i.title?.trim() || item.title;
  if (title === item.title && body === item.content_text_or_reference) return nope("Nothing changed, so no version was written.");
  const approving = act === "save_and_approve";
  if (approving && !isApproved(item.trust_status)) return nope("Only an approved entry can be saved and approved in one step.");
  const back = !approving && isApproved(item.trust_status) ? ", and send it back to review until someone approves the new words" : "";
  return {
    // On Ask's card, the new words are Ask's wording, shown beside their source: the sentence names the act and the entry.
    says: `${approving ? "Save and approve" : "Save"} new words for ${titled(item)} as version ${item.version + 1}${approving ? ", as worded on this card" : ""}${back}`,
    shows: { entry: item.title, before: item.content_text_or_reference, after: body, ...(title !== item.title ? { title } : {}) },
    versions: { [`content_items:${item.content_item_id}`]: item.version },
    ...fromOf([item]),
  };
}

function bulkOwnerPreview(db: Db, i: { content_item_ids: string[]; owner_id: string | null }): Preview {
  const owner = i.owner_id?.trim() || null;
  const name = owner ? nameOf(db, owner) : null;
  if (owner && !name) return nope("That person is not in the roster.");
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope(MISSING);
  const todo = rows.filter((r) => (r.owner_id ?? null) !== owner);
  if (!todo.length) return nope(owner ? `${name} already owns ${rows.length === 1 ? "it" : "all of them"}.` : "None of them has an owner to clear.");
  return {
    says: owner ? `Make ${name} the owner of ${entries(todo.length)}` : `Clear the owner of ${entries(todo.length)}`,
    shows: { entries: sample(todo), more: Math.max(0, todo.length - 12), left: rows.length - todo.length },
    versions: versionsOf(rows, (r) => [r.owner_id]),
    ...fromOf(todo),
  };
}

function bulkTagsPreview(db: Db, i: { content_item_ids: string[]; field: TagField; add?: string[] | null; remove?: string[] | null }): Preview {
  const add = [...new Set(i.add ?? [])];
  const remove = new Set(i.remove ?? []);
  if (!add.length && !remove.size) return nope("Choose what to add or remove.");
  const unknown = [...add, ...remove].find((v) => !TAG_VALUES[i.field].includes(v));
  if (unknown) return nope(`"${unknown}" is not one of the ${i.field === "topic" ? "topics" : "lines of business"}.`);
  if (add.some((v) => remove.has(v))) return nope("The same value cannot be added and removed.");
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope(MISSING);
  const column = TAG_FIELDS[i.field];
  const todo = rows.filter((r) => {
    const before = r[column] ?? [];
    return add.some((v) => !before.includes(v)) || before.some((v) => remove.has(v));
  });
  if (!todo.length) return nope("Nothing changed: every entry already reads that way.");
  const what = [add.length ? `add ${add.join(", ")}` : null, remove.size ? `take off ${[...remove].join(", ")}` : null].filter(Boolean).join(" and ");
  return {
    says: `On ${entries(todo.length)}, ${what} as ${FIELD_WORDS[i.field]}`,
    shows: { entries: sample(todo), more: Math.max(0, todo.length - 12), add, remove: [...remove] },
    versions: versionsOf(rows, (r) => [r[column]]),
    ...fromOf(todo),
  };
}

function bulkDatePreview(db: Db, i: { content_item_ids: string[]; date: string | null }): Preview {
  if (i.date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(i.date) || Number.isNaN(new Date(reviewDateIso(i.date)).getTime()))) return nope("Choose a date.");
  const next = i.date ? reviewDateIso(i.date) : null;
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope(MISSING);
  const todo = rows.filter((r) => (r.next_review_due_at ?? null) !== next);
  if (!todo.length) return nope("Nothing changed: every entry already has that date.");
  return {
    says: i.date ? `Set the next review date of ${entries(todo.length)} to ${i.date}` : `Clear the next review date of ${entries(todo.length)}`,
    shows: { entries: sample(todo), more: Math.max(0, todo.length - 12) },
    versions: versionsOf(rows, (r) => [r.next_review_due_at]),
    ...fromOf(todo),
  };
}

function suggestedPreview(db: Db, i: { person_id: string; content_item_ids?: string[] | null }): Preview {
  const name = nameOf(db, i.person_id);
  if (!name) return nope("That person is not in the roster.");
  if (i.content_item_ids && !i.content_item_ids.length) return nope("Choose at least one entry.");
  const only = i.content_item_ids ? new Set(i.content_item_ids) : null;
  const picked = suggestedEntries(db, i.person_id).filter((s) => !only || only.has(s.id));
  if (!picked.length) return nope("Nothing left to assign to them.");
  return {
    says: `Make ${name} the owner of ${entries(picked.length)} the expert map suggests for them`,
    shows: { entries: picked.slice(0, 12).map((p) => p.title), more: Math.max(0, picked.length - 12) },
    versions: Object.fromEntries(picked.map((p) => [`content_items:${p.id}`, digest(null)])),
    ...fromOf(entriesOf(db, picked.map((p) => p.id))),
  };
}

function everySuggestedPreview(db: Db): Preview {
  const picked = everySuggested(db);
  if (!picked.length) return nope("Every entry the expert map covers has an owner.");
  const byPerson = new Map<string, { name: string; n: number }>();
  for (const p of picked) byPerson.set(p.person_id, { name: p.name, n: (byPerson.get(p.person_id)?.n ?? 0) + 1 });
  const groups = [...byPerson.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  const experts = `${groups.length.toLocaleString("en-US")} ${groups.length === 1 ? "expert" : "experts"}`;
  return {
    says: `Make ${experts} the owners of the ${entries(picked.length)} the expert map suggests for them`,
    shows: { owners: groups.slice(0, 12).map((g) => `${g.name}: ${entries(g.n)}`), more: Math.max(0, groups.length - 12) },
    versions: Object.fromEntries(picked.map((p) => [`content_items:${p.id}`, digest(null)])),
    ...fromOf(entriesOf(db, picked.map((p) => p.id))),
  };
}

function keepSeparatePreview(db: Db, i: { content_item_id: string }): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  const of = (item.metadata as { refine?: { duplicate_of?: string } }).refine?.duplicate_of;
  if (!of) return nope("This entry is not folded into another.");
  const into = entryOf(db, of);
  return {
    says: `Keep ${titled(item)} separate from ${into ? titled(into) : "the answer it was folded into"}, so drafting can use it again`,
    versions: { [`content_items:${item.content_item_id}`]: digest(item.metadata.refine ?? null) },
    ...fromOf([item, ...(into ? [into] : [])]),
  };
}

const SOURCE_WORDS = { approved_answer: "approved answer", shipped_answer: "answer from a sent proposal", sme_answer: "expert's answer" } as const;

function inboxManyPreview(db: Db, i: { ids: string[]; as: "add" | "reject"; anyway?: boolean | null }): Preview {
  const picked = new Set(i.ids);
  const cs = libraryInbox(db).open.filter((c) => picked.has(c.id));
  if (!cs.length) return nope("Those answers were already decided, or they are no longer offered.");
  const look = i.as === "add" && !i.anyway ? cs.filter((c) => holdOf(c)).length : 0;
  const n = (x: number) => `${x.toLocaleString("en-US")} ${x === 1 ? "answer" : "answers"}`;
  const says =
    i.as === "reject"
      ? `Reject ${n(cs.length)} from From RFPs; the library stays as it is`
      : `Add ${n(cs.length - look)} to the library, in review${look ? `; ${look.toLocaleString("en-US")} wait for a look first` : ""}`;
  return {
    says,
    shows: { answers: cs.slice(0, 20).map((c) => c.question) },
    versions: { "inbox:many": digest(...cs.map((c) => `${c.id}:${c.match?.content_item_id ?? ""}:${c.match?.version ?? ""}`)) },
  };
}

function inboxPreview(db: Db, i: { candidate_id: string; as: "new" | "update" | "dismiss"; text?: string | null; title?: string | null }): Preview {
  const c = libraryInbox(db).open.find((x) => x.id === i.candidate_id);
  if (!c) return nope("That answer was already decided, or it is no longer approved.");
  if (i.as === "update" && !c.match) return nope("There is no close entry to update. Add it as a new entry.");
  const what = SOURCE_WORDS[c.source];
  const says =
    i.as === "dismiss"
      ? `Reject the ${what} for ${quoted(c.question)}; the library stays as it is`
      : i.as === "update"
        ? `Save the ${what} as version ${c.match!.version + 1} of ${quoted(c.match!.title)}, in review`
        : `Add the ${what} to the library as a new entry, ${quoted(i.title?.trim() || c.question)}, unreviewed`;
  return {
    says,
    shows: { question: c.question, words: i.text ?? c.text, ...(i.as === "update" ? { entry: c.match!.title, before: c.match!.body } : {}) },
    versions: { [`inbox:${c.id}`]: digest(c.text, c.match?.content_item_id ?? null), ...(c.match ? { [`content_items:${c.match.content_item_id}`]: c.match.version } : {}) },
    ...(c.source === "sme_answer" ? { from: "expert_reply" as const } : {}),
  };
}

function repeatedPreview(db: Db, i: { proposal_id: string; as: "accept" | "dismiss" }): Preview {
  const p = editProposals(db).proposals.find((x) => x.id === i.proposal_id);
  if (!p) return nope("That edit was already decided, or the entry no longer reads that way.");
  return {
    says: i.as === "accept" ? `Change ${quoted(p.from)} to ${quoted(p.to)} in ${quoted(p.title)}, saved as version ${p.version + 1}` : `Reject the edit to ${quoted(p.title)}; the entry stays as it is`,
    shows: { entry: p.title, from: p.from, to: p.to, answers: p.answers, rfps: p.rfps },
    versions: { [`content_items:${p.content_item_id}`]: p.version, [`inbox:${p.id}`]: digest(p.from, p.to) },
    ...(p.trust_status === "imported_unreviewed" ? { from: "library_import" as const } : {}),
  };
}

function carryUndoPreview(db: Db, i: { content_item_id: string; version: number }): Preview {
  const t = takenFromRfps(db).find((x) => x.content_item_id === i.content_item_id && x.version === i.version);
  if (!t) return nope("That version did not come from an RFP approval in the last month.");
  if (!t.current) return nope(`${quoted(t.title)} has changed since, so version ${t.version} stays.`);
  if (t.added)
    return {
      says: `Archive ${quoted(t.title)}, the entry the library added from ${t.label} in ${t.rfp_name}, so drafting no longer uses it`,
      shows: { entry: t.title, took_from: `${t.label} in ${t.rfp_name}`, approved_by: t.by },
      versions: { [`content_items:${t.content_item_id}`]: t.version },
    };
  return {
    says: `Put back the words ${quoted(t.title)} had before version ${t.version}, saved as version ${t.version + 1}`,
    shows: { entry: t.title, took_from: `${t.label} in ${t.rfp_name}`, approved_by: t.by },
    versions: { [`content_items:${t.content_item_id}`]: t.version },
  };
}

function carryConfirmPreview(db: Db, i: { person_id: string; rfp_id: string }, actor_id: string): Preview {
  const b = othersApprovals(db, actor_id).find((x) => x.person_id === i.person_id && x.rfp_id === i.rfp_id);
  if (!b) return nope("There is nothing from that person on that RFP for you to confirm.");
  return {
    says: `Confirm the ${b.items.length === 1 ? "answer" : `${b.items.length} answers`} ${b.approver} approved in ${b.rfp_short}, so the library takes ${batchSummary(b.items)}`,
    shows: { approved_by: b.approver, rfp: b.rfp_short, answers: b.items.map((x) => x.label), takes: batchSummary(b.items) },
    versions: { [`carry:${b.person_id}:${b.rfp_id}`]: digest(b.items.map((x) => [x.response_item_id, x.kind])) },
  };
}

function factEditsPreview(db: Db, i: { ids: string[]; as: "accept" | "dismiss" }): Preview {
  const byId = new Map(factEdits(db).flatMap((g) => g.edits.map((e) => [e.id, { e, g }] as const)));
  const picked = i.ids.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
  if (!picked.length) return nope("Those edits were already decided, or the answers no longer say that.");
  const g = picked[0].g;
  return {
    says:
      i.as === "accept"
        ? `Update ${picked.length === 1 ? quoted(picked[0].e.title) : `${picked.length} answers`} to the registry's value for ${g.label}, ${g.value_text}, each as its next version`
        : `Reject ${picked.length === 1 ? "the edit" : `${picked.length} edits`} to the registry's value for ${g.label}; the answers stay as they are`,
    shows: { fact: g.label, value: g.value_text, edits: picked.map(({ e }) => ({ entry: e.title, from: e.from, to: e.to })) },
    versions: Object.fromEntries(picked.map(({ e }) => [`content_items:${e.content_item_id}`, e.version])),
    ...(picked.some(({ e }) => e.trust_status === "imported_unreviewed") ? { from: "library_import" as const } : {}),
  };
}

function replacePreviewCard(db: Db, i: { find: string; replace: string; matchCase?: boolean | null; wholeWord?: boolean | null; titles?: boolean | null; items: Array<{ id: string; version: number }> }): Preview {
  const opts = { find: i.find, replace: i.replace, matchCase: !!i.matchCase, wholeWord: !!i.wholeWord, titles: !!i.titles };
  const p = previewReplace(db, { ...opts, ids: i.items.map((x) => x.id) });
  if ("error" in p) return nope(p.error);
  const wanted = new Map(i.items.map((x) => [x.id, x.version]));
  const hits = p.matches.filter((m) => wanted.has(m.id));
  if (!hits.length) return nope("Nothing changed.");
  const back = hits.filter((m) => m.approved).length;
  const summary = i.replace.trim() ? `Replace ${quoted(i.find.trim())} with ${quoted(i.replace.trim())}` : `Remove ${quoted(i.find.trim())}`;
  return {
    says: `${summary} in ${entries(hits.length)}, each as its next version${back ? `; ${entries(back)} approved go back to review` : ""}`,
    shows: { matches: hits.slice(0, 12).map((m) => ({ entry: m.title, ...m.context })), more: Math.max(0, hits.length - 12) },
    // The versions the person picked from: an entry saved since reads as moved on at the press.
    versions: Object.fromEntries(i.items.map((x) => [`content_items:${x.id}`, x.version])),
    ...fromOf(hits.map((m) => ({ trust_status: m.trust }))),
  };
}

/** The statuses the review queue holds (`reviewQueue`): sent back to review, stale, or never reviewed. */
const WAITING = new Set<string>(["review_needed", "stale", "imported_unreviewed"]);
const NOT_QUEUED = "That entry is not in this queue any more.";

/**
 * A person's trust decision on one entry, drawn without their choice, note or conditions: the entry, its
 * standing, and what the page's form shows above the choices (`trustLead`). The entry's page decides any entry, a retired one
 * included; the review queue only one waiting on a decision. Only the entry's page shows an expert's verdict as a suggestion.
 */
function trustPreview(db: Db, i: { content_item_id: string }, on: "entry" | "review"): Preview {
  const item = entryOf(db, i.content_item_id);
  if (!item) return nope(MISSING);
  if (on === "review" && !WAITING.has(item.trust_status)) return nope(NOT_QUEUED);
  const lead = trustLead(db, item.content_item_id, on === "entry" ? entryVerdict(item, verdictsFor(db, item.content_item_id)) : null);
  // Only the choice the expert suggests and who said it: the card marks it, and never picks it or fills their words.
  const suggested = lead.suggested ? { choice: lead.suggested.choice, from: lead.suggested.from } : null;
  return {
    says: `Record a trust decision on ${titled(item)} under your name`,
    versions: { [`content_items:${item.content_item_id}`]: digest(item.trust_status, item.version, lead.checks, suggested) },
    ...(suggested ? { offers: { choice: { suggested: suggested.choice } } } : {}),
    form: { checks: lead.checks, suggested },
    ...fromOf([item]),
  };
}

function bulkTrustPreview(db: Db, i: { content_item_ids: string[]; choice: string }): Preview {
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope(MISSING);
  const spec = BULK_TRUST_SPEC[i.choice as (typeof BULK_TRUST_CHOICES)[number]];
  const todo = rows.filter((r) => r.trust_status !== spec.to);
  if (!todo.length) return nope("Nothing changed: every entry already has that status.");
  return { says: `${spec.act}: ${entries(todo.length)}`, shows: { entries: sample(todo) }, versions: versionsOf(rows, (r) => [r.trust_status, r.version]), ...fromOf(todo) };
}

/** An entry retired as replaced by a newer one, from its trust sheet: why is the person's, and the sheet offers it only on an entry in use. */
function replacePreviewEntry(db: Db, i: { content_item_id: string; replacement_id: string }): Preview {
  if (i.content_item_id === i.replacement_id) return nope("Choose a different entry: an entry cannot replace itself.");
  const item = entryOf(db, i.content_item_id);
  const newer = entryOf(db, i.replacement_id);
  if (!item || !newer) return nope(MISSING);
  if (isRetired(item.trust_status)) return nope("This entry is already retired. Open it to change its trust status.");
  if (isRetired(newer.trust_status)) return nope("That entry is retired itself. Choose one in use.");
  return {
    says: `Retire ${titled(item)} as replaced by ${titled(newer)} under your name`,
    versions: { [`content_items:${item.content_item_id}`]: digest(item.trust_status, item.title), [`content_items:${newer.content_item_id}`]: digest(newer.trust_status, newer.title) },
    ...fromOf([item, newer]),
  };
}

/**
 * Two entries compared side by side (D-072), drawn without how the person settles them. The compare page names each way by
 * its entries, so the card's choices do too (`offers.act`), in the page's words.
 */
function pairPreview(db: Db, i: { a: string; b: string }): Preview {
  const c = comparePair(db, i.a, i.b);
  if (!c) return nope("Those two entries cannot be compared.");
  if (c.retired) return nope("One of these entries is already retired. Open it to change its trust status.");
  const [a, b] = [quoted(c.a.title.trim()), quoted(c.b.title.trim())];
  const back = isApproved(c.a.trust_status) ? ", which goes back to review since the approval covered the old words," : "";
  return {
    says: `Decide ${a} and ${b}: keep one, keep both or merge them`,
    versions: { [`content_items:${c.a.id}`]: digest(c.a.version, c.a.trust_status), [`content_items:${c.b.id}`]: digest(c.b.version, c.b.trust_status) },
    offers: {
      act: {
        options: [
          { value: "keep_a", label: `Keep ${a}`, hint: `Retires ${b} as replaced by it.` },
          { value: "keep_b", label: `Keep ${b}`, hint: `Retires ${a} as replaced by it.` },
          { value: "keep_both", label: "Keep both", hint: "Stops the library check from pairing them. Nothing is deleted." },
          { value: "merge", label: "Write a merged version", hint: `Writes version ${c.a.version + 1} of ${a}${back} and retires ${b} as replaced by it.` },
        ],
      },
    },
    ...fromOf([c.a, c.b]),
  };
}

function linkPreview(db: Db, i: { content_item_ids: string[]; reviewer_person_id: string }): Preview {
  const rows = entriesOf(db, i.content_item_ids);
  if (!rows.length) return nope("Choose the entries to send.");
  const who = nameOf(db, i.reviewer_person_id);
  if (!who) return nope("Choose a reviewer from the roster.");
  return {
    says: `Send ${rows.length === 1 ? titled(rows[0]) : entries(rows.length)} to ${who} for review, one link, ${emailOn(db) ? "emailed" : "to paste"}`,
    // Every entry, for the card to list each one the person may uncheck.
    shows: { reviewer: who, entries: sample(rows), items: rows.map((r) => ({ id: r.content_item_id, label: r.title })) },
    versions: versionsOf(rows, (r) => [r.version]),
    ...fromOf(rows),
  };
}

const tagField = z.enum(["topic", "lob"]).describe("topic for the entry's topics, lob for its line of business.");
const words = {
  title: z.string().nullish().describe("The question or heading, or null to keep it."),
  body: z.string().describe("The entry's words, whole, as they should read."),
  note: z.string().nullish().describe("What changed and why, in the person's words, or null for none."),
  base_version: z.number().int().nullish().describe("The version the words were edited from, from the entry's page, or null for its current version."),
};
const trustChoice = { note: z.string().nullish().describe("The note the decision needs, in the person's words, or null for none."), conditions: z.string().nullish().describe("The conditions, for an approval with conditions, or null for none.") };

/**
 * The trust decision form's own fields, which only the person fills on Ask's always-human card, in the
 * order the form asks for them: the decision, the conditions once an approval with conditions is picked, then why. The
 * entry's page and the review queue offer the same six choices in its words; the run asks for the note where the choice or
 * the checks need one, as on the page.
 */
const TRUST_PERSON = [
  { name: "choice", label: "Decision", kind: "choice", required: true, options: ENTRY_CHOICES.map((c) => ({ value: c, label: entryChoiceSpec(c).label, hint: entryChoiceSpec(c).hint })) },
  { name: "conditions", label: "Conditions", required: true, when: { field: "choice", is: ["approve_conditions"] } },
  { name: "note", label: "Why (saved with your name)" },
] as const satisfies readonly PersonField<"choice" | "conditions" | "note">[];

export const LIBRARY_ACTIONS = {
  library_entry_set_owner: defineAction({
    name: "library_entry_set_owner",
    title: "Set a library entry's expert",
    describe: "Names the expert who gives a library entry its content and signs it off, or clears its expert.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({ content_item_id, owner_id: z.string().min(1).nullable().describe("The expert's id, from the People list or app_search, or null for no expert."), reason }),
    refresh: (i) => [...entryPages(i.content_item_id), "/content/owners"],
    preview: (i, { db }) => ownerPreview(db, i),
    run: (i, { db, principal }) => {
      const r = assignContentOwner(db, { content_item_id: i.content_item_id, owner_id: i.owner_id, actor_id: principal.actor_id, reason: i.reason ?? undefined });
      return r.ok ? ({ ok: true, message: r.owner_id ? "Expert saved." : "Expert cleared." } satisfies Said) : nope(r.message);
    },
  }),

  /** D-554. The writer keeps a library entry up to date: one person, or nobody. */
  library_entry_set_writer: defineAction({
    name: "library_entry_set_writer",
    title: "Set a library entry's writer",
    describe: "Names the writer who keeps a library entry up to date, or clears its writer.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({ content_item_id, writer_id: z.string().min(1).nullable().describe("The writer's id, from the People list or app_search, or null for no writer.") }),
    refresh: (i) => [...entryPages(i.content_item_id), "/content/owners"],
    preview: (i, { db }) => writerPreview(db, i),
    run: (i, { db, principal }) => {
      const r = assignContentWriter(db, { content_item_id: i.content_item_id, writer_id: i.writer_id, actor_id: principal.actor_id });
      return r.ok ? ({ ok: true, message: r.writer_id ? "Writer saved." : "Writer cleared." } satisfies Said) : nope(r.message);
    },
  }),

  /** D-264. A Library view saved under a name, with the person who works it. */
  library_view_save: defineAction({
    name: "library_view_save",
    title: "Save a Library view",
    describe: "Saves the Library's filters as a named view in its View menu, for whoever works it (a writer may name only themselves).",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "library_view_archive" },
    input: z.object({
      name: z.string().min(1).max(VIEW_NAME_MAX).describe("What the view is called in the View menu: \"ARM facts to check\"."),
      filters: z.record(z.string(), z.string()).describe("The Library's URL params the view keeps, as the Library page writes them: cleanup, trust, lob, topic, owner, type, origin, shelf, list, queue, sort."),
      assignee_id: z.string().min(1).nullable().describe("The person who works it, from the People list, or null for a view nobody is assigned."),
    }),
    refresh: () => ["/content"],
    preview: (i, { db, principal }) => {
      const refused = checkView(db, { name: i.name, params: i.filters, assignee_id: i.assignee_id }, viewActor(principal));
      if (refused) return nope(refused);
      const who = i.assignee_id ? nameOf(db, i.assignee_id) : null;
      return {
        says: who ? `Save the view “${i.name.trim()}” and assign it to ${who}` : `Save the view “${i.name.trim()}”`,
        shows: { name: i.name.trim(), filters: cleanParams(i.filters), assignee: who },
        versions: { [`library_views:${i.name.trim().toLowerCase()}`]: digest(i.name.trim().toLowerCase()) },
      };
    },
    lasting: "The view stays in the View menu until someone archives it.",
    run: (i, { db, principal }) => said(saveView(db, { name: i.name, params: i.filters, assignee_id: i.assignee_id }, viewActor(principal))),
  }),

  /** D-264. Who works a saved view. */
  library_view_assign: defineAction({
    name: "library_view_assign",
    title: "Assign a Library view",
    describe: "Gives a saved Library view to whoever works it, or nobody, keeping the entries' owners; a writer assigns only their own view, to themselves.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      view_id: z.string().min(1).describe("The view's id, from the Library's View menu."),
      assignee_id: z.string().min(1).nullable().describe("The person who works it, from the People list, or null for nobody."),
    }),
    refresh: () => ["/content"],
    preview: (i, { db, principal }) => {
      const refused = checkAssign(db, i, viewActor(principal));
      if (refused) return nope(refused);
      const view = listViews(db).find((v) => v.id === i.view_id)!;
      const who = i.assignee_id ? nameOf(db, i.assignee_id) : null;
      return {
        says: who ? `Assign the view “${view.name}” to ${who}` : `Take the view “${view.name}” off ${view.assigneeName ?? "its person"}`,
        shows: { view: view.name, before: view.assigneeName, after: who },
        versions: { [`library_views:${view.id}`]: digest(view.assigneeId) },
      };
    },
    lasting: "The view stays with that person until someone assigns it again.",
    run: (i, { db, principal }) => said(assignView(db, i, viewActor(principal))),
  }),

  /** D-264. Takes a view out of the View menu; Ask asks on a card first. The row is kept, archived. */
  library_view_archive: defineAction({
    name: "library_view_archive",
    title: "Archive a Library view",
    describe: "Takes a saved view out of the Library's View menu; it is kept, archived.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ view_id: z.string().min(1).describe("The view's id, from the Library's View menu.") }),
    refresh: () => ["/content"],
    preview: (i, { db, principal }) => {
      const refused = checkArchive(db, i, viewActor(principal));
      if (refused) return nope(refused);
      const view = listViews(db).find((v) => v.id === i.view_id)!;
      return { says: `Archive the view “${view.name}”`, shows: { view: view.name, assignee: view.assigneeName }, versions: { [`library_views:${view.id}`]: digest(view.assigneeId) } };
    },
    lasting: "The view leaves the View menu; its entries do not change.",
    run: (i, { db, principal }) => said(archiveView(db, i, viewActor(principal))),
  }),

  library_entry_set_tags: defineAction({
    name: "library_entry_set_tags",
    title: "Set a library entry's topics or line of business",
    describe: "Sets a library entry's topics, or its line of business, to exactly the values given; the entry stays where it is in review.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ content_item_id, field: tagField, values: z.array(z.string()).describe("Every value it should carry, from the Library's filters; an empty list for none.") }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => tagsPreview(db, i),
    run: (i, { db, principal }) => said(setEntryTags(db, { ...i, actor_id: principal.actor_id })),
  }),

  library_entry_set_type: defineAction({
    name: "library_entry_set_type",
    title: "Set a library entry's type",
    describe: "Sets what kind of answer a library entry is; a document's type comes from its file and is not changed.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ content_item_id, content_type: z.enum(SETTABLE_TYPES as unknown as [string, ...string[]]).describe("The entry's type.") }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => typePreview(db, i),
    run: (i, { db, principal }) => said(setEntryType(db, { ...i, actor_id: principal.actor_id })),
  }),

  library_entry_accept_suggestions: defineAction({
    name: "library_entry_accept_suggestions",
    title: "Take a library entry's suggested tags",
    describe: "Adds the topic and line of business the library's tagging pass suggested for an entry.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ content_item_id }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => suggestionsPreview(db, i),
    run: (i, { db, principal }) => said(acceptSuggestions(db, { ...i, actor_id: principal.actor_id })),
  }),

  library_entry_set_recheck: defineAction({
    name: "library_entry_set_recheck",
    title: "Set when a library entry is rechecked",
    describe: "Sets a library entry's next recheck date, how often it is checked again, or both.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({
      content_item_id,
      date: z.string().nullish().describe(`The next recheck date as YYYY-MM-DD, "${NONE}" to clear it, or null to keep it.`),
      cadence: z
        .enum([NONE, ...ENTRY_CYCLE_CHOICES] as unknown as [string, ...string[]])
        .nullish()
        .describe(`How often it is rechecked, "${NEVER}" for an entry that does not change and is not rechecked by date, "${NONE}" for its topics' schedule, or null to keep it.`),
    }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => recheckPreview(db, i),
    run: (i, { db, principal }) => {
      // The act's own id ties the cycle and the date it moved into one change, which the toast's Undo takes back whole.
      const r = setEntryRecheck(db, { content_item_id: i.content_item_id, date: keepOrClear(i.date), cadence: keepOrClear(i.cadence), actor_id: principal.actor_id, correlation_id: principal.correlation_id });
      return r.ok ? { ...r, undoable: true } : nope(r.message);
    },
  }),

  library_entry_set_restricted: defineAction({
    name: "library_entry_set_restricted",
    title: "Mark a library entry restricted, or lift the mark",
    describe: "Marks a library entry restricted, saying what it holds, so every draft that cites it says so; or lifts the mark.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      content_item_id,
      restricted: z.boolean().describe("true to mark it restricted, false to lift the mark."),
      reasons: z.array(z.enum(RESTRICTED_REASONS)).nullish().describe("What it holds, when marking it; null when lifting."),
    }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => restrictedPreview(db, i),
    run: (i, { db, principal }) => {
      const reasons = i.reasons ?? [];
      if (i.restricted && !reasons.length) return nope("Choose what it holds.");
      return said(setRestricted(db, { content_item_id: i.content_item_id, restricted: i.restricted, reasons, actor_id: principal.actor_id }));
    },
  }),

  library_entry_set_one_client: defineAction({
    name: "library_entry_set_one_client",
    title: "Mark a library entry as general or as written for one client",
    describe: "Says whether a library entry was written for one client, which drafting ranks lower, over the tagging pass's read, or takes that word off.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      content_item_id,
      one_client: z.boolean().nullable().describe("true if it was written for one client, false if it is general, null to take the mark off and follow the tagging pass's read."),
    }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => oneClientPreview(db, i),
    run: (i, { db, principal }) => said(setOneClient(db, { content_item_id: i.content_item_id, one_client: i.one_client, actor_id: principal.actor_id })),
  }),

  library_document_set_details: defineAction({
    name: "library_document_set_details",
    title: "Correct a library document's entity or person",
    describe: "Corrects the entity a library document is for, or the person it is about, which the importer read from its file name.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      content_item_id,
      entity: z.enum(DOCUMENT_ENTITIES).nullish().describe("TSI or TSI Canada, or null to keep it."),
      person: z.string().nullish().describe(`The person it is about, by name, "${NONE}" for nobody in particular, or null to keep it.`),
    }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => documentPreview(db, i),
    run: (i, { db, principal }) => said(setDocumentDetails(db, { content_item_id: i.content_item_id, entity: i.entity ?? undefined, person: keepOrClear(i.person), actor_id: principal.actor_id })),
  }),

  /** D-213: a new date can make an expired certificate read as current, so a person presses it. */
  library_document_set_valid_through: defineAction({
    name: "library_document_set_valid_through",
    title: "Set valid-through date",
    describe: "Sets the date a library document is good through, which the importer read from its file name, and its recheck date with it.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_id,
      valid_through: z.string().min(1).describe(`The date it is good through as YYYY-MM-DD, or "${NONE}" for no expiry.`),
    }),
    refresh: (i) => [...entryPages(i.content_item_id), "/rfps"],
    person: [],
    preview: (i, { db }) => documentPreview(db, i),
    lasting: "The document reads as good through that date, and current or expired by it, until a person changes it.",
    run: (i, { db, principal }) => said(setDocumentDetails(db, { content_item_id: i.content_item_id, valid_through: keepOrClear(i.valid_through), actor_id: principal.actor_id })),
  }),

  library_entry_edit: defineAction({
    name: "library_entry_edit",
    title: "Save new words for a library entry",
    describe: "Saves new words for a library entry as its next version; new words on an approved entry send it back to review.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ content_item_id, ...words }),
    refresh: (i) => entryPages(i.content_item_id),
    preview: (i, { db }) => editPreview(db, i, "save"),
    run: (i, { db, principal }) => {
      const r = editContentItem(db, { content_item_id: i.content_item_id, title: i.title ?? undefined, body: i.body, note: i.note ?? undefined, base_version: i.base_version ?? undefined, actor_id: principal.actor_id, entry_save: true });
      if (!r.ok) return nope(r.message);
      return { ok: true, message: r.demoted ? `Saved as version ${r.version}. It is back in review, since the approval covered the old words.` : `Saved as version ${r.version}.` } satisfies Said;
    },
  }),

  library_bulk_set_owner: defineAction({
    name: "library_bulk_set_owner",
    title: "Set the expert of several library entries",
    describe: "Names one expert for several library entries at once, or clears their expert.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({ content_item_ids, owner_id: z.string().min(1).nullable().describe("The expert's id, from the People list or app_search, or null for no expert."), reason }),
    refresh: library,
    preview: (i, { db }) => bulkOwnerPreview(db, i),
    run: (i, { db, principal }) => {
      const r = bulkAssignOwner(db, { ids: i.content_item_ids, owner_id: i.owner_id, reason: i.reason ?? undefined, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, batch_id: r.batch_id, undoable: true } : nope(r.message);
    },
  }),

  library_bulk_set_tags: defineAction({
    name: "library_bulk_set_tags",
    title: "Add or take off topics on several library entries",
    describe: "Adds or takes off topics, or lines of business, on several library entries at once.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      content_item_ids,
      field: tagField,
      add: z.array(z.string()).nullish().describe("Values to add, or null for none."),
      remove: z.array(z.string()).nullish().describe("Values to take off, or null for none."),
      reason,
    }),
    refresh: library,
    preview: (i, { db }) => bulkTagsPreview(db, i),
    run: (i, { db, principal }) => {
      const r = bulkRetag(db, { ids: i.content_item_ids, field: i.field, add: i.add ?? [], remove: i.remove ?? [], reason: i.reason ?? undefined, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, batch_id: r.batch_id, undoable: true } : nope(r.message);
    },
  }),

  library_bulk_set_review_date: defineAction({
    name: "library_bulk_set_review_date",
    title: "Set the next review date of several library entries",
    describe: "Sets, or clears, the next review date of several library entries at once.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({ content_item_ids, date: z.string().nullable().describe("The date as YYYY-MM-DD, or null to clear it."), reason }),
    refresh: library,
    preview: (i, { db }) => bulkDatePreview(db, i),
    run: (i, { db, principal }) => {
      const r = bulkSetReviewDate(db, { ids: i.content_item_ids, date: i.date, reason: i.reason ?? undefined, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, batch_id: r.batch_id, undoable: true } : nope(r.message);
    },
  }),

  library_owners_accept_suggestions: defineAction({
    name: "library_owners_accept_suggestions",
    title: "Take the expert map's suggestions for a person",
    describe: "Makes a person the expert on the library entries with no expert that the expert map suggests for them, or only the ones named.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({ person_id, content_item_ids: z.array(z.string().min(1)).nullish().describe("Only these suggested entries, from the Owners page, or null for every one.") }),
    refresh: () => ["/content", "/content/owners"],
    preview: (i, { db }) => suggestedPreview(db, i),
    run: (i, { db, principal }) => {
      const r = acceptOwnerSuggestions(db, { person_id: i.person_id, actor_id: principal.actor_id, content_item_ids: i.content_item_ids ?? undefined });
      return r.ok ? { ok: true as const, message: `${entries(r.assigned)} assigned.`, batch_id: r.batch_id } : nope(r.message);
    },
  }),

  library_owners_accept_every_suggestion: defineAction({
    name: "library_owners_accept_every_suggestion",
    title: "Take every expert the expert map suggests",
    describe: "Makes each person the expert on the library entries with no expert that the expert map suggests for them, every expert at once.",
    class: "do",
    who: "keeper",
    undo: "reversed",
    input: z.object({}),
    refresh: () => ["/content", "/content/owners"],
    preview: (_i, { db }) => everySuggestedPreview(db),
    run: (_i, { db, principal }) => {
      const r = acceptEveryOwnerSuggestion(db, { actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: `${entries(r.assigned)} assigned to ${r.people.toLocaleString("en-US")} ${r.people === 1 ? "expert" : "experts"}.`, batch_id: r.batch_id } : nope(r.message);
    },
  }),

  library_entry_create: defineAction({
    name: "library_entry_create",
    title: "Add a library entry",
    describe: "Adds a hand-written entry to the library, unreviewed, with topics read from its words.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ title: z.string().describe("The question or heading."), body: z.string().describe("The entry's words.") }),
    editable: ["title", "body"],
    refresh: library,
    preview: (i) => {
      if (!i.title.trim()) return nope("Give the entry a question or heading.");
      if (!i.body.trim()) return nope("An entry needs text.");
      return { says: `Add ${quoted(i.title.trim())} to the library, unreviewed`, shows: { title: i.title.trim(), words: i.body.trim() }, versions: { "content_items:new": digest(i.title.trim(), i.body.trim()) } };
    },
    lasting: "The new entry stays in the library, unreviewed; only a super admin deletes an entry.",
    run: (i, { db, principal }) => {
      const r = createContentItem(db, { title: i.title, body: i.body, domain_tags: domainTagsFor("", `${i.title} ${i.body}`), actor_id: principal.actor_id });
      if (!r.ok) return nope(r.message);
      return { ok: true as const, message: "Entry saved as version 1, unreviewed.", id: r.item.content_item_id };
    },
  }),

  library_entry_keep_separate: defineAction({
    name: "library_entry_keep_separate",
    title: "Keep a folded library entry separate",
    describe: "Takes a library entry back out of the answer it was folded into as a duplicate, so drafting can use it again.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ content_item_id }),
    refresh: () => ["/content"],
    preview: (i, { db }) => keepSeparatePreview(db, i),
    lasting: "The library's fold pass runs again over every answer, and what it folds or unfolds stays.",
    run: async (i, { db, principal }) => {
      const r = await keepSeparate(db, { content_item_id: i.content_item_id, actor_id: principal.actor_id });
      return r.ok ? ({ ok: true, message: "Kept separate. Drafting can use this answer again." } satisfies Said) : nope(r.message);
    },
  }),

  library_compare_edits: defineAction({
    name: "library_compare_edits",
    title: "Compare drafted answers with people's edits",
    describe: "Compares drafted answers with the words people left on them, now, and lists the edits worth making in the library entries they came from.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: () => ["/content", "/content/inbox"],
    preview: (_i, { db }) => ({ says: "Compare drafted answers with the words people left on them, now", versions: { "jobs:library_edit_sweep": digest(lastEditSweep(db)?.job_id ?? null) } }),
    lasting: "The edits it finds wait in the Inbox for a person to accept or reject.",
    run: async (_i, { db }) => ({ ok: true as const, message: (await runEditProposalSweep(db)).message }),
  }),

  library_inbox_decide: defineAction({
    name: "library_inbox_decide",
    title: "Decide an answer offered to the library",
    describe: "Adds an approved answer waiting in the library's Inbox as a new entry, saves it as the next version of the close entry, or rejects it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      candidate_id: z.string().min(1).describe("The answer's id, from the library's Inbox."),
      as: z.enum(["new", "update", "dismiss"]).describe("new to add it, update to save it as the close entry's next version, dismiss to reject it."),
      text: z.string().nullish().describe("Its words as they should go in, with any client's name taken out, or null for its words as they are."),
      title: z.string().nullish().describe("A new entry's question or heading, or null for the question it answered."),
      note: z.string().nullish().describe("Why it was rejected, or null for none."),
      trust: z.enum(ADD_TRUST).nullish().describe("A new entry's trust: approve_as_sent records the person's approval of words TSI sent, which only a person's press on the page may, or null to add it unreviewed."),
    }),
    editable: ["text", "title", "note"],
    refresh: () => ["/content", "/content/inbox"],
    preview: (i, { db }) => inboxPreview(db, i),
    run: (i, { db, principal }) => {
      if (i.trust === "approve_as_sent" && principal.via !== "button") return nope(ONLY_A_PERSON_APPROVES);
      const decision = i.as === "dismiss" ? ({ as: "dismiss", note: i.note ?? undefined } as const) : i.as === "update" ? ({ as: "update" } as const) : ({ as: "new", trust: i.trust ?? undefined } as const);
      const r = decideCandidate(db, { candidate_id: i.candidate_id, decision, actor_id: principal.actor_id, text: i.text ?? undefined, title: i.title ?? undefined, via: principal.via === "ask" ? "ask" : "app", pressed: principal.via === "button" });
      return r.ok ? { ok: true as const, message: r.message, id: r.content_item_id, demoted: r.demoted, batch_id: r.batch_id } : nope(r.message);
    },
  }),

  library_inbox_decide_many: defineAction({
    name: "library_inbox_decide_many",
    title: "Add or reject many answers offered to the library",
    describe: "Adds many answers waiting in From RFPs to the library, or rejects them all; an answer a person should look at first waits unless anyway is true.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      ids: z.array(z.string().min(1)).min(1).describe("The answers' ids, from From RFPs."),
      as: z.enum(["add", "reject"]).describe("add to put them in the library, reject to leave the library as it is."),
      note: z.string().nullish().describe("Why they were rejected, or null for none."),
      anyway: z.boolean().nullish().describe("true to add the answers that would wait for a look, which records that a person vouched for them; only a person on the page may, so null for no."),
      trust: z.enum(ADD_TRUST).nullish().describe("The new entries' trust: approve_as_sent records the person's approval of words TSI sent, which only a person's press on the page may, or null to add them unreviewed."),
    }),
    editable: ["note"],
    refresh: () => ["/content", "/content/inbox"],
    preview: (i, { db }) => inboxManyPreview(db, i),
    run: async (i, { db, principal }) => {
      // A vouch is a person's word on a claim, so only a press on the page gives it.
      if (i.anyway && principal.via !== "button") return nope("Only a person can add an answer that waits for a look, from its row in From RFPs.");
      if (i.trust === "approve_as_sent" && principal.via !== "button") return nope(ONLY_A_PERSON_APPROVES);
      const r = await decideCandidates(db, { ids: i.ids, as: i.as, note: i.note ?? undefined, anyway: i.anyway ?? false, trust: i.trust ?? undefined, actor_id: principal.actor_id, via: principal.via === "ask" ? "ask" : "app", pressed: principal.via === "button" });
      return r.ok ? { ok: true as const, message: r.message, id: r.batch_id, changed: r.changed, held: r.held } : nope(r.message);
    },
  }),

  library_inbox_undo: defineAction({
    name: "library_inbox_undo",
    title: "Undo a decision in From RFPs",
    describe: "Takes back one decision in From RFPs, alone or in a batch: a rejected answer is offered again, an added entry leaves the library, and an updated entry gets its words back. An entry that someone built on since stays, with why.",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ batch_id: z.string().min(1).describe("The decision's id, from the line that said what it did.") }),
    refresh: () => ["/content", "/content/inbox"],
    run: (i, { db, principal }) => {
      const r = undoCandidateBatch(db, principal, { batch_id: i.batch_id });
      return r.ok ? { ok: true as const, message: r.message } : nope(r.message);
    },
  }),

  /** D-639. One press of Add a document, several files or one, taken back at once. */
  library_document_batch_undo: defineAction({
    name: "library_document_batch_undo",
    title: "Undo adding documents",
    describe: "Takes back one press of Add a document: each document it added leaves the library. A document someone built on since stays, with why.",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ batch_id: z.string().min(1).describe("The press's id, from the line that said what it added.") }),
    refresh: () => ["/content", "/people"],
    run: (i, { db, principal }) => {
      const r = undoDocumentBatch(db, principal, { batch_id: i.batch_id });
      return r.ok ? { ok: true as const, message: r.message } : nope(r.message);
    },
  }),

  /** D-566 PR B. A sent bid that does not belong in the Library leaves Sent bids to add, or comes back. A record, never a gate: the bid is untouched. */
  library_sent_bid_skip: defineAction({
    name: "library_sent_bid_skip",
    title: "Skip a sent bid, or list it again",
    describe: "Takes a sent bid off Sent bids to add when its proposal does not belong in the Library, or puts a skipped bid back.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id: z.string().min(1).describe("The bid's RFP id, from Sent bids to add."),
      skip: z.boolean().describe("true to skip it, false to put a skipped bid back."),
      note: z.string().nullish().describe("Why it is skipped, or null for no note."),
    }),
    refresh: () => ["/content/inbox"],
    preview: (i, { db }) => {
      const skipped = skippedBids(db).has(i.rfp_id);
      const bid = i.skip ? sentBidsToAdd(db).find((b) => b.rfp_id === i.rfp_id) : null;
      if (i.skip && !bid) return refuse("moved_on", skipped ? "That bid is skipped already." : "That bid is not in Sent bids to add.");
      if (!i.skip && !skipped) return refuse("moved_on", "That bid is not skipped.");
      return { says: i.skip ? `Skip ${quoted(bid!.rfp_name)} in Sent bids to add` : "Put the bid back in Sent bids to add", shows: { rfp_id: i.rfp_id, skip: i.skip, note: i.note ?? null }, versions: { [`sent_bid:${i.rfp_id}`]: digest(skipped) } };
    },
    run: (i, { db, principal }) => {
      const r = setBidSkipped(db, principal, { rfp_id: i.rfp_id, skip: i.skip, note: i.note });
      return r.ok ? ({ ok: true, message: r.message } satisfies Said) : nope(r.message);
    },
  }),

  library_repeated_edit_decide: defineAction({
    name: "library_repeated_edit_decide",
    title: "Decide an edit people keep making",
    describe: "Accepts an edit people made to the same library words on several RFPs, as the entry's next version, or rejects it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      proposal_id: z.string().min(1).describe("The edit's id, from the library's Inbox."),
      as: z.enum(["accept", "dismiss"]).describe("accept to save it in the entry, dismiss to reject it."),
      note: z.string().nullish().describe("Why it was rejected, or null for none."),
    }),
    editable: ["note"],
    refresh: () => ["/content", "/content/inbox"],
    preview: (i, { db }) => repeatedPreview(db, i),
    lasting: "An accepted edit is the entry's next version, in review, and a rejected one stays rejected.",
    run: (i, { db, principal }) => {
      const decision = i.as === "dismiss" ? ({ as: "dismiss", note: i.note ?? undefined } as const) : ({ as: "accept" } as const);
      const r = decideEditProposal(db, { proposal_id: i.proposal_id, decision, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, id: r.content_item_id, demoted: r.demoted } : nope(r.message);
    },
  }),

  /** D-226. A version the library took from an RFP approval comes back out as a new version; nothing is deleted. */
  library_carry_undo: defineAction({
    name: "library_carry_undo",
    title: "Take back a version the library took from an RFP",
    describe: "Takes back what the library took from an answer approved on an RFP: the entry's earlier words come back as its next version, or an added entry is archived.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_id: z.string().min(1).describe("The entry's id, from the library's Inbox list of versions taken from RFPs."),
      version: z.number().int().positive().describe("The version it took, from the same list."),
    }),
    refresh: (i) => ["/content", "/content/inbox", `/content/${i.content_item_id}`],
    preview: (i, { db }) => carryUndoPreview(db, i),
    lasting: "The words from before stay the entry's current version, or the added entry stays archived; the taken words stay in its history.",
    run: (i, { db, principal }) => {
      const r = undoCarry(db, { content_item_id: i.content_item_id, version: i.version, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, id: i.content_item_id } : nope(r.message);
    },
  }),

  /** D-226 step 5. Someone else's approvals on one RFP, confirmed by a person the library trusts for them. */
  library_carry_confirm: defineAction({
    name: "library_carry_confirm",
    title: "Confirm answers someone else approved on an RFP",
    describe: "Takes the answers one person approved on an RFP into the library under the confirming person's name, as if they had approved them.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "library_carry_undo" },
    input: z.object({
      person_id: z.string().min(1).describe("The person who approved the answers, from the People list."),
      rfp_id: z.string().min(1).describe("The RFP's id, from the same page."),
      response_item_ids: z.array(z.string().min(1)).max(1000).nullish().describe("The answers the person was shown, so none approved since is taken; null for the batch as it stands."),
    }),
    closedOk: true,
    refresh: () => ["/content", "/content/inbox"],
    preview: (i, { db, principal }) => carryConfirmPreview(db, i, principal.actor_id),
    lasting: "The library keeps the versions and entries it took; each can be taken back from the From RFPs page.",
    run: (i, { db, principal }) => {
      const r = confirmApprovals(db, { person_id: i.person_id, rfp_id: i.rfp_id, actor_id: principal.actor_id, only: i.response_item_ids ?? undefined });
      return r.ok ? { ok: true as const, message: r.message, id: i.rfp_id } : nope(r.message);
    },
  }),

  library_fact_edits_decide: defineAction({
    name: "library_fact_edits_decide",
    title: "Decide answers that state a fact differently",
    describe: "Updates library answers that state a registry fact differently to the registry's value, each as its next version, or rejects the edits.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      ids: z.array(z.string().min(1)).min(1, { error: "Choose the edits." }).describe("The edits' ids, from the library's Inbox."),
      as: z.enum(["accept", "dismiss"]).describe("accept to update the answers, dismiss to reject the edits."),
      note: z.string().nullish().describe("Why they were rejected, or null for none."),
    }),
    editable: ["note"],
    refresh: () => ["/content", "/content/inbox"],
    preview: (i, { db }) => factEditsPreview(db, i),
    lasting: "Each updated answer is its entry's next version, in review, and rejected edits stay rejected.",
    run: (i, { db, principal }) => {
      const decision = i.as === "dismiss" ? ({ as: "dismiss", note: i.note ?? undefined } as const) : ({ as: "accept" } as const);
      return said(decideFactEdits(db, { ids: i.ids, decision, actor_id: principal.actor_id }));
    },
  }),

  library_replace_apply: defineAction({
    name: "library_replace_apply",
    title: "Find and replace words across library entries",
    describe: "Replaces words in the chosen library entries, each as its next version; approved entries that change go back to review.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({
      find: z.string().describe("The words to find."),
      replace: z.string().describe("The words to put in their place; empty to take them out."),
      matchCase: z.boolean().nullish().describe("true to match capitals exactly, or null to ignore them."),
      wholeWord: z.boolean().nullish().describe("true to match whole words only, or null to match inside words too."),
      titles: z.boolean().nullish().describe("true to change questions and headings too, or null for the words only."),
      items: z.array(z.object({ id: z.string().min(1), version: z.number().int() })).min(1, { error: "Choose the entries to change." }).describe("Each entry's id and the version it was read at, from the Library."),
      note: z.string().nullish().describe("Why, in the person's words, or null for none."),
    }),
    refresh: library,
    preview: (i, { db }) => replacePreviewCard(db, i),
    lasting: "Each changed entry keeps its new words as its next version, and approved ones stay in review until someone approves them.",
    run: (i, { db, principal }) => {
      const r = applyReplace(db, { find: i.find, replace: i.replace, matchCase: !!i.matchCase, wholeWord: !!i.wholeWord, titles: !!i.titles, items: i.items, note: i.note ?? undefined, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, batch_id: r.batch_id } : nope(r.message);
    },
  }),

  library_cleanup_run: defineAction({
    name: "library_cleanup_run",
    title: "Run the library cleanup",
    describe: "Starts the library's capped cleanup in the background: duplicates and answers that disagree, tags for changed entries, and dates flagged out of date.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: library,
    preview: async (_i, { db }) => {
      if (isJobLive(latestCleanupJob(db))) return nope("Library cleanup is already running.");
      const s = await cleanupStatus(db);
      const cost = s.next.usd === null ? "" : `, about ${s.next.usd < 0.01 ? "under $0.01" : `$${s.next.usd.toFixed(2)}`}`;
      return {
        says: `Run the library cleanup: check for duplicates, tag ${entries(s.next.entries)}${cost}, and read flagged dates again`,
        shows: { entries: s.next.entries, usd: s.next.usd, reread: s.reread },
        versions: { "jobs:library_cleanup": digest(latestCleanupJob(db)?.job_id ?? null) },
      };
    },
    lasting: "What the cleanup folds, tags and reads stays, and what it spends counts against your week.",
    run: (_i, { db, principal }) => said(startCleanup(db, undefined, principal.actor_id)),
  }),

  library_inbox_read: defineAction({
    name: "library_inbox_read",
    title: "Have the fact checker read the Inbox's close matches",
    describe: "Has the fact checker read the Inbox's close matches that word overlap cannot decide, up to 100 at a time.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({}),
    refresh: () => ["/content/inbox"],
    preview: (_i, { db }) => {
      const est = inboxReadEstimate(db);
      if (!est.calls) return nope("Nothing to read: every close match has been read.");
      return { says: `Have the fact checker read ${est.calls} close ${est.calls === 1 ? "match" : "matches"}, about $${est.usd.toFixed(2)}`, shows: est, versions: { "inbox:unread": libraryInbox(db).unread } };
    },
    lasting: "Each read is kept and reused, and what it spends counts against your week.",
    run: async (_i, { db }) => {
      const failed = nope("The fact checker could not read them just now. Try again in a minute.");
      try {
        const r = await readInboxMatches(db, (state, questions, opts) => judge(state, questions, opts, db), `inbox-read-${randomUUID()}`);
        if (!r.read && r.failed) return failed;
        return { ok: true as const, message: `Read ${r.read} close ${r.read === 1 ? "match" : "matches"}.${r.left ? ` ${r.left} left; read again to continue.` : ""}` };
      } catch {
        return failed;
      }
    },
  }),

  library_entry_decide_trust: defineAction({
    name: "library_entry_decide_trust",
    title: "Record a trust decision on a library entry",
    describe: "Records a person's trust decision on a library entry: approve, approve with conditions, send back to review, keep for reference, retire or reject.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_id: z.string().min(1).describe("The library entry's id: id on its page (/content/<id>), or from the Library or app_search."),
      choice: z.enum(ENTRY_CHOICES).describe("The decision."),
      ...trustChoice,
    }),
    refresh: (i) => [...entryPages(i.content_item_id), "/content/review"],
    person: TRUST_PERSON,
    form: "trust",
    preview: (i, { db }) => trustPreview(db, i, "entry"),
    run: (i, { db, principal }) => {
      const r = recordTrustDecisionCore(db, { content_item_id: i.content_item_id, choice: i.choice, actor_id: principal.actor_id, note: i.note, conditions: i.conditions });
      return { ok: r.ok, message: r.message };
    },
  }),

  library_entry_edit_approve: defineAction({
    name: "library_entry_edit_approve",
    title: "Record new words on an approved entry with their approval",
    describe: "Saves new words for an approved library entry and records the person's approval of them in the same act.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ content_item_id, ...words }),
    // An approved entry's words are TSI's record. Ask words them from a record it read; the card shows its
    // wording beside the words they came from, the person may change it, and why is theirs to say.
    person: [{ name: "note", label: "What changed and why, in your words" }],
    wording: [
      { name: "title", label: "Title", kind: "line" },
      { name: "body", label: "The entry's words" },
    ],
    refresh: (i) => [...entryPages(i.content_item_id), "/content/review"],
    preview: (i, { db }) => editPreview(db, i, "save_and_approve"),
    run: (i, { db, principal }) => {
      const r = editAndApprove(db, {
        content_item_id: i.content_item_id,
        title: i.title ?? undefined,
        body: i.body,
        note: i.note ?? undefined,
        base_version: i.base_version ?? undefined,
        actor_id: principal.actor_id,
        ...(principal.wording ? { via: "ask" as const, related_object_id: principal.wording.card } : {}),
      });
      return { ok: r.ok, message: r.message };
    },
  }),

  library_review_record: defineAction({
    name: "library_review_record",
    title: "Record a decision from the review queue",
    describe: "Records a person's trust decision on the library entry they are reading in the review queue.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_id: z.string().min(1).describe("The entry's id: open.id on To review (/content/review?id=<id>), or an id from its queue's entries."),
      choice: z.enum(BULK_TRUST_CHOICES).describe("The decision."),
      ...trustChoice,
    }),
    refresh: (i) => [...entryPages(i.content_item_id), "/content/review"],
    person: TRUST_PERSON,
    form: "trust",
    preview: (i, { db }) => trustPreview(db, i, "review"),
    run: (i, { db, principal }) => {
      const r = bulkTrustDecision(db, { ids: [i.content_item_id], choice: i.choice, note: i.note ?? undefined, conditions: i.conditions ?? undefined, actor_id: principal.actor_id, hold: false });
      return r.ok ? { ok: true as const, message: r.message.replace(/ 1 entry\./, "."), batch_id: r.batch_id } : { ok: false as const, message: r.message };
    },
  }),

  library_bulk_decide_trust: defineAction({
    name: "library_bulk_decide_trust",
    title: "Record a trust decision on several library entries",
    describe: "Records one trust decision on several library entries at once; entries the checks flag are left for their own page.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ content_item_ids, choice: z.enum(BULK_TRUST_CHOICES).describe("The decision."), ...trustChoice }),
    refresh: library,
    preview: (i, { db }) => bulkTrustPreview(db, i),
    run: (i, { db, principal }) => {
      const r = bulkTrustDecision(db, { ids: i.content_item_ids, choice: i.choice, note: i.note ?? undefined, conditions: i.conditions ?? undefined, actor_id: principal.actor_id });
      return r.ok ? { ok: true as const, message: r.message, batch_id: r.batch_id, held: r.held, undoable: true } : { ok: false as const, message: r.message };
    },
  }),

  library_entry_replace: defineAction({
    name: "library_entry_replace",
    title: "Record a library entry as replaced by a newer one",
    describe: "Retires a library entry as replaced by a newer entry, so drafting uses the newer one.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_id: z.string().min(1).describe("The entry to retire: id on its page (/content/<id>), or from the Library or app_search."),
      replacement_id: z.string().min(1).describe("The newer entry that replaces it, one in use: an entry's id from app_search or the Library's search (/content/search)."),
      note: z.string().nullish().describe("Why, in the person's words, or null for none."),
    }),
    refresh: (i) => [...entryPages(i.content_item_id), `/content/${i.replacement_id}`],
    // The trust sheet's "Replaced by a newer entry": why is the person's, and optional there.
    person: [{ name: "note", label: "Why (saved with your name)" }],
    preview: (i, { db }) => replacePreviewEntry(db, i),
    run: (i, { db, principal }) => {
      const r = replaceEntry(db, { content_item_id: i.content_item_id, replacement_id: i.replacement_id, note: i.note ?? undefined, actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  library_pair_resolve: defineAction({
    name: "library_pair_resolve",
    title: "Record how two compared entries are resolved",
    describe: "Resolves two library entries compared side by side: keep one and retire the other, keep both, or merge them.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      a: z.string().min(1).describe("The entry the comparison was opened from: a.id on Compare two answers (/content/<a>/compare/<b>). A merge writes its next version."),
      b: z.string().min(1).describe("The entry it was compared with: b.id on Compare two answers."),
      act: z.enum(["keep_a", "keep_b", "keep_both", "merge"]).describe("How to resolve them."),
      merged_text: z.string().nullish().describe("The merged words, for a merge, or null for the other acts."),
      // `resolvePair` hands it to the merge's edit, which refuses once the first entry is at another version; null skips that check.
      base_version: z.number().int().nullish().describe("The version of the first entry the merge was written against, a.version on Compare two answers, or null for none: Ask sends null, and its card refuses once either entry moves."),
    }),
    refresh: (i) => ["/content", `/content/${i.a}`, `/content/${i.b}`],
    // The compare page's buttons, which its preview names by the entries (`offers.act`); the merged answer once merging.
    person: [
      {
        name: "act",
        label: "How to resolve them",
        kind: "choice",
        required: true,
        options: [
          { value: "keep_a", label: "Keep this entry", hint: "Retires the other as replaced by it." },
          { value: "keep_b", label: "Keep the other entry", hint: "Retires this entry as replaced by it." },
          { value: "keep_both", label: "Keep both", hint: "Stops the library check from pairing them. Nothing is deleted." },
          { value: "merge", label: "Write a merged version", hint: "Writes this entry's next version and retires the other as replaced by it." },
        ],
      },
      { name: "merged_text", label: "Merged answer", required: true, when: { field: "act", is: ["merge"] } },
    ],
    preview: (i, { db }) => pairPreview(db, i),
    run: async (i, { db, principal }) => {
      const r = await resolvePair(db, { a: i.a, b: i.b, act: i.act, merged_text: i.merged_text ?? undefined, base_version: i.base_version ?? undefined, actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /** D-018: one entry's review link at its current version; with email on (D-142) the reviewer gets it by email. Trust doesn't change. */
  library_entry_review_link: defineAction({
    name: "library_entry_review_link",
    title: "Make a review link for a library entry",
    describe: "Makes a review link to one library entry at its current version for one reviewer, emailed when email is on; it never changes its trust.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_id,
      reviewer_person_id: z.string().min(1, { error: "Choose a reviewer." }).describe("The reviewer's id, from the People list."),
      requested_action: z.string().nullish().describe("What the reviewer should check, in the person's words, or null for a plain review."),
      due_at,
    }),
    refresh: (i) => [`/content/${i.content_item_id}`],
    person: [{ name: "requested_action", label: "What the reviewer should check" }],
    preview: (i, { db }) => linkPreview(db, { content_item_ids: [i.content_item_id], reviewer_person_id: i.reviewer_person_id }),
    run: async (i, { db, principal }) => {
      const result = createReviewRequest(db, { target_type: "content_item", target_id: i.content_item_id, reviewer_person_id: i.reviewer_person_id, requested_by: principal.actor_id, requested_action: i.requested_action ?? undefined, due_at: endOfDayOrNull(i.due_at) });
      if (!result.ok) return { ok: false as const, message: result.message };
      const r = result.request;
      const title = entryOf(db, i.content_item_id)?.title;
      const mailed = await emailLink(db, { kind: "library_review", person_id: r.reviewer_person_id, path: result.path, requested_by: r.requested_by, review_ids: [r.review_id], due_at: r.due_at, expires_at: r.expires_at, topic: title });
      // The link is the button's alone, under `path` (TOKEN_KEYS): `runAction` strips it for anyone else.
      return { ok: true as const, message: `Link made. ${linkNote(mailed, "Nothing was sent.")}`, path: result.path, expires_at: r.expires_at, emailed_to: mailed.sent ? mailed.to : null };
    },
  }),

  /** D-048: one packet link for one reviewer over every picked entry; with email on (D-142) it goes by email. */
  library_review_packet_send: defineAction({
    name: "library_review_packet_send",
    title: "Send library entries to one reviewer",
    describe: "Sends several library entries to one reviewer as one review link, emailed when email is on; it never changes their trust.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      content_item_ids,
      reviewer_person_id: z.string().min(1, { error: "Choose a reviewer." }).describe("The reviewer's id, from the People list."),
      note: z.string().describe("What the reviewer should check, in the person's words."),
      due_at,
    }),
    refresh: library,
    person: [{ name: "note", label: "What the reviewer should check", required: true }],
    items: "content_item_ids",
    // What the reviewer should check is the person's (`person`): the card is drawn without it, and the run refuses it empty.
    preview: (i, { db }) => linkPreview(db, i),
    run: async (i, { db, principal }) => {
      const note = i.note.trim().replace(/\.?$/, ".");
      if (note === ".") return { ok: false as const, message: "Say what the reviewer should check." };
      const due = endOfDayOrNull(i.due_at);
      const r = createReviewPacket(db, { content_item_ids: i.content_item_ids, reviewer_person_id: i.reviewer_person_id, requested_by: principal.actor_id, ask: (n, of) => `${note} It is ${n} of ${of} in this review.`, due_at: due });
      if (!r.ok) return { ok: false as const, message: r.message };
      const mailed = await emailLink(db, { kind: "library_review", person_id: i.reviewer_person_id, path: r.path, requested_by: principal.actor_id, review_ids: r.review_ids, count: r.count, due_at: due, expires_at: r.expires_at });
      return { ok: true as const, message: `One link for ${entries(r.count)}. ${linkNote(mailed, "Nothing was emailed.")}`, path: r.path, emailed_to: mailed.sent ? mailed.to : null };
    },
  }),

  /** Accepting or rejecting a proposed change to a library entry is the person's side of every show act, as `change_decide` is. */
  library_change_decide: defineAction({
    name: "library_change_decide",
    title: "Decide a proposed change to a library entry",
    class: "line",
    who: "writer",
    undo: "none",
    // The page's fields are picked one by one (`pageDecision`), so nothing else a request carries reaches the record.
    input: z.object({ change_id: z.string(), decision: z.string(), edited_text: z.unknown().optional().describe("The words as the person edited them, or null for the proposal as written."), seen_version: z.unknown().optional().describe("The version the person saw the proposal against, or null when not known.") }),
    refresh: library,
    run: (i, { db, principal }) => {
      const input = pageDecision(i);
      if (!input) return { ok: false, message: "A change is accepted or rejected." };
      const r = decideProposed(db, { ...input, rfp_id: null, actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),

  /** The bulk toast's own Undo, straight after a bulk change; Ask's is Undo this turn. It puts back trust decisions too. */
  library_bulk_undo: defineAction({
    name: "library_bulk_undo",
    title: "Undo a bulk change to the library",
    class: "line",
    // D-554: anyone signed in undoes a batch of experts or review dates; a batch with topics or trust decisions stays an editor's (undoBulkChange).
    who: "keeper",
    undo: "none",
    input: z.object({ batch_id: z.string().min(1) }),
    refresh: library,
    // A bulk batch has its own Undo; any other id is one entry's keeping change (its recheck cycle and date), taken back through the reversers.
    run: (i, { db, principal }) => (i.batch_id.startsWith("bulk-") ? undoBulkChange(db, { batch_id: i.batch_id, actor_id: principal.actor_id, may_edit: mayEdit(principal.role) }) : undoKeeping(db, principal, { batch_id: i.batch_id })),
  }),
};
