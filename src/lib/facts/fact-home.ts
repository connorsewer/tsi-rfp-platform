import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { isActionRefusal, refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { fact_requests, fact_stewardship, fact_values, facts_registry, proposed_changes, requirement_gates, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { stripMarkers } from "@/lib/export/word-tags";
import { candidatesFor, effectiveFacts, extractNumbers, factsForRfp, matchesFact, normalizeUnit, type NumberMention } from "@/lib/governance/numbers";
import { editChanges } from "@/lib/library/edit-proposals";
import { lobLabel } from "@/lib/library/labels";
import { actorName } from "@/lib/shell/people";
import { addFact, APP_SOURCE, changeFactValue } from "./stewardship";
import { HELD_BY, HOLDER_WORDS, HOLDERS, isNewFactId, newFactRow, proposalOf, proposeFact, proposeRefusal, SAID_BY_MAX, STATEMENT_MAX, type Holder } from "./propose";
import { peopleNames } from "@/lib/people/roster";

/**
 * Writer view W2, the facts half of "Where should the change live?" An accepted answer change
 * that turns a figure the registry holds into another figure asks where the new figure holds:
 *
 * - Keep for this RFP: the RFP's answers are read against it; the registry stays as it is.
 * - Add a scoped fact: every RFP in this line of business is read against it.
 * - Update the fact: the registry's next value, when the person keeps the fact (or is a super
 *   admin) and it was added in the app; otherwise a request to the person who keeps it.
 *
 * Model-free. The figure is tied to its fact the way the number check ties it (same unit,
 * same value), preferring the fact the old version's check already named. A figure two facts
 * could state, and nothing named, is left for the number check to flag.
 */

export type FactHome = "keep" | "scoped" | "update";

export interface TouchedFact {
  fact_id: string;
  label: string;
  /** What the RFP's answers were read against before, and the figure the answer now states. */
  was: string;
  now: string;
  /** The RFP's line of business, for "Add a scoped fact". Null hides it. */
  line_of_business: string | null;
  /** direct: the person writes it; request: it goes to the steward; kb: it changes in the KB file. */
  update: "direct" | "request" | "kb";
  steward_name: string | null;
}

interface Found {
  change: typeof proposed_changes.$inferSelect;
  rfp_id: string;
  lob: string | null;
  facts: Array<{ fact: typeof facts_registry.$inferSelect; was: string; now: NumberMention }>;
}

/** The words a new figure leaves for the registry: its unit word goes when the fact keeps the unit apart. */
export function valueWords(mention: NumberMention, factUnit: string | null): string {
  const unit = normalizeUnit(factUnit);
  const word = /\s+([A-Za-z][A-Za-z-]+)$/.exec(mention.text);
  return word && unit && normalizeUnit(word[1]) === unit ? mention.text.slice(0, word.index) : mention.text;
}

function acceptedChange(db: Db, change_id: string): Found | null {
  const change = db.select().from(proposed_changes).where(eq(proposed_changes.proposed_change_id, change_id)).get();
  if (!change || change.target_type !== "response_item" || change.decision !== "accepted" || !change.rfp_id) return null;
  const lob = db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, change.rfp_id)).get()?.lob ?? null;
  const candidates = factsForRfp(db, change.rfp_id);
  // The row a value is kept against: the one the number check reads everywhere (an overlay over the registry).
  const rows = new Map(effectiveFacts(db.select().from(facts_registry).all()).map((c) => [c.label, c.fact] as const));
  // The facts the old version's number check named, to settle a figure two facts could state.
  const named = new Set(
    (db
      .select({ flags: response_items.governance_flags })
      .from(response_items)
      .where(and(eq(response_items.requirement_id, change.target_id), eq(response_items.version, change.base_version)))
      .get()?.flags ?? []
    ).flatMap((f) => (f.kind === "number_check" && f.fact_id ? [f.fact_id] : [])),
  );
  const facts: Found["facts"] = [];
  for (const edit of editChanges(stripMarkers(change.base_text), stripMarkers(change.edited_text ?? change.proposed_text))) {
    const before = extractNumbers(edit.from);
    const after = extractNumbers(edit.to);
    if (!before.length || before.length !== after.length) continue;
    before.forEach((old, i) => {
      const next = after[i];
      if (next.value === old.value && next.modifier === old.modifier) return;
      // The old figure may be the registry's, or a value this RFP already reads in its place.
      const hits = candidatesFor(old, candidates).filter((c) => matchesFact(old, c.fact) || (c.superseded !== null && matchesFact(old, c.superseded)));
      const hit = hits.length === 1 ? hits[0] : hits.find((c) => named.has(c.fact.fact_id));
      const fact = hit && rows.get(hit.label);
      if (!hit || !fact || facts.some((f) => f.fact.fact_id === fact.fact_id)) return;
      facts.push({ fact, was: hit.fact.value_text, now: next });
    });
  }
  return { change, rfp_id: change.rfp_id, lob: lob && lob !== "OTHER" ? lob : null, facts };
}

