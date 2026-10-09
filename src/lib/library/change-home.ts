import { and, asc, eq, inArray, isNull, notInArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest, quoted } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { content_items, people, proposed_changes, rfp_opportunities } from "@/lib/domain/schema";
import { RETIRED_TRUST } from "@/lib/domain/trust-sets";
import type { Role } from "@/lib/auth/accounts";
import { citedOrder, stripMarkers } from "@/lib/export/word-tags";
import { actorName } from "@/lib/shell/people";
import { mayDecide as decideRule, propose, type Decider, type TextChange } from "@/lib/changes/proposed";
import { createContentItem, editContentItem } from "./edit";
import { applyChange, editChanges } from "./edit-proposals";

/**
 * Writer view W2: "Where should the change live?" Accepting a change to an answer can change
 * words the answer took from a library entry. The answer keeps the words either way; the entry
 * stays as it is unless the person chooses otherwise. A new variant joins the entry's answer
 * family (D-051) as needs review. Updating the entry writes its next version when the person
 * owns it or is a super admin; anyone else sends it to the owner as a proposed change.
 *
 * The entry's new words are the answer's change made in the entry (AI plan 4.3's word diff), so
 * an entry is touched only when the changed words appear in it. Nothing here asks a model.
 */

export interface TouchedEntry {
  content_item_id: string;
  title: string;
  owner_name: string | null;
  /** The person may write the entry's next version (its owner or a super admin). */
  can_update: boolean;
}

export type ChangeHome = "variant" | "update";

interface EntryRow {
  content_item_id: string;
  title: string;
  body: string;
  owner_id: string | null;
  version: number;
}

/** The entries an answer's change reaches, each with its words after the change. Pure. */
export function changedEntries(base: string, words: string, entries: EntryRow[]): Array<EntryRow & { next: string }> {
  const changes = editChanges(stripMarkers(base), stripMarkers(words));
  if (!changes.length) return [];
  return entries
    .map((e) => ({ ...e, next: changes.reduce((body, c) => applyChange(body, c), e.body) }))
    .filter((e) => e.next !== e.body);
}

function entriesCited(db: Db, ids: string[]): EntryRow[] {
  if (!ids.length) return [];
  return db
    .select({ content_item_id: content_items.content_item_id, title: content_items.title, body: content_items.content_text_or_reference, owner_id: content_items.owner_id, version: content_items.version })
    .from(content_items)
    .where(and(inArray(content_items.content_item_id, ids), notInArray(content_items.trust_status, [...RETIRED_TRUST])))
    .all();
}

/** What an accepted change to an answer did to its cited entries: the words it read against, and the words it saved. */
function acceptedChange(db: Db, change_id: string) {
  const c = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, change_id)).get();
  if (!c || c.target_type !== "response_item" || c.decision !== "accepted") return null;
  const words = c.edited_text ?? c.proposed_text;
  const cited = [...new Set([...citedOrder(c.base_text), ...citedOrder(words)])];
  return { change: c, words, rows: changedEntries(c.base_text, words, entriesCited(db, cited)) };
}

const isOwner = (owner: string | null, ids: readonly string[]) => !!owner && ids.includes(owner);

/** The entries an accepted change touched, for the choice under its card. Empty when it touched none. */
export function touchedEntries(db: Db, change_id: string, who: { ids: readonly string[]; role: Role }): TouchedEntry[] {
  const found = acceptedChange(db, change_id);
  if (!found?.rows.length) return [];
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  return found.rows.map((e) => ({
    content_item_id: e.content_item_id,
    title: e.title,
    owner_name: e.owner_id ? actorName(e.owner_id, roster) : null,
    can_update: who.role === "super_admin" || isOwner(e.owner_id, who.ids),
  }));
}

export type HomeResult = { ok: true; message: string; content_item_id?: string } | { ok: false; message: string };

/** The person's choice for one touched entry. "This RFP only" is the default and records nothing. */
export function placeChange(db: Db, input: { change_id: string; content_item_id: string; home: ChangeHome; actor_id: string; ids: readonly string[]; role: Role }): HomeResult {
  const found = acceptedChange(db, input.change_id);
  if (!found) return { ok: false, message: "That change isn't accepted on an answer, so it has no entry to place." };
  const entry = found.rows.find((e) => e.content_item_id === input.content_item_id);
  if (!entry) return { ok: false, message: "The entry no longer reads the words this change replaced." };
  const { change } = found;
  const why = change.reason ? `From an answer edit: ${change.reason}` : "From an answer edit on an RFP";

  if (input.home === "variant") {
    const item = db.select().from(content_items).where(eq(content_items.content_item_id, entry.content_item_id)).get()!;
    const lob = change.rfp_id ? db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, change.rfp_id)).get()?.lob : null;
    // The new entry and its place in the family land together. `db` for the create: it reindexes
    // search through the raw client on the same connection, so its own transaction is a savepoint here.
    const r = db.transaction((tx) => {
      const made = createContentItem(db, {
        title: item.title,
        body: entry.next,
        content_type: item.content_type,
        domain_tags: item.domain_tags,
        line_of_business_tags: [...new Set([...item.line_of_business_tags, ...(lob ? [lob] : [])])],
        actor_id: input.actor_id,
        note: why,
        origin: "rfp_answer",
        origin_ref: change.proposed_change_id,
      });
      if (!made.ok) return made;
      // D-051: the variant joins the entry's family, read against its main answer.
      const family = (item.metadata.family as { main_id?: string; size?: number } | undefined) ?? null;
      const main_id = family?.main_id ?? item.content_item_id;
      const at = new Date().toISOString();
      tx.update(content_items)
        .set({ metadata: { ...made.item.metadata, family: { main_id, size: (family?.size ?? 1) + 1, at }, variant_of: item.content_item_id } })
        .where(eq(content_items.content_item_id, made.item.content_item_id))
        .run();
      if (!family) tx.update(content_items).set({ metadata: { ...item.metadata, family: { main_id, size: 2, at } } }).where(eq(content_items.content_item_id, item.content_item_id)).run();
      return made;
    });
    if (!r.ok) return r;
    return { ok: true, message: `Added a variant of "${item.title}". It starts unreviewed.`, content_item_id: r.item.content_item_id };
  }

  if (input.role === "super_admin" || isOwner(entry.owner_id, input.ids)) {
    const r = editContentItem(db, { content_item_id: entry.content_item_id, body: entry.next, actor_id: input.actor_id, via: "app", base_version: entry.version, note: why, related_object_id: change.proposed_change_id });
    if (!r.ok) return r;
    return { ok: true, message: `Saved "${entry.title}" as version ${r.version}.${r.demoted ? " It's back in To review until someone approves these words." : ""}`, content_item_id: entry.content_item_id };
  }

  propose(db, {
    rfp_id: null,
    source: "writer",
    actor_id: input.actor_id,
    proposals: [{ target_type: "content_item", target_id: entry.content_item_id, base_version: entry.version, base_text: entry.body, current_version: entry.version, proposed_text: entry.next, reason: why, authors: [input.actor_id] }],
  });
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
  return { ok: true, message: `Sent to ${entry.owner_id ? actorName(entry.owner_id, roster) : "the Library"} to accept. The entry stays as it is until then.`, content_item_id: entry.content_item_id };
}

