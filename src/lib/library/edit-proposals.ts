import { createHash, randomUUID } from "node:crypto";
import { diffWords } from "diff";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, jobs, people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import type { DiffPart } from "@/lib/export/changes-view";
import { citedOrder, stripMarkers } from "@/lib/export/word-tags";
import { countGrouped } from "@/lib/format/count";
import { actorName } from "@/lib/shell/people";
import { RETIRED_TRUST } from "./cleanup";
import { editContentItem } from "./edit";
import { decidedIds, issuerNamedIn } from "./inbox";
import { notPractice } from "@/lib/tour/practice-scope";

/**
 * AI plan 4.3: learn from edits, as proposals only. When people keep making the same change to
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

/** A change counts once it was made in at least this many answers, across at least this many RFPs. */
export const EDIT_GROUP_MIN = { answers: 2, rfps: 2 } as const;
/** Days a proposal stays open after the edit was last made. */
export const EDIT_PROPOSAL_OPEN_DAYS = 60;
/** A change longer than this is a rewrite, not an edit that recurs. */
const MAX_CHANGE_CHARS = 400;
/** Words of context an added phrase is anchored to, so it can be placed in the entry. */
const ANCHOR_WORDS = 3;
/** Unchanged words between two changed runs that still make them one change. */
const BRIDGE_WORDS = 2;
/** Words of the entry shown on either side of a change. */
const CONTEXT_WORDS = 12;

export const EDIT_SWEEP_KIND = "library_edit_sweep";
const CANDIDATE_PREFIX = "edit_group:";

// ------------------------------------------------------------ pure text work

