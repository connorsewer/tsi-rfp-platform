import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { isActionRefusal, refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { accounts, fact_requests, fact_stewardship, fact_values, facts_registry, proposed_changes, requirement_gates, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { stripMarkers } from "@/lib/export/word-tags";
import { candidatesFor, extractNumbers, matchesFact, normalizeUnit, type NumberMention } from "@/lib/governance/numbers";
import { companyName, factsFor, isFactCompany, keepsOwnCertifications, REGISTRY_SUBJECT, subjectOfRfp, type FactCompany, type FactRow } from "@/lib/facts/resolve";
import { FACT_VALUE_SCOPE as FACT_VALUE_SCOPES } from "@/lib/domain/enums";
import { editChanges } from "@/lib/library/edit-proposals";
import { fanOutCompanyValue } from "@/lib/library/fact-links";
import { lobLabel } from "@/lib/library/labels";
import { actorName } from "@/lib/shell/people";
import { certificationStandards } from "./certification";
import { addFact, changeFactValue } from "./stewardship";
import { HELD_BY, HOLDER_WORDS, HOLDERS, newFactRow, proposalOf, proposeFact, proposeRefusal, SAID_BY_MAX, STATEMENT_MAX, type Holder } from "./propose";
import { questionDetails, questionFlag, type QuestionDetails } from "./questions";
import { answerUndoPreview, FACT_REQUEST_DECIDED, undoFactAnswer } from "./request-undo";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import { txDb } from "@/lib/domain/tx";
import { peopleNames } from "@/lib/people/roster";

/**
 * Writer view W2, the facts half of "Where should the change live?" An accepted answer change
 * that turns a figure the registry holds into another figure asks where the new figure holds:
 *
 * - Keep for this RFP: the RFP's answers are read against it; the registry stays as it is.
 * - Add a scoped fact: every RFP in this line of business is read against it.
 * - Update the fact: the registry's next value, for anyone who edits (D-536), on any fact; a value
 *   set here on a fact from the KB file stays through the next import (D-574).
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
  /** Whom "Add a scoped fact" reads it for: the RFP's company when it keeps its own values (D-547), else its line of business ("ARM"). Null hides it. */
  scoped_for: string | null;
  /** False when the RFP is another company's, so TSI's value is not offered for update. */
  update: boolean;
  steward_name: string | null;
}

interface Found {
  change: typeof proposed_changes.$inferSelect;
  rfp_id: string;
  lob: string | null;
  /** D-547: the company the RFP bids as, when it keeps its own values. Its scoped values are that company's, not the line's. */
  company: FactCompany | null;
  facts: Array<{ fact: FactRow; was: string; now: NumberMention }>;
}

type FactValueScope = (typeof FACT_VALUE_SCOPES)[number];

/** Why TSI's own value is not changed from another company's bid. */
const companyRefusal = (company: FactCompany) => `This RFP is for ${companyName(company)}. Keep the figure for this RFP or for ${companyName(company)}, so TSI's own value stays as it is.`;

/** Where "Add a scoped fact" keeps the figure: the RFP's company, or on a TSI bid its line of business. */
function scopedHome(found: Found): { scope: FactValueScope; scope_id: string; where: string } | null {
  if (found.company) return { scope: "entity", scope_id: found.company, where: `every ${companyName(found.company)} RFP and entry` };
  return found.lob ? { scope: "line_of_business", scope_id: found.lob, where: `every ${lobLabel(found.lob)} RFP` } : null;
}

/** What a kept value is for, in words: the RFP's name, "every ARM RFP" or "every TSI Canada RFP and entry". */
function valueWhere(scope: string, scope_id: string, rfpName: (id: string) => string): string {
  if (scope === "rfp") return rfpName(scope_id);
  if (scope === "entity") return `every ${isFactCompany(scope_id) ? companyName(scope_id) : scope_id} RFP and entry`;
  return `every ${lobLabel(scope_id)} RFP`;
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
  const subject = subjectOfRfp(db, change.rfp_id);
  const candidates = factsFor(db, subject);
  // The row a value is kept against: the one the number check reads everywhere (an overlay over the registry).
  const rows = new Map(factsFor(db, REGISTRY_SUBJECT).map((c) => [c.label, c.fact] as const));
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
  return { change, rfp_id: change.rfp_id, lob: subject.line && subject.line !== "OTHER" ? subject.line : null, company: subject.company, facts };
}

const roster = (db: Db) => peopleNames(db);

function stewardOf(db: Db, fact_id: string) {
  return db.select({ owner_id: fact_stewardship.owner_id, backup_id: fact_stewardship.backup_id }).from(fact_stewardship).where(eq(fact_stewardship.fact_id, fact_id)).get() ?? null;
}


/** The facts an accepted change gave a new figure, for the choice under its card. */
export function touchedFacts(db: Db, change_id: string): TouchedFact[] {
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
      scoped_for: found.company ? companyName(found.company) : found.lob ? lobLabel(found.lob) : null,
      update: !found.company,
      steward_name: owner ? actorName(owner, names) : null,
    };
  });
}