/** Changes waiting on one entry, oldest first, for its page: what a writer sent from an answer, or an edited copy from Word. */
export function waitingOnEntry(db: Db, content_item_id: string): TextChange[] {
  return db
    .select()
    .from(proposed_changes)
    .where(and(eq(proposed_changes.target_type, "content_item"), eq(proposed_changes.target_id, content_item_id), eq(proposed_changes.decision, "pending"), isNull(proposed_changes.action)))
    .orderBy(asc(proposed_changes.created_at))
    .all() as TextChange[];
}

/** A change a writer sent from an answer is the owner's to accept, or a super admin's: `decideProposed` holds the rule; this reads it for a page. */
export function mayDecide(db: Db, change_id: string, who: Decider): boolean {
  const c = db.select({ source: proposed_changes.source, target_type: proposed_changes.target_type, target_id: proposed_changes.target_id }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, change_id)).get();
  return !c || decideRule(db, c, who);
}

/**
 * WO-ask step 2: what placing an answer's change in the library would do, for its card. Reads what
 * `placeChange` reads and writes nothing. An unreviewed import's title is a document's words, so
 * the card's sentence comes back to Ask labelled.
 */
export function placeChangePreview(db: Db, input: { rfp_id: string; change_id: string; content_item_id: string; home: ChangeHome }, who: { ids: readonly string[]; role: Role }): ActionPreview | ActionRefusal {
  const found = acceptedChange(db, input.change_id);
  if (!found || found.change.rfp_id !== input.rfp_id) return refuse("invalid_input", "That change isn't accepted on an answer on this RFP, so it has no entry to place.");
  const entry = found.rows.find((e) => e.content_item_id === input.content_item_id);
  if (!entry) return refuse("invalid_input", "The entry doesn't read the words this change replaced.");
  const trust = db.select({ trust: content_items.trust_status }).from(content_items).where(eq(content_items.content_item_id, entry.content_item_id)).get()?.trust ?? null;
  const owner = entry.owner_id ? actorName(entry.owner_id, new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const))) : null;
  const says =
    input.home === "variant"
      ? `Add a variant of ${quoted(entry.title)} with the answer's words, starting unreviewed`
      : who.role === "super_admin" || isOwner(entry.owner_id, who.ids)
        ? `Save ${quoted(entry.title)} as version ${entry.version + 1}, with the answer's words`
        : `Send ${owner ?? "the Library"} the answer's words for ${quoted(entry.title)}, to accept`;
  return {
    says,
    shows: { entry: entry.title, before: entry.body, after: entry.next, home: input.home },
    versions: { [`content_items:${entry.content_item_id}`]: entry.version, [`proposed_changes:${input.change_id}`]: digest(found.change.decision, found.words) },
    ...(trust === "imported_unreviewed" ? { from: "library_import" as const } : {}),
  };
}

const ids = (p: { person_id: string; actor_id: string }) => [p.person_id, p.actor_id];

/** Defined once (WO-ask step 0a): the choice under an accepted change, from its card or from Ask. */
export const CHANGE_HOME_ACTIONS = {
  library_place_change: defineAction({
    name: "library_place_change",
    title: "Place an answer's change in the library",
    describe: "Places an accepted change to an answer in the library, as a new variant of the entry or as an update to it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1).describe("The RFP's id."), change_id: z.string().min(1).describe("The accepted change's id, from the RFP's Changes page."), content_item_id: z.string().min(1).describe("The library entry's id."), home: z.enum(["variant", "update"]).describe("variant for a new variant of the entry, update to change the entry itself.") }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/content"],
    preview: (i, { db, principal }) => placeChangePreview(db, i, { ids: ids(principal), role: principal.role }),
    lasting: "The library keeps the new words: a variant joins the entry's family, an update is its next version, and a request waits on its owner.",
    run: (i, { db, principal }): HomeResult => {
      const c = db.select({ rfp_id: proposed_changes.rfp_id }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, i.change_id)).get();
      if (c?.rfp_id !== i.rfp_id) return { ok: false, message: "That change isn't on this RFP." };
      return placeChange(db, { ...i, actor_id: principal.actor_id, ids: ids(principal), role: principal.role });
    },
  }),
};