const roster = (db: Db) => peopleNames(db);

function stewardOf(db: Db, fact_id: string) {
  return db.select({ owner_id: fact_stewardship.owner_id, backup_id: fact_stewardship.backup_id }).from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact_id)).get() ?? null;
}

/** Who keeps the fact: its owner, its backup, or any super admin. */
function keeps(db: Db, fact_id: string, who: { ids: readonly string[]; role: Role }): boolean {
  if (who.role === "super_admin") return true;
  const s = stewardOf(db, fact_id);
  return !!s && [s.owner_id, s.backup_id].some((id) => !!id && who.ids.includes(id));
}

function updateKind(db: Db, fact: typeof facts_registry.$inferSelect, who: { ids: readonly string[]; role: Role }): TouchedFact["update"] {
  if (!keeps(db, fact.fact_id, who)) return "request";
  return fact.source === APP_SOURCE ? "direct" : "kb";
}

/** The facts an accepted change gave a new figure, for the choice under its card. */
export function touchedFacts(db: Db, change_id: string, who: { ids: readonly string[]; role: Role }): TouchedFact[] {
  const found = acceptedChange(db, change_id);
  if (!found?.facts.length) return [];
  const names = roster(db);
  return found.facts.map(({ fact, was, now }) => {
    const owner = stewardOf(db, fact.fact_id)?.owner_id ?? null;
    return {
      fact_id: fact.fact_id,
      label: fact.label,
      was,
      now: valueWords(now, fact.unit),
      line_of_business: found.lob,
      update: updateKind(db, fact, who),
      steward_name: owner ? actorName(owner, names) : null,
    };
  });
}

export type FactHomeResult = { ok: true; message: string } | { ok: false; message: string };

function setValue(db: Db, input: { fact_id: string; scope: "rfp" | "line_of_business"; scope_id: string; value_text: string; value_number: number; reason: string; actor_id: string; rfp_id: string }) {
  const row = { value_text: input.value_text, value_number: input.value_number, reason: input.reason, set_by: input.actor_id, set_at: new Date().toISOString() };
  // The value and its event land together.
  db.transaction((tx) => {
    tx.insert(fact_values)
      .values({ fact_id: input.fact_id, scope: input.scope, scope_id: input.scope_id, ...row })
      .onConflictDoUpdate({ target: [fact_values.fact_id, fact_values.scope, fact_values.scope_id], set: row })
      .run();
    recordEvent(tx, {
      correlation_id: randomUUID(),
      event_type: "fact.value_kept",
      actor_type: "user",
      actor_id: input.actor_id,
      rfp_id: input.rfp_id,
      related_object_type: "fact",
      related_object_id: input.fact_id,
      metadata: { scope: input.scope, scope_id: input.scope_id, value_text: input.value_text },
      reason: input.reason,
    });
  });
}