export type FactHomeResult = { ok: true; message: string; /** D-513: the answer's correlation, for Undo on the page's toast. */ batch?: string } | { ok: false; message: string; /** D-513: the certification check flagged the value given; pressing again with `vouched` adds it. */ flagged?: string };

function setValue(db: Db, input: { fact_id: string; scope: FactValueScope; scope_id: string; value_text: string; value_number: number; reason: string; actor_id: string; rfp_id: string }) {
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

export function placeFact(db: Db, input: { change_id: string; fact_id: string; home: FactHome; actor_id: string }): FactHomeResult {
  const found = acceptedChange(db, input.change_id);
  if (!found) return { ok: false, message: "That change is not accepted on an answer, so it has no figure to place." };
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
    const home = scopedHome(found);
    if (!home) return { ok: false, message: "This RFP has no line of business to scope the fact to." };
    setValue(db, { ...base, scope: home.scope, scope_id: home.scope_id });
    if (home.scope === "entity") fanOutCompanyValue(db, { fact_id: fact.fact_id, company: home.scope_id as FactCompany, from: hit.was, actor_id: input.actor_id });
    const now = home.where.charAt(0).toUpperCase() + home.where.slice(1);
    return { ok: true, message: `${now} now reads ${fact.label} as ${value_text}. The registry still says ${fact.value_text} elsewhere.` };
  }
  if (found.company) return { ok: false, message: companyRefusal(found.company) };

  const r = changeFactValue(db, { fact_id: fact.fact_id, value_text, where: reason, actor_id: input.actor_id });
  return r.ok ? { ok: true, message: `${fact.label}: ${r.message}` } : { ok: false, message: r.message };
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
  /** D-194 3e: a fact nobody has registered yet, proposed on a gate, and what holds it. */
  proposed: { /** Null when the proposal's record doesn't say; it can only be closed then. */ holder: Holder | null; holder_words: string; /** "Held by TSI": the words the registry will keep. */ held_by: string; said_by: string | null } | null;
  /** D-513: a fact read in sent bids, asked of a department. `asked` is the suggested value; `label` its name. */
  question: (QuestionDetails & { department_id: string | null; department: string | null; /** The certification check on the suggested value. */ flag: string | null }) | null;
}

/** Requests waiting on the people who keep the facts, oldest first, for the Facts page. */
export function openFactRequests(db: Db): FactRequestRow[] {
  const rows = db.select().from(fact_requests).where(eq(fact_requests.status, "open")).orderBy(asc(fact_requests.requested_at)).all();
  if (!rows.length) return [];
  const facts = new Map(db.select().from(facts_registry).where(inArray(facts_registry.fact_id, rows.map((r) => r.fact_id))).all().map((f) => [f.fact_id, f]));
  const details = questionDetails(db, rows.filter((r) => r.origin === "question").map((r) => r.fact_id));
  const names = roster(db);
  return rows.flatMap((r): FactRequestRow[] => {
    const f = facts.get(r.fact_id);
    const row = { request_id: r.request_id, fact_id: r.fact_id, asked: r.value_text, reason: r.reason, requested_by: actorName(r.requested_by, names), requested_at: r.requested_at, question: null };
    if (!f) {
      // A proposed fact or a question has no registry row until someone adds it.
      const p = proposalOf(db, r.fact_id);
      if (!p) return [];
      if (!isActionRefusal(p) && p.kind === "question") {
        const d = details.get(r.fact_id) ?? { bids: 0, differ: false, why: null, seen: [] };
        return [{ ...row, label: p.label, value_text: "", proposed: null, question: { ...d, department_id: p.department_id, department: p.department, flag: r.value_text ? questionFlag(db, r.value_text) : null } }];
      }
      // A proposal that doesn't say what holds it stays listed, so a super admin can close it; adding it refuses.
      const proposed = isActionRefusal(p) ? { holder: null, holder_words: "Not recorded", held_by: "What holds it was not recorded", said_by: null } : { holder: p.holder, said_by: p.said_by, holder_words: HOLDER_WORDS[p.holder], held_by: HELD_BY[p.holder] };
      return [{ ...row, label: "New fact", value_text: "", proposed }];
    }
    return [{ ...row, label: f.label, value_text: f.value_text, proposed: null }];
  });
}

