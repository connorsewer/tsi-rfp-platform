import { and, asc, eq, inArray } from "drizzle-orm";
import type { ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { appendEvent } from "@/lib/actions/events";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import { reverses, UNDID, type Reverser } from "@/lib/actions/reverse";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { response_items, workflow_events } from "@/lib/domain/schema";
import { headingPaths, inDocumentOrder, isHeading } from "@/lib/extract/outline";
import { labelFixer } from "@/lib/rfp/source-label";
import { sectionName } from "./section-name";

export { sectionName };

/**
 * Writer view W1: the hand-off is a section. A writer marks a top heading and
 * everything under it ready ("Mark 3.3 ready"), and Nikki reviews it once. Readiness is the
 * record's own: the latest `section.marked_ready` or `section.reopened` on the heading decides
 * it, and no answer's status changes. The event carries the answer versions it was marked on.
 */

export interface OutlineSection {
  /** The top heading's row. Questions before any heading have no section to mark. */
  section_id: string;
  /** The heading's number as the RFP prints it ("3.3"), when it has one. */
  label: string | null;
  title: string;
  question_ids: string[];
}

export interface SectionState {
  section_id: string;
  state: "ready" | "reopened";
  /** Who took the latest act on it, and when. */
  by: string;
  at: string;
  /** Why it was reopened, when someone said. */
  reason: string | null;
  /** Who last marked it ready: on a reopened section, the writer it went back to. */
  marked_by: string | null;
  /** While ready: requirement_id → the version it was marked on. */
  versions: Record<string, number>;
}

export type SectionResult = { ok: true; message: string } | { ok: false; message: string };

/** Each top heading with the questions under it, in document order. Questions under no heading are left out. */
export function outlineSections(db: Db, rfp_id: string): OutlineSection[] {
  const all = inDocumentOrder(db, rfp_id);
  const rows = all.filter((r) => isHeading(r) || r.kind === "question");
  // Walked over every row, as Draft's list and the Word response walk it (D-244's "right before" counts boilerplate).
  const paths = headingPaths(all);
  const fix = labelFixer(db, rfp_id);
  const sections = new Map<string, OutlineSection>();
  for (const q of rows) {
    if (isHeading(q)) continue;
    const top = paths.get(q.requirement_id)?.[0];
    if (!top) continue;
    let s = sections.get(top.requirement_id);
    if (!s) sections.set(top.requirement_id, (s = { section_id: top.requirement_id, label: fix(top.source_label), title: top.requirement_text, question_ids: [] }));
    s.question_ids.push(q.requirement_id);
  }
  return [...sections.values()];
}


/**
 * The `section.*` events that stand, oldest first. One Undo this turn reversed is left out with the
 * event that reversed it, so the section reads exactly as it did before.
 */
function standingSectionEvents(db: Db, rfp_id: string) {
  const events = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["section.marked_ready", "section.reopened"])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const undone = new Set(events.flatMap((e) => (typeof e.metadata.reverses === "string" ? [e.metadata.reverses, e.event_id] : [])));
  return events.filter((e) => !undone.has(e.event_id));
}

/**
 * Where each marked section stands: its latest `section.*` event, by heading. A section never marked has none.
 * D-261: a mark on a heading that is no longer a top heading (the outline once let a heading with only
 * boilerplate under it hold the next one) counts for the sections now holding the questions it was marked
 * on, read here, so no stored event changes.
 */
