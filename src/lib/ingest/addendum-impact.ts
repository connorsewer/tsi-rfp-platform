import { policy } from "@/config/policy";
import { onPackage } from "@/lib/domain/package-files";
import { isBackground } from "./file-roles";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { document_chunks, jobs, package_items, requirement_reads, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/export/paths";
import type { AiGateway, JudgeQuestion } from "@/lib/ai-gateway/contracts";
import { storedJudgeRead } from "@/lib/ai-gateway/judge";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import { mapLimit } from "@/lib/concurrency";
import { bestPassageIn, contentWords, passageIndex, type PassageIndex } from "@/lib/draft/sentences";
import { sha256Hex } from "@/lib/text/hash";
import { sendBack } from "@/lib/review/states";
import { parseLooseDate } from "@/lib/retrieve/import/document-classify";
import { dayInZone, timeInZone, validZone, zonedWallToUtc, zoneOr } from "@/lib/time/zone";
import { addFromAddendum, addendumAdditions, type ProposedRequirement } from "./addendum-requirements";

/**
 * D-032. What an addendum changed. A file added after the requirements were read is checked
 * against them without a model: every question number it mentions ("4.01", "Question 3.19")
 * and any new due date it states. The RFP shows the result once, a person applies what holds
 * (move the date, send the affected answers back for another look) and marks it checked.
 */

export interface AddendumMention {
  requirement_id: string;
  label: string;
  excerpt: string;
  /** The latest answer's status, or null when nothing is drafted yet. */
  answer_status: string | null;
  response_item_id: string | null;
  /** How it was found: the addendum names the question, or Jev read a passage as changing it without naming it. */
  by?: "label" | "jev";
}

export { ADDENDUM_DATE_FIELDS, ADDENDUM_DATE_WORDS } from "./addendum-dates";
import type { ADDENDUM_DATE_WORDS } from "./addendum-dates";
import { rowNamer } from "@/lib/extract/row-name";

export interface AddendumDate {
  field: keyof typeof ADDENDUM_DATE_WORDS;
  current: string | null;
  /** YYYY-MM-DD the addendum states. */
  proposed: string;
  /** HH:MM:00 when the addendum states a time of day right after the date ("at 10:00 AM"). */
  time: string | null;
  excerpt: string;
}

export interface AddendumImpact {
  package_item_id: string;
  name: string;
  added_at: string;
  mentions: AddendumMention[];
  dates: AddendumDate[];
  /** Answers already drafted for the questions it mentions: they need another look. */
  drafted: number;
  /** D-130: what it asks that the RFP doesn't have yet, from the stored read. */
  added: ProposedRequirement[];
  /** D-130: mandatory instructions it names that a person already confirmed in the compliance matrix. */
  rechecks: Array<{ requirement_id: string; label: string; excerpt: string; how: string }>;
}

/** "3:00 p.m. CST", "Addendum No. 2": a full stop that doesn't end the sentence. */
const ABBREV = /(?:^|[\s(])(?:(?:[a-z]\.)+[a-z]|no|nos|vs|etc|st|inc|ltd|approx)$/i;

/** Where each sentence ends: a stop before white space (not an abbreviation's), or a line break. */
function isStop(text: string, i: number): boolean {
  if (text[i] === "\n") return true;
  if (!".?!".includes(text[i]) || (i + 1 < text.length && !/\s/.test(text[i + 1]))) return false;
  return text[i] !== "." || !ABBREV.test(text.slice(Math.max(0, i - 12), i));
}

/** The sentence the hit sits in; a long run-on falls back to a window around it. */
const excerptAt = (text: string, at: number, len: number) => {
  let start = at;
  while (start > 0 && !isStop(text, start - 1)) start--;
  let end = at + len;
  while (end < text.length && !isStop(text, end)) end++;
  end = Math.min(text.length, end + 1);
  let cut = false;
  if (end - start > 280) {
    start = Math.max(start, text.lastIndexOf(" ", Math.max(0, at - 100)) + 1);
    end = Math.min(end, at + len + 140);
    cut = true;
  }
  const clip = text.slice(start, end).replace(/\s+/g, " ").trim();
  return cut ? `…${clip}…` : clip;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A label mentioned as itself: "4.01" but not "14.01" or "4.012". Bare numbers need a word before them. */
function labelPattern(label: string): RegExp | null {
  const l = label.trim();
  if (!l || l.startsWith("#")) return null;
  // "4.01", "3.19.a", "A-3": specific enough alone. "12" needs "question 12" or "item 12".
  if (/^\d+$/.test(l)) return new RegExp(`\\b(?:question|item|requirement|q)\\s*#?\\s*${escape(l)}(?![\\d.])`, "i");
  return new RegExp(`(?<![\\w.])${escape(l)}(?![\\w]|\\.\\d)`, "i");
}

const MONTH_DATE = String.raw`(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2},?\s+\d{4}|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}/\d{1,2}/\d{2,4}`;
const DUE_RE = new RegExp(
  String.raw`(?:closing\s+date|due\s+date|submission\s+deadline|deadline\s+for\s+(?:proposals|submissions|responses)|closes|proposals?\s+(?:are|must\s+be|shall\s+be)\s+(?:due|received|submitted))[^.]{0,80}?(${MONTH_DATE})`,
  "gi",
);
const QUESTIONS_RE = new RegExp(String.raw`questions?[^.]{0,60}?(?:deadline|due|no\s+later\s+than|by)[^.]{0,40}?(${MONTH_DATE})`, "gi");
const PRE_BID_RE = new RegExp(String.raw`pre-?\s?(?:bid|proposal)\s+(?:conference|meeting)[^.]{0,80}?(${MONTH_DATE})`, "gi");
const ANSWERS_RE = new RegExp(String.raw`(?:answers?|responses?)\b[^.]{0,40}?\b(?:posted|published|released)[^.]{0,60}?(${MONTH_DATE})`, "gi");
/**
 * A sentence about when answers come out, which the questions pattern would otherwise read as the
 * questions deadline. "Posted" alone isn't enough: "Questions regarding the posted RFP are due" is the deadline.
 */
const ABOUT_ANSWERS = /\b(?:answers?|responses?)\b[^.]{0,40}?\b(?:posted|published|released)\b|\b(?:posted|published|released)\b[^.]{0,20}?\b(?:answers?|responses?)\b/i;
/** A time of day right after a date: "at 10:00 AM", ", 2 p.m.", "@ 14:30". */
const TIME_AFTER = /^\s*(?:,\s*)?(?:at|@|from|beginning\s+at)?\s*(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?\s*m\b\.?)?/i;
/** A zone named after the time ("CST", "CT", "Central"): its clock may not be the RFP's (D-052), so the time isn't read. */
const ZONE_AFTER = /^\s*\(?\s*(?:[A-Z]{1,2}[SD]?T\b|(?:central|eastern|pacific|mountain|atlantic|alaska|hawaii|newfoundland)\b|(?:utc|gmt)\b)/i;

/**
 * The time of day stated right after a date, as HH:MM:00 on the RFP's clock, or null. A bare "10" with
 * no a.m./p.m. or minutes isn't read, nor a time with a zone named after it.
 */
export function timeAfter(rest: string): string | null {
  const head = rest.slice(0, 60);
  const m = TIME_AFTER.exec(head);
  if (!m || (!m[2] && !m[3])) return null;
  if (ZONE_AFTER.test(head.slice(m[0].length))) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? "0");
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
  } else if (h > 23) return null;
  if (min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}:00`;
}

function fileText(db: Db, package_item_id: string): string {
  return db
    .select({ text: document_chunks.text })
    .from(document_chunks)
    .where(eq(document_chunks.package_item_id, package_item_id))
    .orderBy(asc(document_chunks.ordinal))
    .all()
    .map((c) => c.text)
    .join("\n");
}

/**
 * An addendum often changes a question without naming its number ("the
 * insurance minimum is now $5M"). For each question it doesn't name, the passage that shares
 * the most of the question's words is a candidate when it shares at least half of them, and Jev
 * reads whether it changes what the question asks. Reads happen once, in the background when
 * files are added (`readAddendumChanges`); the page only looks up stored reads, so opening it
 * never spends anything.
 */
const ADDENDUM_QUESTION: JudgeQuestion = {
  kind: "noul",
  id: "changes",
  question: "Does this addendum passage change, clarify or add to what the question asks, or how it must be answered?",
};
const CANDIDATE_OVERLAP = 0.5;
const MAX_CANDIDATES = 30;
const PASSAGE_CHARS = 700;

export interface AddendumCandidate {
  requirement_id: string;
  state: { question: string; addendum_passage: string };
}

/** Files whose index is kept: the RFPs with unchecked addenda open at once. A 400-page file's index is about 7 MB, so 8 stay under 60 MB. */
const INDEXES_KEPT = 8;
const indexes = new Map<string, PassageIndex>();
/** How many indexes were built, not served from memory. Tests read it. */
export const addendumIndexStats = { built: 0 };

/**
 * D-466: a file's passage index, kept between requests. Today and every page's shell read the
 * candidates of each unchecked addendum, and building the index is most of that work. The key is
 * the words themselves, not the file and its read time: a scan's picture-read words join the page
 * text later without a new read time, and a kept index must never miss them.
 */
export function addendumIndex(text: string): PassageIndex {
  const key = `${PASSAGE_CHARS}:${sha256Hex(text)}`;
  const kept = indexes.get(key);
  if (kept) {
    // Most recently used goes last, so the oldest is the first to go.
    indexes.delete(key);
    indexes.set(key, kept);
    return kept;
  }
  const made = passageIndex(text, PASSAGE_CHARS);
  addendumIndexStats.built++;
  indexes.set(key, made);
  if (indexes.size > INDEXES_KEPT) indexes.delete(indexes.keys().next().value!);
  return made;
}

export function addendumCandidates(text: string, reqs: Array<{ requirement_id: string; requirement_text: string }>, named: Set<string>): AddendumCandidate[] {
  if (!text.trim()) return [];
  const index = addendumIndex(text);
  return reqs
    .filter((r) => !named.has(r.requirement_id) && new Set(contentWords(r.requirement_text)).size >= 4)
    .map((r) => ({ r, p: bestPassageIn(index, r.requirement_text) }))
    .filter(({ p }) => p.overlap >= CANDIDATE_OVERLAP)
    .sort((a, b) => b.p.overlap - a.p.overlap)
    .slice(0, MAX_CANDIDATES)
    .map(({ r, p }) => ({ requirement_id: r.requirement_id, state: { question: r.requirement_text, addendum_passage: p.text.trim() } }));
}

/** The sentence of a passage that shares the most of the question's words, for the line a person reads. */
export function closestSentence(question: string, passage: string): string {
  const want = new Set(contentWords(question));
  const sentences = passage.split(/(?<=[.!?])\s+|\n+/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  const score = (x: string) => contentWords(x).filter((w) => want.has(w)).length;
  return sentences.reduce((best, x) => (score(x) > score(best) ? x : best), sentences[0] ?? passage.trim());
}

function questionsOf(db: Db, rfp_id: string) {
  return db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
}

function namedIn(text: string, reqs: Array<typeof requirements.$inferSelect>): Set<string> {
  return new Set(reqs.filter((r) => (r.source_label ? labelPattern(r.source_label)?.test(text) : false)).map((r) => r.requirement_id));
}

/** Reads every unchecked addendum's candidates with Jev and stores the reads. Returns how many were read. */
export async function readAddendumChanges(db: Db, gateway: Pick<AiGateway, "judge">, rfp_id: string, correlation_id: string): Promise<number> {
  const reqs = questionsOf(db, rfp_id);
  let read = 0;
  for (const a of addendaToCheck(db, rfp_id)) {
    const text = fileText(db, a.package_item_id);
    const todo = addendumCandidates(text, reqs, namedIn(text, reqs)).filter((c) => !storedJudgeRead(db, c.state, [ADDENDUM_QUESTION]));
    await mapLimit(todo, 4, async (c) => {
      try {
        // Only Jev reads are ever shown (impactOf reads stored Jev reads), so the paid
        // stand-in is never asked; without a Jev key the read fails here and nothing is spent.
        await gateway.judge(c.state, [ADDENDUM_QUESTION], { rfp_id, correlation_id, cache: true, adapter: "typesafe", feature: "addendum_impact" });
        read++;
      } catch {
        // A failed read leaves the question to the label match and the person reading the file.
      }
    });
  }
  return read;
}

export function impactOf(db: Db, rfp_id: string, package_item_id: string): AddendumImpact | null {
  const item = db.select().from(package_items).where(eq(package_items.package_item_id, package_item_id)).get();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!item || !rfp || item.rfp_id !== rfp_id) return null;
  const text = fileText(db, package_item_id);
  const reqs = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all();
  const latest = latestResponses(db, rfp_id);

  const mentions: AddendumMention[] = [];
  for (const r of reqs) {
    const re = r.source_label ? labelPattern(r.source_label) : null;
    const hit = re ? re.exec(text) : null;
    if (!hit) continue;
    const found = latest.get(r.requirement_id);
    const a = found && found.status !== "not_started" ? found : undefined;
    mentions.push({ requirement_id: r.requirement_id, label: r.source_label!, excerpt: excerptAt(text, hit.index, hit[0].length), answer_status: a?.status ?? null, response_item_id: a?.response_item_id ?? null, by: "label" });
  }
  // Questions it changes without naming them, where Jev has already read the passage.
  const named = new Set(mentions.map((m) => m.requirement_id));
  const byId = new Map(reqs.map((r) => [r.requirement_id, r] as const));
  const nameOf = rowNamer(db, rfp_id);
  for (const c of addendumCandidates(text, reqs, named)) {
    const stored = storedJudgeRead(db, c.state, [ADDENDUM_QUESTION]);
    const p = stored ? readNoul(stored, ADDENDUM_QUESTION.id) : null;
    if (p === null || p < policy.drafting.addendum_change_accept.value) continue;
    const r = byId.get(c.requirement_id)!;
    const found = latest.get(r.requirement_id);
    const a = found && found.status !== "not_started" ? found : undefined;
    const passage = closestSentence(r.requirement_text, c.state.addendum_passage);
    mentions.push({
      requirement_id: r.requirement_id,
      label: nameOf(r),
      excerpt: passage.length > 280 ? `${passage.slice(0, 280)}…` : passage,
      answer_status: a?.status ?? null,
      response_item_id: a?.response_item_id ?? null,
      by: "jev",
    });
  }

  // D-130: a confirmed instruction the addendum names may no longer be met the way someone said.
  const confirmed = confirmedInstructions(db, rfp_id);
  const rechecks: AddendumImpact["rechecks"] = [];
  if (confirmed.size) {
    const instructions = db
      .select()
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "instruction"), eq(requirements.mandatory_level, "mandatory")))
      .orderBy(asc(requirements.ordinal))
      .all();
    for (const r of instructions) {
      const how = confirmed.get(r.requirement_id);
      const re = how && r.source_label ? labelPattern(r.source_label) : null;
      const hit = re ? re.exec(text) : null;
      if (hit) rechecks.push({ requirement_id: r.requirement_id, label: r.source_label!, excerpt: excerptAt(text, hit.index, hit[0].length), how: how! });
    }
  }

  const dates: AddendumDate[] = [];
  // D-052: "the same day" is the RFP's calendar day, not UTC's (11:59 PM Eastern is the next day in UTC).
  const zone = zoneOr(rfp.submission_timezone);
  const ownZone = validZone(rfp.submission_timezone);
  const found = (re: RegExp, field: AddendumDate["field"], current: string | null) => {
    for (const m of text.matchAll(re)) {
      // "The questions deadline is..." is not the submission date.
      if (field === "submission_deadline" && /questions?\b[^.]*$/i.test(text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0) + m[0].slice(0, m[0].length - m[1].length))) continue;
      if (field === "questions_deadline" && ABOUT_ANSWERS.test(text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0) + m[0])) continue;
      const day = parseLooseDate(m[1]);
      if (!day || (current && sameDay(current, day, zone))) continue;
      if (dates.some((d) => d.field === field)) break;
      // A stated time is read only on a clock the RFP names: with none, "2:00 PM" could be anyone's (D-052).
      const time = ownZone ? timeAfter(text.slice((m.index ?? 0) + m[0].length)) : null;
      // A meeting the RFP had no time for, and the addendum states none: the default 5 PM would be a wrong
      // reminder, so the date is left to Fields, where a person types the time (D-259).
      if (field === "pre_bid_datetime" && !current && !time) continue;
      dates.push({ field, current, proposed: day, time, excerpt: excerptAt(text, m.index ?? 0, m[0].length) });
    }
  };
  found(QUESTIONS_RE, "questions_deadline", rfp.questions_deadline);
  found(DUE_RE, "submission_deadline", rfp.submission_deadline);
  found(PRE_BID_RE, "pre_bid_datetime", rfp.pre_bid_datetime);
  found(ANSWERS_RE, "q_and_a_release_datetime", rfp.q_and_a_release_datetime);

  return {
    package_item_id,
    name: item.original_filename ?? item.normalized_display_name,
    added_at: item.downloaded_or_captured_at,
    mentions,
    dates,
    drafted: mentions.filter((m) => m.response_item_id).length,
    added: addendumAdditions(db, rfp_id, package_item_id),
    rechecks,
  };
}

/** Instructions whose latest compliance event is a confirmation, with how it's met (compliance-matrix.ts). */
function confirmedInstructions(db: Db, rfp_id: string): Map<string, string> {
  const events = db
    .select({ type: workflow_events.event_type, id: workflow_events.related_object_id, reason: workflow_events.reason })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["requirement.compliance_confirmed", "requirement.compliance_reopened"])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const out = new Map<string, string>();
  for (const e of events) {
    if (!e.id) continue;
    if (e.type === "requirement.compliance_confirmed") out.set(e.id, e.reason ?? "");
    else out.delete(e.id);
  }
  return out;
}

function sameDay(current: string, day: string, zone: string): boolean {
  const at = new Date(current);
  return Number.isNaN(at.getTime()) ? current.slice(0, 10) === day : dayInZone(at, zone) === day;
}

/** Files added after the requirements were read, not yet checked by a person, with what each changed. */
export function addendaToCheck(db: Db, rfp_id: string): AddendumImpact[] {
  const first = db.select({ at: requirements.created_at }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).orderBy(asc(requirements.created_at)).get();
  if (!first) return [];
  const later = db
    .select({ id: package_items.package_item_id, at: package_items.downloaded_or_captured_at, version_status: package_items.version_status })
    .from(package_items)
    .where(onPackage(rfp_id))
    .all()
    // A background file is never checked as an addendum: it is read for nothing.
    .filter((i) => i.at > first.at && !isBackground(i));
  if (!later.length) return [];
  // D-518: a file a read of the requirements took in while it ran (added on Files during the read) is part of the
  // RFP, not an addendum: that read's job started before the file came. A file read later is still checked as one.
  const at = new Map(later.map((i) => [i.id, i.at] as const));
  const readAsRfp = new Set(
    db
      .select({ id: requirement_reads.package_item_id, started: jobs.started_at })
      .from(requirement_reads)
      .innerJoin(jobs, and(eq(jobs.correlation_id, requirement_reads.correlation_id), eq(jobs.rfp_id, rfp_id)))
      .where(and(eq(requirement_reads.rfp_id, rfp_id), inArray(requirement_reads.package_item_id, later.map((i) => i.id))))
      .all()
      .filter((r) => !!r.started && r.started < at.get(r.id)!)
      .map((r) => r.id),
  );
  const checked = new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.event_type, "package_item.addendum_checked"), inArray(workflow_events.related_object_id, later.map((i) => i.id))))
      .all()
      .map((e) => e.id),
  );
  return later
    .filter((i) => !checked.has(i.id) && !readAsRfp.has(i.id))
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((i) => impactOf(db, rfp_id, i.id))
    .filter((x): x is AddendumImpact => x !== null);
}

/** Every open addendum mention of one question, for the line in Write. */
export function addendumMentionsFor(db: Db, rfp_id: string, requirement_id: string): Array<{ name: string; excerpt: string }> {
  return addendaToCheck(db, rfp_id).flatMap((a) => a.mentions.filter((m) => m.requirement_id === requirement_id).map((m) => ({ name: a.name, excerpt: m.excerpt })));
}

/**
 * A person has read the addendum. What they chose to apply goes with it: the dates to move
 * and the answers to send back for another look, each through its usual path and event.
 */
export function checkAddendum(
  db: Db,
  input: { rfp_id: string; package_item_id: string; actor_id: string; apply_dates: AddendumDate["field"][]; send_back: string[]; add?: string[]; reopen?: string[] },
): { ok: boolean; message: string } {
  if (!input.actor_id.trim()) return { ok: false, message: "Checking an addendum needs a named person." };
  const impact = impactOf(db, input.rfp_id, input.package_item_id);
  if (!impact) return { ok: false, message: "That file is gone. Reload and try again." };
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).get()!;

  const moved: Array<{ field: string; from: string | null; to: string }> = [];
  for (const d of impact.dates.filter((x) => input.apply_dates.includes(x.field))) {
    const current = rfp[d.field];
    // The time the addendum states wins; else keep the time of day the RFP already had, on its own
    // clock (D-052), so a new date alone moves the day.
    const zone = zoneOr(rfp.submission_timezone);
    const at = current ? new Date(current) : null;
    const time = d.time ?? (at && !Number.isNaN(at.getTime()) ? timeInZone(at, zone) : "17:00:00");
    const to = zonedWallToUtc(d.proposed, time, zone).toISOString();
    db.update(rfp_opportunities).set({ [d.field]: to, updated_at: new Date().toISOString() }).where(eq(rfp_opportunities.rfp_id, input.rfp_id)).run();
    moved.push({ field: d.field, from: current, to });
  }

  let sent = 0;
  for (const m of impact.mentions.filter((x) => x.response_item_id && input.send_back.includes(x.requirement_id))) {
    if (m.answer_status === "needs_source") continue;
    const reason = m.by === "jev"
      ? `${impact.name} reads as changing this question without naming it. Read it against the addendum before approving.`
      : `${impact.name} mentions this question. Read it against the addendum before approving.`;
    if (sendBack(db, { response_item_id: m.response_item_id!, actor_id: input.actor_id, reason }).ok) sent += 1;
  }

  // D-130: what it adds goes on the list; an instruction it changes goes back to open in the matrix.
  const added = input.add?.length ? addFromAddendum(db, { rfp_id: input.rfp_id, package_item_id: input.package_item_id, file: impact.name, keys: input.add, actor_id: input.actor_id }) : 0;
  let reopened = 0;
  for (const r of impact.rechecks.filter((x) => input.reopen?.includes(x.requirement_id))) {
    recordEvent(db, {
      rfp_id: input.rfp_id,
      event_type: "requirement.compliance_reopened",
      actor_type: "user",
      actor_id: input.actor_id,
      correlation_id: `addendum-${input.package_item_id}`,
      previous_state: "complete",
      new_state: "open",
      reason: `${impact.name} names ${r.label}. Confirm again how the response meets it.`,
      related_object_type: "requirement",
      related_object_id: r.requirement_id,
      metadata: { file: impact.name, was: r.how },
    });
    db.update(requirements).set({ status: "confirmed" }).where(eq(requirements.requirement_id, r.requirement_id)).run();
    reopened += 1;
  }

  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "package_item.addendum_checked",
    actor_type: "user",
    actor_id: input.actor_id,
    correlation_id: `addendum-${input.package_item_id}`,
    new_state: "checked",
    related_object_type: "package_item",
    related_object_id: input.package_item_id,
    metadata: { file: impact.name, mentioned: impact.mentions.map((m) => m.label), sent_back: sent, moved, added, reopened },
  });
  const parts = [
    moved.length ? `${moved.length === 1 ? "one date" : `${moved.length} dates`} moved` : "",
    sent ? `${sent} ${sent === 1 ? "answer" : "answers"} sent back for another look` : "",
    added ? `${added} ${added === 1 ? "question" : "questions"} added` : "",
    reopened ? `${reopened} ${reopened === 1 ? "instruction" : "instructions"} reopened on the list of mandatory requirements` : "",
  ].filter(Boolean);
  return { ok: true, message: `${impact.name} checked${parts.length ? `: ${parts.join(", ")}` : ""}.` };
}