/** Who answers a question keeps the fact: the People row behind their sign-in, or nobody when they have none. */
const personOfActor = (db: Db, actor_id: string) => db.select({ person_id: accounts.person_id }).from(accounts).where(eq(accounts.actor_id, actor_id)).get()?.person_id ?? null;

export interface DecideInput {
  request_id: string;
  decision: "apply" | "dismiss";
  /** D-513: the value a person gives when they answer a question; the suggested value when left out. Only a question takes one. */
  value_text?: string | null;
  /** D-513: the person has read the certification flag on their value and still vouches for it. */
  vouched?: boolean | null;
  actor_id: string;
  /** The act's correlation and how it arrived, so Undo this turn finds the answer. */
  correlation_id?: string;
  via?: Principal["via"];
}


/**
 * The answer to a request: apply it (a value change, a proposed fact, or a question's fact), or close it. The fact, the
 * request's status and the event land in one transaction, so a refused add leaves the request open.
 */
export function decideFactRequest(db: Db, input: DecideInput): FactHomeResult {
  const r = db.select().from(fact_requests).where(eq(fact_requests.request_id, input.request_id)).get();
  if (!r || r.status !== "open") return { ok: false, message: "That request was already answered. Reload to see the answer." };
  const proposed = proposalOf(db, r.fact_id);
  if (input.decision === "apply" && proposed && isActionRefusal(proposed)) return proposed;
  const known = proposed && !isActionRefusal(proposed) ? proposed : null;
  const question = known?.kind === "question" ? known : null;
  const given = input.value_text?.trim() ?? "";
  if (given && !question) return { ok: false, message: "Only a question from sent bids takes a value of your own." };
  const value = question && given ? given : r.value_text;
  if (input.decision === "apply" && question && !value) return { ok: false, message: `Give the value for ${question.label} first.` };
  const flag = input.decision === "apply" && question ? questionFlag(db, value) : null;
  // A flagged claim is never added on one press: the person reads the flag, then vouches or changes the value. Never a
  // refusal: "TSI does not hold HITRUST" is a true fact the check also flags.
  if (flag && !input.vouched) return { ok: false, message: `The certification check flagged this value: ${flag} Change it, or add it anyway if you vouch for it.`, flagged: flag };
  const by = { actor_id: input.actor_id, correlation_id: input.correlation_id ?? randomUUID(), via: input.via ?? "button" };

  const out = db.transaction((t): FactHomeResult => {
    const tx = txDb(t);
    let added: string | null = null;
    if (input.decision === "apply" && question) {
      const bids = questionDetails(tx, [r.fact_id]).get(r.fact_id)?.bids ?? 0;
      const where = `Answered by ${actorName(input.actor_id, roster(tx))}; seen in ${bids} sent ${bids === 1 ? "bid" : "bids"}`;
      const made = addFact(tx, { label: question.label, value_text: value, where, owner_id: personOfActor(tx, input.actor_id), actor_id: input.actor_id });
      if (!made.ok) return made;
      added = made.fact_id ?? null;
    } else if (input.decision === "apply" && known?.kind === "gate") {
      // D-194 3e: the person's words become the fact's name; what holds it, its value.
      const row = newFactRow(r.value_text, known.holder);
      const made = addFact(tx, { ...row, where: r.reason ?? "Proposed on a gate", owner_id: null, actor_id: input.actor_id });
      if (!made.ok) return made;
      added = made.fact_id ?? null;
    } else if (input.decision === "apply") {
      const changed = changeFactValue(tx, { fact_id: r.fact_id, value_text: r.value_text, where: r.reason ?? "Asked for from an answer edit", actor_id: input.actor_id });
      if (!changed.ok) return changed;
    }
    tx.update(fact_requests)
      .set({ status: input.decision === "apply" ? "applied" : "dismissed", decided_by: input.actor_id, decided_at: new Date().toISOString() })
      .where(eq(fact_requests.request_id, r.request_id))
      .run();
    appendEvent(tx, by, {
      event_type: FACT_REQUEST_DECIDED,
      rfp_id: r.rfp_id,
      related_object_type: "fact",
      related_object_id: r.fact_id,
      metadata: { request_id: r.request_id, decision: input.decision, value_text: value, origin: r.origin ?? null, added_fact_id: added, flag },
    });
    return { ok: true, message: "" };
  });
  if (!out.ok) return out;
  if (question) {
    if (input.decision === "dismiss") return { ok: true, message: `Closed the question on ${question.label}. Nothing was added.`, batch: by.correlation_id };
    return { ok: true, message: `Added ${question.label}: ${value}. You keep it, checked today.${flag ? ` The certification check flagged it: ${flag}` : ""}`, batch: by.correlation_id };
  }
  if (proposed) return { ok: true, message: input.decision === "apply" && known?.kind === "gate" ? `Added ${newFactRow(r.value_text, known.holder).label} to the registry. Gates read it the next time they are read.` : "Closed the proposal. Nothing was added." };
  return { ok: true, message: input.decision === "apply" ? `Changed to ${r.value_text}.` : "Closed the request. The fact keeps its value." };
}