/** The person's choice for one fact the change touched. */
export function placeFact(db: Db, input: { change_id: string; fact_id: string; home: FactHome; actor_id: string; ids: readonly string[]; role: Role }): FactHomeResult {
  const found = acceptedChange(db, input.change_id);
  if (!found) return { ok: false, message: "That change isn't accepted on an answer, so it has no figure to place." };
  const hit = found.facts.find((f) => f.fact.fact_id === input.fact_id);
  if (!hit) return { ok: false, message: "The change no longer gives this fact a new figure." };
  const { fact, now } = hit;
  const value_text = valueWords(now, fact.unit);
  const req = db.select({ label: requirements.source_label }).from(requirements).where(eq(requirements.requirement_id, found.change.target_id)).get();
  const rfp = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, found.rfp_id)).get();
  const reason = `From an answer edit on ${rfp?.name ?? "an RFP"}${req?.label ? `, ${req.label}` : ""}`;
  const base = { fact_id: fact.fact_id, value_text, value_number: now.value, reason, actor_id: input.actor_id, rfp_id: found.rfp_id };

  if (input.home === "keep") {
    setValue(db, { ...base, scope: "rfp", scope_id: found.rfp_id });
    return { ok: true, message: `Kept ${value_text} for ${fact.label} on this RFP. The registry still says ${fact.value_text}.` };
  }
  if (input.home === "scoped") {
    if (!found.lob) return { ok: false, message: "This RFP has no line of business to scope the fact to." };
    setValue(db, { ...base, scope: "line_of_business", scope_id: found.lob });
    return { ok: true, message: `Every ${lobLabel(found.lob)} RFP now reads ${fact.label} as ${value_text}. The registry still says ${fact.value_text} elsewhere.` };
  }

  const kind = updateKind(db, fact, input);
  if (kind === "direct") {
    const r = changeFactValue(db, { fact_id: fact.fact_id, value_text, where: reason, actor_id: input.actor_id });
    return r.ok ? { ok: true, message: `${fact.label}: ${r.message}` } : { ok: false, message: r.message };
  }
  if (kind === "kb") return { ok: false, message: `${fact.label} comes from the KB registry file. Change it there, or the next import puts the old value back.` };
  const open = db
    .select({ id: fact_requests.request_id })
    .from(fact_requests)
    .where(and(eq(fact_requests.fact_id, fact.fact_id), eq(fact_requests.status, "open"), eq(fact_requests.value_text, value_text)))
    .get();
  if (!open) {
    const request_id = randomUUID();
    db.transaction((tx) => {
      tx.insert(fact_requests).values({ request_id, fact_id: fact.fact_id, value_text, reason, rfp_id: found.rfp_id, proposed_change_id: input.change_id, requested_by: input.actor_id }).run();
      recordEvent(tx, { correlation_id: randomUUID(), event_type: "fact.update_requested", actor_type: "user", actor_id: input.actor_id, rfp_id: found.rfp_id, related_object_type: "fact", related_object_id: fact.fact_id, metadata: { request_id, value_text }, reason });
    });
  }
  const owner = stewardOf(db, fact.fact_id)?.owner_id;
  return { ok: true, message: `Sent to ${owner ? actorName(owner, roster(db)) : "a super admin"} to update ${fact.label}. The registry says ${fact.value_text} until then.` };
}

export interface FactRequestRow {
  request_id: string;
  fact_id: string;
  label: string;
  /** The registry's value now, and the value asked for. */
  value_text: string;
  asked: string;
  reason: string | null;
  requested_by: string;
  requested_at: string;
  /** The fact changes in the KB file, not here. */
  kb: boolean;
  /** D-194 3e: a fact nobody has registered yet, proposed on a gate, and what holds it. */
  proposed: { /** Null when the proposal's record doesn't say; it can only be closed then. */ holder: Holder | null; holder_words: string; /** "Held by TSI": the words the registry will keep. */ held_by: string; said_by: string | null } | null;
}

/** Requests waiting on the people who keep the facts, oldest first, for the Facts page. */
export function openFactRequests(db: Db): FactRequestRow[] {
  const rows = db.select().from(fact_requests).where(eq(fact_requests.status, "open")).orderBy(asc(fact_requests.requested_at)).all();
  if (!rows.length) return [];
  const facts = new Map(db.select().from(facts_registry).where(inArray(facts_registry.fact_id, rows.map((r) => r.fact_id))).all().map((f) => [f.fact_id, f]));
  const names = roster(db);
  return rows.flatMap((r): FactRequestRow[] => {
    const f = facts.get(r.fact_id);
    const row = { request_id: r.request_id, fact_id: r.fact_id, asked: r.value_text, reason: r.reason, requested_by: actorName(r.requested_by, names), requested_at: r.requested_at };
    if (!f) {
      // A proposed fact has no registry row until a super admin adds it.
      const p = proposalOf(db, r.fact_id);
      if (!p) return [];
      // A proposal that doesn't say what holds it stays listed, so a super admin can close it; adding it refuses.
      const proposed = isActionRefusal(p) ? { holder: null, holder_words: "Not recorded", held_by: "What holds it wasn't recorded", said_by: null } : { ...p, holder_words: HOLDER_WORDS[p.holder], held_by: HELD_BY[p.holder] };
      return [{ ...row, label: "New fact", value_text: "", kb: false, proposed }];
    }
    return [{ ...row, label: f.label, value_text: f.value_text, kb: f.source !== APP_SOURCE, proposed: null }];
  });
}

