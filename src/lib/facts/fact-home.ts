import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { fact_requests, fact_stewardship, fact_values, facts_registry, people, proposed_changes, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { stripMarkers } from "@/lib/export/word-tags";
import { candidatesFor, effectiveFacts, extractNumbers, factsForRfp, matchesFact, normalizeUnit, type NumberMention } from "@/lib/governance/numbers";
import { editChanges } from "@/lib/library/edit-proposals";
import { lobLabel } from "@/lib/library/labels";
import { actorName } from "@/lib/shell/people";
import { APP_SOURCE, changeFactValue } from "./stewardship";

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

const roster = (db: Db) => new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));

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
}

/** Requests waiting on the people who keep the facts, oldest first, for the Facts page. */
export function openFactRequests(db: Db): FactRequestRow[] {
  const rows = db.select().from(fact_requests).where(eq(fact_requests.status, "open")).orderBy(asc(fact_requests.requested_at)).all();
  if (!rows.length) return [];
  const facts = new Map(db.select().from(facts_registry).where(inArray(facts_registry.fact_id, rows.map((r) => r.fact_id))).all().map((f) => [f.fact_id, f]));
  const names = roster(db);
  return rows.flatMap((r) => {
    const f = facts.get(r.fact_id);
    if (!f) return [];
    return [{ request_id: r.request_id, fact_id: r.fact_id, label: f.label, value_text: f.value_text, asked: r.value_text, reason: r.reason, requested_by: actorName(r.requested_by, names), requested_at: r.requested_at, kb: f.source !== APP_SOURCE }];
  });
}

/** The steward's answer: apply the value (a fact added in the app), or close it (changed in the KB, or not wanted). */
export function decideFactRequest(db: Db, input: { request_id: string; decision: "apply" | "dismiss"; actor_id: string; ids: readonly string[]; role: Role }): FactHomeResult {
  const r = db.select().from(fact_requests).where(eq(fact_requests.request_id, input.request_id)).get();
  if (!r || r.status !== "open") return { ok: false, message: "That request was already answered." };
  if (!keeps(db, r.fact_id, input)) return { ok: false, message: "The person who keeps this fact, or a super admin, answers it." };
  if (input.decision === "apply") {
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
    run: (i, { db, principal }) => removeFactValue(db, { ...i, actor_id: principal.actor_id, ids: ids(principal), role: principal.role }),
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
    run: (i, { db, principal }) => decideFactRequest(db, { ...i, actor_id: principal.actor_id, ids: ids(principal), role: principal.role }),
  }),
};