export interface FactValueRow {
  fact_id: string;
  label: string;
  scope: FactValueScope;
  scope_id: string;
  /** The RFP's name, or the line of business. */
  where: string;
  value_text: string;
  registry: string;
  reason: string | null;
  set_by: string;
  set_at: string;
}

/**
 * D-602: a company's position in its own certification set (TSI Canada) is not a value that differs from
 * the registry. It shows in its set under Certifications, and is changed there.
 */
const setPosition = (standards: Map<string, string>, r: { fact_id: string; scope: FactValueScope; scope_id: string }) =>
  r.scope === "entity" && keepsOwnCertifications(r.scope_id) && standards.has(r.fact_id);

/** The values that differ from the registry, for the Facts page: all of them, or the ones an RFP reads. */
export function factValues(db: Db, rfp_id: string | null = null): FactValueRow[] {
  const standards = certificationStandards(db);
  let rows = db.select().from(fact_values).orderBy(asc(fact_values.set_at)).all().filter((r) => !setPosition(standards, r));
  if (rfp_id) {
    // The values the RFP reads (facts/resolve.ts): its own, its company's when it keeps its own, else its line's.
    const { company, line } = subjectOfRfp(db, rfp_id);
    rows = rows.filter((r) => (r.scope === "rfp" ? r.scope_id === rfp_id : r.scope === "entity" ? r.scope_id === company : !company && r.scope_id === line));
  }
  if (!rows.length) return [];
  const facts = new Map(db.select().from(facts_registry).where(inArray(facts_registry.fact_id, rows.map((r) => r.fact_id))).all().map((f) => [f.fact_id, f]));
  const rfpIds = rows.filter((r) => r.scope === "rfp").map((r) => r.scope_id);
  const rfps = new Map((rfpIds.length ? db.select({ id: rfp_opportunities.rfp_id, name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(inArray(rfp_opportunities.rfp_id, rfpIds)).all() : []).map((r) => [r.id, r.name] as const));
  const names = roster(db);
  return rows.flatMap((r) => {
    const f = facts.get(r.fact_id);
    if (!f) return [];
    const where = valueWhere(r.scope, r.scope_id, (id) => rfps.get(id) ?? "a deleted RFP");
    return [{ fact_id: r.fact_id, label: f.label, scope: r.scope, scope_id: r.scope_id, where, value_text: r.value_text, registry: f.value_text, reason: r.reason, set_by: actorName(r.set_by, names), set_at: r.set_at }];
  });
}

/** Back to the registry's value, for anyone who edits (D-536). */
export function removeFactValue(db: Db, input: { fact_id: string; scope: FactValueScope; scope_id: string; actor_id: string }): FactHomeResult {
  const where = and(eq(fact_values.fact_id, input.fact_id), eq(fact_values.scope, input.scope), eq(fact_values.scope_id, input.scope_id));
  const row = db.select().from(fact_values).where(where).get();
  if (!row) return { ok: false, message: "That value was already taken back." };
  if (setPosition(certificationStandards(db), row)) return { ok: false, message: `This is ${companyName(input.scope_id as FactCompany)}'s certification. Change it under Certifications on Facts.` };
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
  // A company's entries read TSI's value again (D-547).
  if (input.scope === "entity" && isFactCompany(input.scope_id)) fanOutCompanyValue(db, { fact_id: input.fact_id, company: input.scope_id, from: row.value_text, actor_id: input.actor_id });
  return { ok: true, message: "Back to the registry's value." };
}

/*
 * What each act's card says before anyone presses it, and what it read to say it.
 * Each reads what its act reads and writes nothing; it refuses, in the one shape, when the act has
 * nothing to do or would refuse for the person anyway.
 */

type Preview = ActionPreview | ActionRefusal;
const nope = (message: string) => refuse("invalid_input", message);
const registryVersion = (fact: FactRow) => ({ [`facts_registry:${fact.fact_id}`]: digest(fact.value_text, fact.source) });

/** A card for placing an answer's new figure: kept for this RFP, scoped to its line of business, or the fact's own value. */
export function placeFactPreview(db: Db, input: { rfp_id: string; change_id: string; fact_id: string; home: FactHome }): Preview {
  const found = acceptedChange(db, input.change_id);
  if (found?.rfp_id !== input.rfp_id) return nope("That change is not accepted on an answer on this RFP, so it has no figure to place.");
  const hit = found.facts.find((f) => f.fact.fact_id === input.fact_id);
  if (!hit) return nope("The change does not give this fact a new figure.");
  const { fact } = hit;
  const value = valueWords(hit.now, fact.unit);
  const versions = { [`proposed_changes:${input.change_id}`]: digest(found.change.decision, found.change.edited_text ?? found.change.proposed_text), ...registryVersion(fact) };
  const shows = { fact: fact.label, registry: fact.value_text, figure: value, home: input.home };
  if (input.home === "keep") return { says: `Keep ${value} for ${fact.label} on this RFP, while the registry still says ${fact.value_text}`, shows, versions };
  if (input.home === "scoped") {
    const home = scopedHome(found);
    if (!home) return nope("This RFP has no line of business to scope the fact to.");
    return { says: `Read ${fact.label} as ${value} on ${home.where}`, shows, versions };
  }
  if (found.company) return nope(companyRefusal(found.company));
  return { says: `Change ${fact.label} from ${fact.value_text} to ${value} in the registry, for every RFP`, shows, versions };
}

/** A card for taking back a value kept for one RFP or one line of business. */
export function removeValuePreview(db: Db, input: { fact_id: string; scope: FactValueScope; scope_id: string }): Preview {
  const row = db.select().from(fact_values).where(and(eq(fact_values.fact_id, input.fact_id), eq(fact_values.scope, input.scope), eq(fact_values.scope_id, input.scope_id))).get();
  if (!row) return nope("That value was already taken back.");
  const fact = db.select().from(facts_registry).where(eq(facts_registry.fact_id, input.fact_id)).get();
  if (!fact) return nope("No registry fact with this id.");
  const where = valueWhere(input.scope, input.scope_id, (id) => db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, id)).get()?.name ?? "this RFP");
  return {
    says: `Take back ${row.value_text} for ${fact.label} on ${where}, so it reads the registry's ${fact.value_text} again`,
    shows: { fact: fact.label, kept: row.value_text, registry: fact.value_text, where },
    versions: { [`fact_values:${input.fact_id}:${input.scope}:${input.scope_id}`]: digest(row.value_text, row.set_at), ...registryVersion(fact) },
  };
}