/** The steward's answer: apply the value (a fact added in the app), or close it (changed in the KB, or not wanted). */
export function decideFactRequest(db: Db, input: { request_id: string; decision: "apply" | "dismiss"; actor_id: string; ids: readonly string[]; role: Role }): FactHomeResult {
  const r = db.select().from(fact_requests).where(eq(fact_requests.request_id, input.request_id)).get();
  if (!r || r.status !== "open") return { ok: false, message: "That request was already answered." };
  if (!keeps(db, r.fact_id, input)) return { ok: false, message: isNewFactId(r.fact_id) ? "A super admin adds a proposed fact." : "The person who keeps this fact, or a super admin, answers it." };
  const proposed = proposalOf(db, r.fact_id);
  if (input.decision === "apply" && proposed && isActionRefusal(proposed)) return proposed;
  const known = proposed && !isActionRefusal(proposed) ? proposed : null;
  if (input.decision === "apply" && known) {
    // D-194 3e: the person's words become the fact's name; what holds it, its value.
    const row = newFactRow(r.value_text, known.holder);
    const made = addFact(db, { ...row, where: r.reason ?? "Proposed on a gate", owner_id: null, actor_id: input.actor_id });
    if (!made.ok) return made;
  } else if (input.decision === "apply") {
    const changed = changeFactValue(db, { fact_id: r.fact_id, value_text: r.value_text, where: r.reason ?? "Asked for from an answer edit", actor_id: input.actor_id });
    if (!changed.ok) return changed;
  }
  db.transaction((tx) => {
    tx.update(fact_requests)
      .set({ status: input.decision === "apply" ? "applied" : "dismissed", decided_by: input.actor_id, decided_at: new Date().toISOString() })
      .where(eq(fact_requests.request_id, r.request_id))
      .run();
    recordEvent(tx, { correlation_id: randomUUID(), event_type: "fact.request_decided", actor_type: "user", actor_id: input.actor_id, rfp_id: r.rfp_id, related_object_type: "fact", related_object_id: r.fact_id, metadata: { request_id: r.request_id, decision: input.decision, value_text: r.value_text } });
  });
  if (proposed) return { ok: true, message: input.decision === "apply" && known ? `Added ${newFactRow(r.value_text, known.holder).label} to the registry. Gates read it the next time they are read.` : "Closed the proposal. Nothing was added." };
  return { ok: true, message: input.decision === "apply" ? `Changed to ${r.value_text}.` : "Closed the request. The fact keeps its value." };
}

export interface FactValueRow {
  fact_id: string;
  label: string;
  scope: "rfp" | "line_of_business";
  scope_id: string;
  /** The RFP's name, or the line of business. */
  where: string;
  value_text: string;
  registry: string;
  reason: string | null;
  set_by: string;
  set_at: string;
}

/** The values that differ from the registry, for the Facts page: all of them, or the ones an RFP reads. */
export function factValues(db: Db, rfp_id: string | null = null): FactValueRow[] {
  let rows = db.select().from(fact_values).orderBy(asc(fact_values.set_at)).all();
  if (rfp_id) {
    const lob = db.select({ lob: rfp_opportunities.line_of_business }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.lob ?? null;
    rows = rows.filter((r) => (r.scope === "rfp" ? r.scope_id === rfp_id : r.scope_id === lob));
  }
  if (!rows.length) return [];
  const facts = new Map(db.select().from(facts_registry).where(inArray(facts_registry.fact_id, rows.map((r) => r.fact_id))).all().map((f) => [f.fact_id, f]));
  const rfpIds = rows.filter((r) => r.scope === "rfp").map((r) => r.scope_id);
  const rfps = new Map((rfpIds.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfpIds)).all() : []).map((r) => [r.id, r.name] as const));
  const names = roster(db);
  return rows.flatMap((r) => {
    const f = facts.get(r.fact_id);
    if (!f) return [];
    const where = r.scope === "rfp" ? (rfps.get(r.scope_id) ?? "a deleted RFP") : `every ${lobLabel(r.scope_id)} RFP`;
    return [{ fact_id: r.fact_id, label: f.label, scope: r.scope, scope_id: r.scope_id, where, value_text: r.value_text, registry: f.value_text, reason: r.reason, set_by: actorName(r.set_by, names), set_at: r.set_at }];
  });
}