export interface EditChange {
  /** The drafted words, as they read in the library entry. */
  from: string;
  /** What people changed them to. Empty when they took the words out. */
  to: string;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const wordsOf = (s: string) => squash(s).split(" ").filter(Boolean);
/** Two phrases that differ only in case, spacing or punctuation are the same phrase. */
const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Takes off the words both ends share, so "24/7 from" to "from 8 to 8 from" reads "24/7" to "from 8 to 8". */
function trimShared(from: string, to: string): [string, string] {
  const a = wordsOf(from);
  const b = wordsOf(to);
  let start = 0;
  let end = 0;
  while (a.length - start - end > 1 && b.length - start - end > 1 && a[start] === b[start]) start++;
  while (a.length - start - end > 1 && b.length - start - end > 1 && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [a.slice(start, a.length - end).join(" "), b.slice(start, b.length - end).join(" ")];
}

/** Two runs of words with a space between, unless the second opens on punctuation (", reviewed"). */
const joinWords = (a: string, b: string) => squash(/^[,.;:!?)]/.test(b) ? `${a}${b}` : `${a} ${b}`);

/** The phrase as whole words, with any run of spaces or line breaks between them. */
function phrasePattern(phrase: string, lead = ""): RegExp {
  return new RegExp(`${lead}(?<![\\p{L}\\p{N}])${wordsOf(phrase).map(escape).join("\\s+")}(?![\\p{L}\\p{N}])`, "gu");
}

/**
 * The changes between a drafted answer and the words a person left, one per changed run. An
 * added phrase with nothing taken out is anchored to the words before it (or after it, at the
 * start), so every change reads as "these words became those".
 */
export function editChanges(drafted: string, edited: string): EditChange[] {
  const out: EditChange[] = [];
  let del = "";
  let add = "";
  let before = "";
  let open = false;
  const flush = (after: string) => {
    if (!open) return;
    let from = squash(del);
    let to = squash(add);
    del = add = "";
    open = false;
    [from, to] = trimShared(from, to);
    if (!from) {
      const pre = wordsOf(before).slice(-ANCHOR_WORDS).join(" ");
      const post = wordsOf(after).slice(0, ANCHOR_WORDS).join(" ");
      if (pre) [from, to] = [pre, joinWords(pre, to)];
      else if (post) [from, to] = [post, joinWords(to, post)];
      else return;
    }
    if (bare(from) === bare(to) || from.length > MAX_CHANGE_CHARS || to.length > MAX_CHANGE_CHARS) return;
    out.push({ from, to });
  };
  const parts = diffWords(drafted, edited);
  parts.forEach((p, i) => {
    const next = parts[i + 1];
    if (p.added) {
      add += p.value;
      open = true;
    } else if (p.removed) {
      del += p.value;
      open = true;
    } else if (open && next && (next.added || next.removed) && wordsOf(p.value).length <= BRIDGE_WORDS) {
      // A word or two left alone between two changed runs: one change, as a person reads it.
      del += p.value;
      add += p.value;
    } else {
      flush(p.value);
      before = p.value;
    }
  });
  flush("");
  return out;
}

/**
 * The entry's words with the change made everywhere the drafted phrase appears; the same words
 * when it doesn't. A lone plain word ("will", "the") that the entry uses more than once can't
 * say which one people meant, so it is left alone too.
 */
export function applyChange(body: string, change: EditChange): string {
  const pattern = phrasePattern(change.from);
  const hits = body.match(pattern)?.length ?? 0;
  if (!hits || (hits > 1 && wordsOf(change.from).length === 1 && !/\d/.test(change.from))) return body;
  // Taking words out takes one space with them, so no gap is left behind.
  if (!change.to) return body.replace(phrasePattern(change.from, "[ \\t]?"), "");
  return body.replace(pattern, () => change.to);
}

/** The entry's words against the changed words, trimmed to a few words either side of each change. */
export function changeParts(before: string, after: string): DiffPart[] {
  const parts: DiffPart[] = diffWords(before, after).map((d, i, all) => {
    const kind = d.added ? "add" : d.removed ? "del" : "same";
    // Struck words would run straight into the new ones ("We deliverat least").
    const gap = kind === "del" && all[i + 1]?.added && !/\s$/.test(d.value) ? " " : "";
    return { kind, text: d.value + gap };
  });
  return parts.map((p, i) => {
    if (p.kind !== "same") return p;
    const w = p.text.split(/(\s+)/);
    const words = w.filter((x) => x.trim()).length;
    const first = i === 0;
    const last = i === parts.length - 1;
    if (first && words > CONTEXT_WORDS) return { ...p, text: `…${tail(p.text, CONTEXT_WORDS)}` };
    if (last && words > CONTEXT_WORDS) return { ...p, text: `${head(p.text, CONTEXT_WORDS)}…` };
    if (!first && !last && words > CONTEXT_WORDS * 2) return { ...p, text: `${head(p.text, CONTEXT_WORDS)} … ${tail(p.text, CONTEXT_WORDS)}` };
    return p;
  });
}

const head = (text: string, n: number) => text.match(new RegExp(`^\\s*(?:\\S+\\s+){0,${n - 1}}\\S+`))?.[0] ?? text;
const tail = (text: string, n: number) => text.match(new RegExp(`\\S+(?:\\s+\\S+){0,${n - 1}}\\s*$`))?.[0] ?? text;

// ------------------------------------------------------------ grouping

/** One answer a person edited after it was drafted: the drafted words and the words they left. */
export interface EditedAnswer {
  requirement_id: string;
  rfp_id: string;
  rfp_name: string;
  issuer: string;
  label: string;
  drafted: string;
  edited: string;
  editor: string;
  edited_at: string;
  /** Library entries the draft was written from. */
  sources: string[];
}

export interface EntryText {
  content_item_id: string;
  body: string;
}

export interface EditGroup {
  /** `edit_group:<hash>`: the Inbox's candidate id, so a decision is recorded like any other. */
  id: string;
  content_item_id: string;
  from: string;
  to: string;
  answers: number;
  rfps: number;
  /** Actor ids of the people who left the edit. */
  people: string[];
  /** Where it was made, newest first, at most six. */
  examples: Array<{ rfp_id: string; rfp_name: string; requirement_id: string; label: string }>;
  last_edit_at: string;
  expires_at: string;
}

const groupId = (entry: string, c: EditChange) => `${CANDIDATE_PREFIX}${createHash("sha1").update(`${entry}\u0000${bare(c.from)}\u0000${squash(c.to).toLowerCase()}`).digest("hex").slice(0, 20)}`;

const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString();

/**
 * Pure. Each change people made to words a draft took from a library entry, grouped by entry and
 * change; only the ones made in `EDIT_GROUP_MIN` answers across as many RFPs are kept. A change
 * that names the RFP's client is left out: it was written for that client.
 */
export function groupEdits(answers: EditedAnswer[], entries: EntryText[]): EditGroup[] {
  const bodies = new Map(entries.map((e) => [e.content_item_id, e.body] as const));
  const groups = new Map<string, EditGroup & { requirementIds: Set<string>; rfpIds: Set<string>; who: Set<string> }>();
  const newestFirst = [...answers].sort((a, b) => b.edited_at.localeCompare(a.edited_at));
  for (const a of newestFirst) {
    const seen = new Set<string>();
    for (const change of editChanges(a.drafted, a.edited)) {
      if (issuerNamedIn(a.issuer, change.to) && !issuerNamedIn(a.issuer, change.from)) continue;
      for (const entry of new Set(a.sources)) {
        const body = bodies.get(entry);
        if (!body || applyChange(body, change) === body) continue;
        const id = groupId(entry, change);
        // One answer counts once per group, however many times it made the change.
        if (seen.has(id)) continue;
        seen.add(id);
        let g = groups.get(id);
        if (!g) {
          g = { id, content_item_id: entry, ...change, answers: 0, rfps: 0, people: [], examples: [], last_edit_at: a.edited_at, expires_at: "", requirementIds: new Set(), rfpIds: new Set(), who: new Set() };
          groups.set(id, g);
        }
        g.requirementIds.add(a.requirement_id);
        g.rfpIds.add(a.rfp_id);
        g.who.add(a.editor);
        if (g.examples.length < 6) g.examples.push({ rfp_id: a.rfp_id, rfp_name: a.rfp_name, requirement_id: a.requirement_id, label: a.label });
      }
    }
  }
  return [...groups.values()]
    .map(({ requirementIds, rfpIds, who, ...g }) => ({ ...g, answers: requirementIds.size, rfps: rfpIds.size, people: [...who], expires_at: addDays(g.last_edit_at, EDIT_PROPOSAL_OPEN_DAYS) }))
    .filter((g) => g.answers >= EDIT_GROUP_MIN.answers && g.rfps >= EDIT_GROUP_MIN.rfps)
    .sort((a, b) => b.answers - a.answers || b.rfps - a.rfps || b.last_edit_at.localeCompare(a.last_edit_at));
}

// ------------------------------------------------------------ reading the RFPs

/**
 * For every question, its machine draft (the first version a run wrote, before anyone edited it)
 * and the last version a person edited after it. Answers typed from scratch have no draft.
 */
export function editedAnswers(db: Db): EditedAnswer[] {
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
      label: draft.label ?? `#${draft.ordinal + 1}`,
      drafted: stripMarkers(draft.r.response_text),
      edited: stripMarkers(last.r.response_text),
      editor: last.r.edited_by,
      edited_at: last.r.edited_at ?? last.r.created_at,
      sources: [...new Set([...draft.r.source_content_item_ids, ...citedOrder(draft.r.response_text)])],
    });
  }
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