/** A card for the answer to a request: apply its value, or close it. */
export function requestPreview(db: Db, input: { request_id: string; decision: "apply" | "dismiss"; value_text?: string | null }): Preview {
  const r = db.select().from(fact_requests).where(eq(fact_requests.request_id, input.request_id)).get();
  if (!r || r.status !== "open") return nope("That request was already answered. Reload to see the answer.");
  const proposed = proposalOf(db, r.fact_id);
  if (proposed && isActionRefusal(proposed) && input.decision === "apply") return proposed;
  const known = proposed && !isActionRefusal(proposed) ? proposed : null;
  const given = input.value_text?.trim() ?? "";
  if (given && known?.kind !== "question") return nope("Only a question from sent bids takes a value of your own.");
  const versions = { [`fact_requests:${r.request_id}`]: digest(r.status, r.value_text) };
  if (known?.kind === "question") {
    const value = given || r.value_text;
    if (input.decision === "apply" && !value) return nope(`Give the value for ${known.label} first.`);
    const flag = input.decision === "apply" ? questionFlag(db, value) : null;
    const bids = questionDetails(db, [r.fact_id]).get(r.fact_id)?.bids ?? 0;
    return {
      says: input.decision === "apply" ? `Add ${known.label} as a fact, with the value on this card, kept by you and checked today` : `Close the question on ${known.label}, adding nothing`,
      shows: { fact: known.label, value, department: known.department, seen_in_bids: bids, ...(flag ? { certification_check: flag } : {}) },
      versions,
    };
  }
  if (known || proposed) {
    const asker = actorName(r.requested_by, roster(db));
    const gate = known?.kind === "gate" ? known : null;
    const label = gate ? newFactRow(r.value_text, gate.holder).label : r.value_text.replace(/\.$/, "");
    return {
      says: input.decision === "apply" && gate ? `Add “${label}” to the registry (${HELD_BY[gate.holder].toLowerCase()}), as ${asker} proposed` : `Close ${asker}'s proposal of “${label}”, adding nothing`,
      shows: { fact: label, holds_it: gate ? HOLDER_WORDS[gate.holder] : null, said_by: gate?.said_by ?? null, proposed_by: asker, why: r.reason },
      versions,
    };
  }
  const fact = db.select().from(facts_registry).where(eq(facts_registry.fact_id, r.fact_id)).get();
  if (!fact) return nope("No registry fact with this id.");
  const asker = actorName(r.requested_by, roster(db));
  return {
    says: input.decision === "apply" ? `Change ${fact.label} from ${fact.value_text} to ${r.value_text} in the registry, as ${asker} asked` : `Close ${asker}'s request to change ${fact.label} to ${r.value_text}, keeping ${fact.value_text}`,
    shows: { fact: fact.label, registry: fact.value_text, asked: r.value_text, asked_by: asker, why: r.reason },
    versions: { ...versions, ...registryVersion(fact) },
  };
}