/** Back to the registry's value. A line of business's value is its steward's (or a super admin's) to take back; an RFP's, any writer's. */
export function removeFactValue(db: Db, input: { fact_id: string; scope: "rfp" | "line_of_business"; scope_id: string; actor_id: string; ids: readonly string[]; role: Role }): FactHomeResult {
  const where = and(eq(fact_values.fact_id, input.fact_id), eq(fact_values.scope, input.scope), eq(fact_values.scope_id, input.scope_id));
  const row = db.select().from(fact_values).where(where).get();
  if (!row) return { ok: false, message: "That value was already taken back." };
  if (input.scope === "line_of_business" && !keeps(db, input.fact_id, input)) return { ok: false, message: "The person who keeps this fact, or a super admin, takes back a line of business's value." };
  db.transaction((tx) => {
    tx.delete(fact_values).where(where).run();
    recordEvent(tx, {
      correlation_id: randomUUID(),
      event_type: "fact.value_kept",
      actor_type: "user",
      actor_id: input.actor_id,
      rfp_id: input.scope === "rfp" ? input.scope_id : null,
      related_object_type: "fact",
      related_object_id: input.fact_id,
      metadata: { scope: input.scope, scope_id: input.scope_id, value_text: null, removed: row.value_text },
    });
  });
  return { ok: true, message: "Back to the registry's value." };
}

/*
 * WO-ask step 2: what each act's card says before anyone presses it, and what it read to say it.
 * Each reads what its act reads and writes nothing; it refuses, in the one shape, when the act has
 * nothing to do or would refuse for the person anyway.
 */

type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);
const registryVersion = (fact: typeof facts_registry.$inferSelect) => ({ [`facts_registry:${fact.fact_id}`]: digest(fact.value_text, fact.source) });

/** A card for placing an answer's new figure: kept for this RFP, scoped to its line of business, or the fact's own value. */
export function placeFactPreview(db: Db, input: { rfp_id: string; change_id: string; fact_id: string; home: FactHome }, who: { ids: readonly string[]; role: Role }): Preview {
  const found = acceptedChange(db, input.change_id);
  if (found?.rfp_id !== input.rfp_id) return nope("That change isn't accepted on an answer on this RFP, so it has no figure to place.");
  const hit = found.facts.find((f) => f.fact.fact_id === input.fact_id);
  if (!hit) return nope("The change doesn't give this fact a new figure.");
  const { fact } = hit;
  const value = valueWords(hit.now, fact.unit);
  const versions = { [`proposed_changes:${input.change_id}`]: digest(found.change.decision, found.change.edited_text ?? found.change.proposed_text), ...registryVersion(fact) };
  const shows = { fact: fact.label, registry: fact.value_text, figure: value, home: input.home };
  if (input.home === "keep") return { says: `Keep ${value} for ${fact.label} on this RFP, while the registry still says ${fact.value_text}`, shows, versions };
  if (input.home === "scoped") {
    if (!found.lob) return nope("This RFP has no line of business to scope the fact to.");
    return { says: `Read ${fact.label} as ${value} on every ${lobLabel(found.lob)} RFP`, shows, versions };
  }
  const kind = updateKind(db, fact, who);
  if (kind === "kb") return nope(`${fact.label} comes from the KB registry file. Change it there, or the next import puts the old value back.`);
  const steward = stewardOf(db, fact.fact_id);
  const withSteward = { ...versions, [`fact_stewardship:${fact.fact_id}`]: digest(steward?.owner_id ?? null, steward?.backup_id ?? null) };
  if (kind === "direct") return { says: `Change ${fact.label} from ${fact.value_text} to ${value} in the registry, for every RFP`, shows, versions: withSteward };
  const to = steward?.owner_id ? actorName(steward.owner_id, roster(db)) : "a super admin";
  return { says: `Ask ${to} to change ${fact.label} to ${value}`, shows, versions: withSteward };
}