// ------------------------------------------------------------ the sweep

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
 * AI plan 4.3 / 4.4: the sweep step. Free (no model), safe to run as often as wanted: it only
 * replaces what the last sweep found. Seam: the weekly sweep runner (retrieve/sweep.ts, AI plan
 * 4.4) calls this with its own clock; the Inbox's "Compare again" calls it by hand.
 */
export async function runEditProposalSweep(db: Db, now: Date = new Date()): Promise<EditSweepResult> {
  const answers = editedAnswers(db);
  const entries = usableEntries(db, [...new Set(answers.flatMap((a) => a.sources))]).map((e) => ({ content_item_id: e.content_item_id, body: e.content_text_or_reference }));
  const groups = groupEdits(answers, entries);
  const at = now.toISOString();
  const open = groups.filter((g) => g.expires_at > at).length;
  const message = `Compared ${countGrouped(answers.length, "edited answer")}. ${open ? `${countGrouped(open, "edit")} made again in more than one RFP.` : "No edit repeats across RFPs yet."}`;
  const record: SweepRecord = { message, compared: answers.length, groups };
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

// ------------------------------------------------------------ reading and deciding

export interface EditProposal extends EditGroup {
  title: string;
  version: number;
  trust_status: string;
  /** Names of the people who made the edit. */
  by: string[];
  /** The entry's words around the change, with the change marked. */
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
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));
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
    db.insert(workflow_events)
      .values({
        correlation_id: `library-edit-proposal-${p.id.slice(CANDIDATE_PREFIX.length)}`,
        rfp_id: null,
        event_type: "content.candidate_dismissed",
        actor_type: "user",
        actor_id: input.actor_id,
        reason: input.decision.note?.trim() || null,
        related_object_type: "content_item",
        related_object_id: p.content_item_id,
        metadata: { candidate: p.id, kind: "edit_group", from: p.from, to: p.to, answers: p.answers, rfps: p.rfps },
      })
      .run();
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
    message: `Saved as version ${r.version} of "${r.item.title}".${r.demoted ? " It's back in To review until someone approves these words." : ""}`,
    demoted: r.demoted,
    content_item_id: r.item.content_item_id,
  };
}