/** Defined once: the choice under an accepted change, and the steward's answer to a request. */
export const FACT_HOME_ACTIONS = {
  fact_place_change: defineAction({
    name: "fact_place_change",
    title: "Place an answer's new figure for a fact",
    describe: "Places an accepted change's new figure for a fact: kept for this RFP, added as a scoped fact, or made the fact's value.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1).describe("The RFP's id."), change_id: z.string().min(1).describe("The accepted change's id, from the RFP's Changes page."), fact_id: z.string().min(1).describe("The fact's id, from Facts."), home: z.enum(["keep", "scoped", "update"]).describe("keep for this RFP only, scoped to add a scoped fact, update to make it the fact's value.") }),
    refresh: (i) => [`/rfps/${i.rfp_id}`, "/content/facts"],
    preview: (i, { db }) => placeFactPreview(db, i),
    lasting: "Answers are read against the figure where it is placed, until someone changes it on Facts.",
    run: (i, { db, principal }): FactHomeResult => {
      const c = db.select({ rfp_id: proposed_changes.rfp_id }).from(proposed_changes).where(eq(proposed_changes.proposed_change_id, i.change_id)).get();
      if (c?.rfp_id !== i.rfp_id) return { ok: false, message: "That change is not on this RFP." };
      return placeFact(db, { ...i, actor_id: principal.actor_id });
    },
  }),
  fact_value_remove: defineAction({
    name: "fact_value_remove",
    title: "Take back a fact's value for an RFP or line of business",
    describe: "Takes back a fact's value set for one RFP or one line of business, so the registry's value applies again.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ fact_id: z.string().min(1).describe("The fact's id, from Facts."), scope: z.enum(FACT_VALUE_SCOPES), scope_id: z.string().min(1).describe("The RFP's id, the line of business, or the company (TSI_CANADA, DEBTNEXT, VETVANTAGE) the value was set for.") }),
    // A value kept for an RFP is that RFP's, so a closed one refuses the take-back like any other write on it.
    rfp: (i) => (i.scope === "rfp" ? i.scope_id : ""),
    refresh: (i) => ["/content/facts", ...(i.scope === "rfp" ? [`/rfps/${i.scope_id}`] : [])],
    preview: (i, { db }) => removeValuePreview(db, i),
    lasting: "The kept value is gone; keeping it again starts from an answer's edit.",
    run: (i, { db, principal }) => removeFactValue(db, { ...i, actor_id: principal.actor_id }),
  }),
  /** D-194 3e: a fact someone heard, proposed on a gate that reads unmet for lack of TSI evidence. */
  fact_propose: defineAction({
    name: "fact_propose",
    title: "Propose a fact on a gate",
    describe:
      "Proposes a new registry fact, and what holds it, on a gate TSI's evidence cannot meet yet, for a super admin to confirm on Facts.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id: z.string().min(1).describe("The RFP's id."),
      gate_id: z.string().min(1).describe("The gate's id, from the RFP's Requirements page."),
      statement: z.string().trim().min(1).max(STATEMENT_MAX).describe("What is true, in the person's words, naming what holds it: for example \"The Genesis contact center platform is FedRAMP Moderate authorized.\""),
      holder: z.enum(HOLDERS).describe("What holds it: tsi for TSI itself, platform for a TSI platform or system, vendor for a vendor or partner."),
      said_by: z.string().trim().max(SAID_BY_MAX).nullish().describe("Who said so and when, or null when the person did not say."),
    }),
    editable: ["statement", "said_by"],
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
    title: "Answer a request or question about a fact",
    describe: "Answers a request to update a fact, a proposed fact, or a question from sent bids, with the person's own value for a question.",
    class: "do",
    who: "writer",
    // A person presses it, never Ask on its own: a fact is TSI's record on a person's word. Its way back is the next act.
    undo: "none",
    back: { act: "fact_request_undo" },
    input: z.object({
      request_id: z.string().min(1).describe("The request's id, from Facts."),
      decision: z.enum(["apply", "dismiss"]),
      value_text: z.string().trim().max(2000).nullish().describe("For a question only: the value the person gives, or null to keep the suggested value."),
      vouched: z.boolean().nullish().describe("For a question only: true when the person has read the certification flag on the value and still adds it, or null when nothing was flagged."),
    }),
    // Both are the person's on Ask's card: their own value, and whether they add a flagged one anyway.
    editable: ["value_text", "vouched"],
    refresh: () => ["/content/facts"],
    preview: (i, { db }) => requestPreview(db, i),
    lasting: "The answer stands, and a fact it added reaches every draft, until someone takes it back with Undo.",
    run: (i, { db, principal }) => decideFactRequest(db, { ...i, actor_id: principal.actor_id, correlation_id: principal.correlation_id, via: principal.via }),
  }),
  /** D-513. Undo of an answer: the request opens again, and a fact it added goes, through D-539's delete. */
  fact_request_undo: defineAction({
    name: "fact_request_undo",
    title: "Take back an answer to a fact request",
    describe: "Opens a fact request or question again, and removes the fact its answer added.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "fact_request_decide" },
    input: z.object({ batch: z.string().min(1).describe("The answer's batch, from fact_request_decide's result.") }),
    refresh: () => ["/content/facts"],
    preview: (i, { db }) => answerUndoPreview(db, i),
    lasting: "The request is open again; answering it again puts the fact back.",
    run: (i, { db, principal }) => {
      const r = undoFactAnswer(db, principal, i);
      return r.ok ? { ok: true as const, message: r.message } : nope(r.message);
    },
  }),
};
