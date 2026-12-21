import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, jobs, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import type { DiffPart } from "@/lib/export/changes-view";
import { citedOrder, stripMarkers } from "@/lib/export/word-tags";
import { countGrouped } from "@/lib/format/count";
import { actorName } from "@/lib/shell/people";
import { RETIRED_TRUST } from "./cleanup";
import { editContentItem } from "./edit";
import { decidedIds } from "./inbox";
import { notPractice } from "@/lib/tour/practice-scope";
import { recordEvent } from "@/lib/domain/events";
import { peopleNames } from "@/lib/people/roster";
import { applyChange, changeParts } from "./edit-diff";
import { CANDIDATE_PREFIX, groupEdits, type EditGroup, type EditedAnswer } from "./edit-groups";
import { rowNamesFor } from "@/lib/extract/row-name";

export { applyChange, changeParts, editChanges, type EditChange } from "./edit-diff";
export { groupEdits, type EditGroup, type EditedAnswer, type EntryText } from "./edit-groups";

/**
 * Learn from edits, as proposals only. When people keep making the same change to
 * words a draft took from a library entry, across more than one RFP, the change is offered back
 * to that entry in the Inbox: "Changed in 6 answers across 3 RFPs by 2 people". Plain word
 * diffs find and group the changes; no model is asked, and nothing here reaches a prompt.
 *
 * A sweep (`runEditProposalSweep`) compares every drafted answer with the words people left on
 * it and keeps what it found on its own `jobs` row, so reading the Inbox never re-diffs the RFPs.
 * A person decides each proposal the way they decide any Inbox answer: accepting writes the
 * entry's next version through `editContentItem` (an approved entry goes back to review, so
 * trust stays a person's act, rule 12), and dismissing writes `content.candidate_dismissed`.
 * A proposal nobody acts on lapses `EDIT_PROPOSAL_OPEN_DAYS` after the last time the edit was
 * made. No table and no new event type: the proposals are the last sweep's, less the decided.
 */

export const EDIT_SWEEP_KIND = "library_edit_sweep";

/**
 * For every question, its machine draft (the first version a run wrote, before anyone edited it)
 * and the last version a person edited after it. Answers typed from scratch have no draft.
 */
function editedAnswers(db: Db): EditedAnswer[] {
  const rows = db
    .select({ r: response_items, label: requirements.source_label, ordinal: requirements.ordinal, rfp_name: rfp_opportunities.rfp_name, issuer: rfp_opportunities.issuer_name })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .innerJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, response_items.rfp_id))
    // D-132: edits on a practice RFP never propose library changes.
    .where(notPractice(response_items.rfp_id))
    .orderBy(asc(response_items.requirement_id), asc(response_items.version))
    .all();
  const byReq = new Map<string, typeof rows>();
  for (const row of rows) byReq.set(row.r.requirement_id, [...(byReq.get(row.r.requirement_id) ?? []), row]);
  const out: EditedAnswer[] = [];
  for (const versions of byReq.values()) {
    const draft = versions.find((v) => v.r.ai_run_id && !v.r.edited_by);
    if (!draft) continue;
    const last = versions.findLast((v) => v.r.version > draft.r.version && v.r.edited_by);
    if (!last?.r.edited_by) continue;
    out.push({
      requirement_id: draft.r.requirement_id,
      rfp_id: draft.r.rfp_id,
      rfp_name: draft.rfp_name,
      issuer: draft.issuer,
      label: "",
      drafted: stripMarkers(draft.r.response_text),
      edited: stripMarkers(last.r.response_text),
      editor: last.r.edited_by,
      edited_at: last.r.edited_at ?? last.r.created_at,
      sources: [...new Set([...draft.r.source_content_item_ids, ...citedOrder(draft.r.response_text)])],
    });
  }
  // D-585: each row named as its page names it, in one read for all of them.
  const names = rowNamesFor(db, out.map((o) => o.requirement_id));
  for (const o of out) o.label = names.get(o.requirement_id) ?? o.label;
  return out;
}

function usableEntries(db: Db, ids: string[]): Array<typeof content_items.$inferSelect> {
  if (!ids.length) return [];
  return db
    .select()
    .from(content_items)
    .where(inArray(content_items.content_item_id, ids))
    .all()
    .filter((e) => e.content_type !== "attachment" && !(RETIRED_TRUST as readonly string[]).includes(e.trust_status));
}

export interface EditSweepResult {
  at: string;
  /** Drafted answers a person edited afterwards. */
  compared: number;
  proposals: number;
  message: string;
}

interface SweepRecord {
  message: string;
  compared: number;
  groups: EditGroup[];
}

/**
 * The sweep step. Free (no model), safe to run as often as wanted: it only
 * replaces what the last sweep found. Seam: the weekly sweep runner (retrieve/sweep.ts) calls this with its own clock; the Inbox's "Compare again" calls it by hand.
 */