export function sectionStates(db: Db, rfp_id: string): Map<string, SectionState> {
  const states = new Map<string, SectionState>();
  const events = standingSectionEvents(db, rfp_id);
  if (!events.length) return states;
  const sections = outlineSections(db, rfp_id);
  const current = new Set(sections.map((s) => s.section_id));
  const sectionOf = new Map(sections.flatMap((s) => s.question_ids.map((q) => [q, s.section_id] as const)));
  const moved = new Map<string, string[]>();
  for (const e of events) {
    if (!e.related_object_id) continue;
    const marked = e.event_type === "section.marked_ready";
    const versions = marked ? ((e.metadata.versions as Record<string, number>) ?? {}) : {};
    let ids = [e.related_object_id];
    if (!current.has(e.related_object_id)) {
      if (marked) moved.set(e.related_object_id, [...new Set(Object.keys(versions).flatMap((q) => sectionOf.get(q) ?? []))]);
      ids = moved.get(e.related_object_id) ?? [];
    }
    for (const id of ids) {
      const before = states.get(id);
      states.set(id, {
        section_id: id,
        state: marked ? "ready" : "reopened",
        by: e.actor_id,
        at: e.event_at,
        reason: e.reason,
        marked_by: marked ? e.actor_id : (before?.marked_by ?? null),
        versions: Object.fromEntries(Object.entries(versions).filter(([q]) => id === e.related_object_id || sectionOf.get(q) === id)),
      });
    }
  }
  return states;
}

/** The sections marked ready and not reopened since, by heading. */
export function readySections(db: Db, rfp_id: string): Map<string, SectionState> {
  return new Map([...sectionStates(db, rfp_id)].filter(([, s]) => s.state === "ready"));
}

function latestVersions(db: Db, rfp_id: string, question_ids: string[]) {
  const latest = new Map<string, typeof response_items.$inferSelect>();
  if (!question_ids.length) return latest;
  for (const d of db.select().from(response_items).where(and(eq(response_items.rfp_id, rfp_id), inArray(response_items.requirement_id, question_ids))).all()) {
    if ((latest.get(d.requirement_id)?.version ?? 0) < d.version) latest.set(d.requirement_id, d);
  }
  return latest;
}

type Answer = typeof response_items.$inferSelect;
const drafted = (d: Answer | undefined): d is Answer => !!d && d.status !== "not_started" && d.response_text.trim() !== "";

/** The writer hands a section to review. It needs at least one drafted answer; the rest can still be open. */
export function markSectionReady(db: Db, input: { rfp_id: string; section_id: string; actor_id: string; via?: "ask" }): SectionResult {
  const section = outlineSections(db, input.rfp_id).find((s) => s.section_id === input.section_id);
  if (!section) return { ok: false, message: "That section is not in this RFP's outline any more." };
  const name = sectionName(section);
  if (readySections(db, input.rfp_id).has(section.section_id)) return { ok: false, message: `${name.charAt(0).toUpperCase()}${name.slice(1)} is already marked ready.` };
  const latest = latestVersions(db, input.rfp_id, section.question_ids);
  const answers = section.question_ids.map((id) => latest.get(id)).filter(drafted);
  if (!answers.length) return { ok: false, message: `Nothing in ${name} is drafted yet, so there is nothing to review.` };
  recordEvent(db, {
    correlation_id: `section-${section.section_id}`,
    rfp_id: input.rfp_id,
    event_type: "section.marked_ready",
    actor_type: "user",
    actor_id: input.actor_id,
    previous_state: "open",
    new_state: "ready",
    related_object_type: "section",
    related_object_id: section.section_id,
    via: input.via,
    metadata: {
      label: section.label,
      title: section.title,
      versions: Object.fromEntries(answers.map((d) => [d.requirement_id, d.version])),
      response_item_ids: answers.map((d) => d.response_item_id),
      drafted: answers.length,
      total: section.question_ids.length,
    },
  });
  const open = section.question_ids.length - answers.length;
  return { ok: true, message: `Marked ${name} ready for review${open ? `, with ${open} still to draft` : ""}.` };
}

/**
 * Undo this turn takes back a mark or a reopen Ask made, while it is still the
 * section's latest. The opposite event goes on the record naming the one it reverses, and both drop
 * out of `sectionStates`, so the section is as it was, its earlier mark and versions included.
 */