/** A card for taking back a value kept for one RFP or one line of business. */
export function removeValuePreview(db: Db, input: { fact_id: string; scope: "rfp" | "line_of_business"; scope_id: string }, who: { ids: readonly string[]; role: Role }): Preview {
  const row = db.select().from(fact_values).where(and(eq(fact_values.fact_id, input.fact_id), eq(fact_values.scope, input.scope), eq(fact_values.scope_id, input.scope_id))).get();
  if (!row) return nope("That value was already taken back.");
  if (input.scope === "line_of_business" && !keeps(db, input.fact_id, who)) return nope("The person who keeps this fact, or a super admin, takes back a line of business's value.");
  const fact = db.select().from(facts_registry).where(eq(facts_registry.fact_id, input.fact_id)).get();
  if (!fact) return nope("No registry fact with this id.");
  const where = input.scope === "rfp" ? (db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.scope_id)).get()?.name ?? "this RFP") : `every ${lobLabel(input.scope_id)} RFP`;
  return {
    says: `Take back ${row.value_text} for ${fact.label} on ${where}, so it reads the registry's ${fact.value_text} again`,
    shows: { fact: fact.label, kept: row.value_text, registry: fact.value_text, where },
    versions: { [`fact_values:${input.fact_id}:${input.scope}:${input.scope_id}`]: digest(row.value_text, row.set_at), ...registryVersion(fact) },
  };
}

/** A card for the steward's answer to a request: apply its value, or close it. */
export function requestPreview(db: Db, input: { request_id: string; decision: "apply" | "dismiss" }, who: { ids: readonly string[]; role: Role }): Preview {
  const r = db.select().from(fact_requests).where(eq(fact_requests.request_id, input.request_id)).get();
  if (!r || r.status !== "open") return nope("That request was already answered.");
  if (!keeps(db, r.fact_id, who)) return nope(isNewFactId(r.fact_id) ? "A super admin adds a proposed fact." : "The person who keeps this fact, or a super admin, answers it.");
  const proposed = proposalOf(db, r.fact_id);
  if (proposed && isActionRefusal(proposed) && input.decision === "apply") return proposed;
  if (proposed) {
    const asker = actorName(r.requested_by, roster(db));
    const known = isActionRefusal(proposed) ? null : proposed;
    const label = known ? newFactRow(r.value_text, known.holder).label : r.value_text.replace(/\.$/, "");
    return {
      says: input.decision === "apply" && known ? `Add “${label}” to the registry (${HELD_BY[known.holder].toLowerCase()}), as ${asker} proposed` : `Close ${asker}'s proposal of “${label}”, adding nothing`,
      shows: { fact: label, holds_it: known ? HOLDER_WORDS[known.holder] : null, said_by: known?.said_by ?? null, proposed_by: asker, why: r.reason },
      versions: { [`fact_requests:${r.request_id}`]: digest(r.status, r.value_text) },
    };
  }
  const fact = db.select().from(facts_registry).where(eq(facts_registry.fact_id, r.fact_id)).get();
  if (!fact) return nope("No registry fact with this id.");
  if (input.decision === "apply" && fact.source !== APP_SOURCE) return nope(`${fact.label} comes from the KB registry file. Change it there, then close the request.`);
  const asker = actorName(r.requested_by, roster(db));
  return {
    says: input.decision === "apply" ? `Change ${fact.label} from ${fact.value_text} to ${r.value_text} in the registry, as ${asker} asked` : `Close ${asker}'s request to change ${fact.label} to ${r.value_text}, keeping ${fact.value_text}`,
    shows: { fact: fact.label, registry: fact.value_text, asked: r.value_text, asked_by: asker, why: r.reason },
    versions: { [`fact_requests:${r.request_id}`]: digest(r.status, r.value_text), ...registryVersion(fact) },
  };
}

const ids = (p: { person_id: string; actor_id: string }) => [p.person_id, p.actor_id];