export async function runEditProposalSweep(db: Db, now: Date = new Date()): Promise<EditSweepResult> {
  const answers = editedAnswers(db);
  const entries = usableEntries(db, [...new Set(answers.flatMap((a) => a.sources))]).map((e) => ({ content_item_id: e.content_item_id, body: e.content_text_or_reference }));
  const groups = groupEdits(answers, entries);
  const at = now.toISOString();
  const open = groups.filter((g) => g.expires_at > at).length;
  const message = `Compared ${countGrouped(answers.length, "edited answer")}. ${open ? `${countGrouped(open, "edit")} made again in more than one RFP.` : "No edit repeats across RFPs yet."}`;
  const record: SweepRecord = { message, compared: answers.length, groups };
  // A finished row that holds the sweep's result, not work for the queue, so not `enqueue`.
  db.insert(jobs)
    .values({ kind: EDIT_SWEEP_KIND, rfp_id: null, correlation_id: `library-edit-sweep-${randomUUID()}`, status: "succeeded", progress: 1, progress_message: message, result: record, created_at: at, started_at: at, finished_at: at })
    .run();
  return { at, compared: answers.length, proposals: open, message };
}

/** When the last sweep ran and what it said, or null before the first. */
export function lastEditSweep(db: Db): { job_id: string; at: string; message: string; groups: EditGroup[] } | null {
  const j = db.select().from(jobs).where(and(eq(jobs.kind, EDIT_SWEEP_KIND), eq(jobs.status, "succeeded"))).orderBy(desc(jobs.finished_at)).get();
  if (!j) return null;
  const r = (j.result ?? {}) as Partial<SweepRecord>;
  return { job_id: j.job_id, at: j.finished_at ?? j.created_at, message: r.message ?? "", groups: r.groups ?? [] };
}

export interface EditProposal extends EditGroup {
  title: string;
  version: number;
  trust_status: string;
  by: string[];
  parts: DiffPart[];
}

/** The last sweep's proposals that still stand: not decided, not lapsed, and still true of the entry's words. */
export function editProposals(db: Db, now: Date = new Date()): { proposals: EditProposal[]; swept_at: string | null } {
  const last = lastEditSweep(db);
  if (!last) return { proposals: [], swept_at: null };
  const at = now.toISOString();
  const decided = decidedIds(db);
  const live = last.groups.filter((g) => g.expires_at > at && !decided.has(g.id));
  const entries = new Map(usableEntries(db, [...new Set(live.map((g) => g.content_item_id))]).map((e) => [e.content_item_id, e] as const));
  const roster = peopleNames(db);
  const proposals: EditProposal[] = [];
  for (const g of live) {
    const e = entries.get(g.content_item_id);
    if (!e) continue;
    const after = applyChange(e.content_text_or_reference, g);
    // Someone already made the change, or the words moved on since the sweep.
    if (after === e.content_text_or_reference) continue;
    proposals.push({ ...g, title: e.title, version: e.version, trust_status: e.trust_status, by: g.people.map((p) => actorName(p, roster)), parts: changeParts(e.content_text_or_reference, after) });
  }
  return { proposals, swept_at: last.at };
}

/** "Changed in 6 answers across 3 RFPs by 2 people". */
export function proposalSummary(p: Pick<EditGroup, "answers" | "rfps" | "people">): string {
  return `Changed in ${countGrouped(p.answers, "answer")} across ${countGrouped(p.rfps, "RFP")} by ${p.people.length === 1 ? "one person" : countGrouped(p.people.length, "person", "people")}`;
}

export type EditProposalDecision = { as: "accept" } | { as: "dismiss"; note?: string };

/** A person's decision on one proposal. Accepting writes the entry's next version; nothing else changes. */
export function decideEditProposal(
  db: Db,
  input: { proposal_id: string; decision: EditProposalDecision; actor_id: string; now?: Date },
): { ok: true; message: string; content_item_id?: string; demoted?: boolean } | { ok: false; message: string } {
  const p = editProposals(db, input.now).proposals.find((x) => x.id === input.proposal_id);
  if (!p) return { ok: false, message: "That edit was already decided, or the entry no longer reads that way." };
  const summary = proposalSummary(p).replace(/^C/, "c");

  if (input.decision.as === "dismiss") {
    recordEvent(db, {
      correlation_id: `library-edit-proposal-${p.id.slice(CANDIDATE_PREFIX.length)}`,
      rfp_id: null,
      event_type: "content.candidate_dismissed",
      actor_type: "user",
      actor_id: input.actor_id,
      reason: input.decision.note?.trim() || null,
      related_object_type: "content_item",
      related_object_id: p.content_item_id,
      metadata: { candidate: p.id, kind: "edit_group", from: p.from, to: p.to, answers: p.answers, rfps: p.rfps },
    });
    return { ok: true, message: "Rejected. The entry is unchanged." };
  }

  const item = db.select().from(content_items).where(eq(content_items.content_item_id, p.content_item_id)).get();
  if (!item) return { ok: false, message: "No such library entry." };
  const r = editContentItem(db, {
    content_item_id: p.content_item_id,
    body: applyChange(item.content_text_or_reference, p),
    actor_id: input.actor_id,
    via: "app",
    base_version: p.version,
    note: `The edit people made on RFPs: ${summary}.`,
    candidate: p.id,
  });
  if (!r.ok) return r;
  return {
    ok: true,
    message: `Saved as version ${r.version} of "${r.item.title}".${r.demoted ? " It is back in To review until someone approves these words." : ""}`,
    demoted: r.demoted,
    content_item_id: r.item.content_item_id,
  };
}