export const reverseSectionEvent: Reverser = (db, e, by) => {
  const m = e.metadata as { label?: string | null; title?: string | null };
  const name = sectionName({ label: m.label ?? null, title: m.title ?? null });
  const latest = standingSectionEvents(db, e.rfp_id ?? "")
    .filter((x) => x.related_object_id === e.related_object_id)
    .at(-1);
  if (latest?.event_id !== e.event_id) return { ok: false, why: `${name.charAt(0).toUpperCase()}${name.slice(1)} has changed since, so it stays as it is now.` };
  const marked = e.event_type === "section.marked_ready";
  appendEvent(db, by.principal, {
    rfp_id: e.rfp_id,
    event_type: marked ? "section.reopened" : "section.marked_ready",
    previous_state: marked ? "ready" : "open",
    new_state: marked ? "open" : "ready",
    reason: UNDID,
    related_object_type: "section",
    related_object_id: e.related_object_id,
    metadata: { label: m.label ?? null, title: m.title ?? null, ...reverses(e, by) },
  });
  return { ok: true };
};

/** Back to the writer: the section is open again, until someone marks it ready. */
export function reopenSection(db: Db, input: { rfp_id: string; section_id: string; actor_id: string; reason?: string; via?: "ask" }): SectionResult {
  const section = outlineSections(db, input.rfp_id).find((s) => s.section_id === input.section_id);
  const name = section ? sectionName(section) : "this section";
  if (!readySections(db, input.rfp_id).has(input.section_id)) return { ok: false, message: `${name.charAt(0).toUpperCase()}${name.slice(1)} is not marked ready.` };
  recordEvent(db, {
    correlation_id: `section-${input.section_id}`,
    rfp_id: input.rfp_id,
    event_type: "section.reopened",
    actor_type: "user",
    actor_id: input.actor_id,
    previous_state: "ready",
    new_state: "open",
    reason: input.reason?.trim() || null,
    related_object_type: "section",
    related_object_id: input.section_id,
    via: input.via,
    metadata: { label: section?.label ?? null, title: section?.title ?? null },
  });
  return { ok: true, message: `Reopened ${name}.` };
}

/*
 * The cards for these two acts. Ask runs them itself (Undo this turn reverses each),
 * so a card is drawn only in a conversation that read outside text while ASK_ACTS_MARKED=cards. A
 * section's number and heading are the buyer's words, so the sentence comes back to Ask labelled.
 */

const named = (section: OutlineSection) => sectionName(section);
const capital = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/** What marking a section ready would do: the answers it would hand over, and what is still open. */
export function markReadyPreview(db: Db, input: { rfp_id: string; section_id: string }): ActionPreview | ActionRefusal {
  const section = outlineSections(db, input.rfp_id).find((s) => s.section_id === input.section_id);
  if (!section) return refuse("invalid_input", "That section is not in this RFP's outline. Read the Document again for its id.");
  const name = named(section);
  if (readySections(db, input.rfp_id).has(section.section_id)) return refuse("invalid_input", `${capital(name)} is already marked ready.`);
  const latest = latestVersions(db, input.rfp_id, section.question_ids);
  const answers = section.question_ids.map((id) => latest.get(id)).filter(drafted);
  if (!answers.length) return refuse("invalid_input", `Nothing in ${name} is drafted yet, so there is nothing to review.`);
  const open = section.question_ids.length - answers.length;
  return {
    says: `Mark ${name} ready for review${open ? `, with ${open} still to draft` : ""}`,
    shows: { section: name, drafted: answers.length, total: section.question_ids.length },
    versions: { [`section:${section.section_id}`]: digest(sectionStates(db, input.rfp_id).get(section.section_id)?.at ?? null, answers.map((a) => [a.requirement_id, a.version])) },
    from: "buyer_file",
  };
}

/** What reopening a ready section would do. */
export function reopenPreview(db: Db, input: { rfp_id: string; section_id: string; reason?: string }): ActionPreview | ActionRefusal {
  const section = outlineSections(db, input.rfp_id).find((s) => s.section_id === input.section_id);
  const name = section ? named(section) : "this section";
  const ready = readySections(db, input.rfp_id).get(input.section_id);
  if (!ready) return refuse("invalid_input", `${capital(name)} is not marked ready.`);
  const reason = input.reason?.trim();
  return {
    says: `Reopen ${name}${reason ? `, asking for: ${reason}` : ""}`,
    shows: { section: name, marked_by: ready.marked_by, reason: reason || null },
    versions: { [`section:${input.section_id}`]: digest(ready.at, ready.by) },
    from: "buyer_file",
  };
}