/** Defined once (WO-ask step 0a): the choice under an accepted change, and the steward's answer to a request. */
export const FACT_HOME_ACTIONS = {
  fact_place_change: defineAction({
    name: "fact_place_change",
    title: "Place an answer's new figure for a fact",
    describe: "Places an accepted change's new figure for a fact: kept for this RFP, added as a scoped fact, or made the fact's value.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1).describe("The RFP's id."), change_id: z.string().min(1).describe("The accepted change's id, from the RFP's Changes page."), fact_id: z.string().min(1).describe("The fact's id, from Facts."), home: z.enum(["keep", "scoped", "update"]).describe("keep for this RFP only, scoped to add a scoped fact, update to make it the fact's value.") }),
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/content/facts"],
    preview: (i, { db, principal }) => placeFactPreview(db, i, { ids: ids(principal), role: principal.role }),
    lasting: "Answers are read against the figure where it is placed, until someone changes it on Facts.",
    run: (i, { db, principal }): FactHomeResult => {
      const c = db.select({ rfp_id: proposed_changes.rfp_id }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, i.change_id)).get();
      if (c?.rfp_id !== i.rfp_id) return { ok: false, message: "That change isn't on this RFP." };
      return placeFact(db, { ...i, actor_id: principal.actor_id, ids: ids(principal), role: principal.role });
    },
  }),
  fact_value_remove: defineAction({
    name: "fact_value_remove",
    title: "Take back a fact's value for an RFP or line of business",
    describe: "Takes back a fact's value set for one RFP or one line of business, so the registry's value applies again.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ fact_id: z.string().min(1).describe("The fact's id, from Facts."), scope: z.enum(["rfp", "line_of_business"]), scope_id: z.string().min(1).describe("The RFP's id, or the line of business, the value was set for.") }),
    // A value kept for an RFP is that RFP's, so a closed one refuses the take-back like any other write on it.
    rfp: (i) => (i.scope === "rfp" ? i.scope_id : ""),
    refresh: (i) => ["/content/facts", ...(i.scope === "rfp" ? [`/rfps/${i.scope_id}`] : [])],
    preview: (i, { db, principal }) => removeValuePreview(db, i, { ids: ids(principal), role: principal.role }),
    lasting: "The kept value is gone; keeping it again starts from an answer's edit.",
    run: (i, { db, principal }) => removeFactValue(db, { ...i, actor_id: principal.actor_id, ids: ids(principal), role: principal.role }),
  }),
  /** D-194 3e: a fact someone heard, proposed on a gate that reads unmet for lack of TSI evidence. */
  fact_propose: defineAction({
    name: "fact_propose",
    title: "Propose a fact on a gate",
    describe:
      "Proposes a new registry fact, and what holds it, on a gate TSI's evidence can't meet yet, for a super admin to confirm on Facts.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id."),
      gate_id: z.string().min(1).describe("The gate's id, from the RFP's Requirements page."),
      statement: z.string().trim().min(1).max(STATEMENT_MAX).describe("What's true, in the person's words, naming what holds it: for example \"The Genesis contact center platform is FedRAMP Moderate authorized.\""),
      holder: z.enum(HOLDERS).describe("What holds it: tsi for TSI itself, platform for a TSI platform or system, vendor for a vendor or partner."),
      said_by: z.string().trim().max(SAID_BY_MAX).nullish().describe("Who said so and when, or null when the person didn't say."),
    }),
    editable: ["statement", "said_by"],
    rfp: (i) => i.rfp_id,
    refresh: (i) => [`/rfps/${i.rfp_id}/requirements`, "/content/facts"],
    preview: (i, { db }) => {
      const why = proposeRefusal(db, i);
      if (why) return nope(why);
      return {
        says: `Propose “${i.statement.trim()}” (${HOLDER_WORDS[i.holder].toLowerCase()} holds it) for a super admin to confirm on Facts`,
        shows: { statement: i.statement.trim(), holds_it: HOLDER_WORDS[i.holder], said_by: i.said_by?.trim() || null },
        versions: { [`requirement_gates:${i.gate_id}`]: digest(db.select({ d: requirement_gates.final_disposition }).from(requirement_gates).where(eq(requirement_gates.gate_id, i.gate_id)).get()?.d ?? null) },
      };
    },
    run: (i, { db, principal }): FactHomeResult => {
      const r = proposeFact(db, principal, i);
      return r.ok ? { ok: true, message: "Sent to a super admin to confirm on Facts. Nothing changes until they do." } : r;
    },
  }),
  fact_request_decide: defineAction({
    name: "fact_request_decide",
    title: "Answer a request to update a fact",
    describe: "Answers a request to update a fact the person keeps, applying it or dismissing it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ request_id: z.string().min(1).describe("The request's id, from Facts."), decision: z.enum(["apply", "dismiss"]) }),
    refresh: () => ["/content/facts"],
    preview: (i, { db, principal }) => requestPreview(db, i, { ids: ids(principal), role: principal.role }),
    lasting: "The request is answered for good, and an applied value reaches every RFP.",
    run: (i, { db, principal }) => decideFactRequest(db, { ...i, actor_id: principal.actor_id, ids: ids(principal), role: principal.role }),
  }),
};
