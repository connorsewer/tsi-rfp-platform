import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { policy } from "@/config/policy";
import { digest } from "@/lib/actions/preview";
import type { AiGateway, JudgeQuestion, UntrustedText } from "@/lib/ai-gateway/contracts";
import { readNoul } from "@/lib/ai-gateway/judge-read";
import { proposalAsksReaderTask } from "@/lib/ai-gateway/tasks/proposal-asks-reader";
import { defineJobKind, enqueue } from "@/lib/chain/queue";
import { mapLimit } from "@/lib/concurrency";
import { chargedToStarter } from "@/lib/domain/charge";
import type { Db } from "@/lib/domain/db";
import { latestResponses } from "@/lib/domain/latest-version";
import { jobs, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { namesSummary, summaryKind } from "@/lib/draft/summary";
import { isJobLive, withExpiry } from "@/lib/extract/jobs";
import { headingPaths, inDocumentOrder, isHeading } from "@/lib/extract/outline";
import { COMPANY } from "@/lib/rfp/entity";
import { isClosed } from "@/lib/rfp/lifecycle";
import { labelFixer } from "@/lib/rfp/source-label";
import { plainText } from "@/lib/text/rich";
import { teamZone } from "@/lib/time/zone";
import { recordEvent } from "../paths";
import { buildProposal, proposalOpen, proposalSettings, summaryQuestion } from "./build";
import { hasSectionBreak, splitBody, textOf } from "./ooxml";

/**
 * D-269. What the RFP asks the proposal's letter and executive summary to say, beside the boxes on
 * Draft › Proposal, so a rewrite can't drop one unseen (Nikki, 10-21: Joanna pastes these words into
 * Word as comments today). Everything here is advisory: nothing blocks, and nothing is a fact.
 *
 * - The asks are Signet's split of the RFP's own words (AI-TASK-041), read once per version of those
 *   words and kept only when each ask's quote is copied exactly from them. A person can edit a part's list.
 * - The check is a read per content ask (a judge yes/no against the saved words), only when a person
 *   presses Check now, charged to them. Opening a page never spends.
 * - Commitments (accepting the terms, naming exceptions) and how a part reads (its readers, its
 *   length) are never ticked by Signet: a person says "I've checked it". A person can also say a
 *   content ask is done in Word, where the letter is finished.
 *
 * Every step is an event on the RFP: `proposal.asks_read`, `proposal.asks_checked` and `proposal.ask_marked`.
 */

export const ASK_PARTS = ["letter", "summary"] as const;
export type AskPart = (typeof ASK_PARTS)[number];
export type AskKind = "content" | "commitment" | "style";

export interface StoredAsk {
  id: string;
  part: AskPart;
  kind: AskKind;
  words: string;
  /** The RFP's words that ask it, exactly as the RFP has them; empty for an ask a person added. */
  quote: string;
  /** The requirement row the quote is from; null for an ask a person added. */
  requirement_id: string | null;
}

/** Who reads the RFP's asks: Signet, never a person. */
export const ASKS_READER = "draft.proposalAsks";
export const PROPOSAL_ASKS_KIND = "proposal_asks";
const MAX_PASSAGES = 12;
const MAX_SOURCE_CHARS = 8_000;

const PART_WORDS: Record<AskPart, string> = { letter: "letter", summary: "summary" };

/** Whitespace, curly quotes and dashes as one, so a quote copied from the RFP still matches it. */
const norm = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const sentencesOf = (text: string) => (text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [text]).map((s) => s.trim()).filter(Boolean);

export interface AskSource {
  /** The requirement the passage is: a row that names the letter or the summary, or one under a heading that does. */
  requirement_id: string;
  label: string | null;
  /** The heading it sits under, when that is what names the part. */
  title: string | null;
  text: string;
}

/**
 * The RFP's words about the letter and the summary: each row that names either, and each row under a
 * heading that does ("Submission Cover Letter & Executive Summary" over "This section should also
 * provide…"). In the RFP's order; empty when the RFP says nothing about them.
 */
export function askSources(db: Db, rfp_id: string): AskSource[] {
  const fix = labelFixer(db, rfp_id);
  const rows = inDocumentOrder(db, rfp_id);
  const paths = headingPaths(rows);
  const names = (r: { requirement_text: string; source_label?: string | null }) => summaryKind(r) !== null || namesSummary(r);
  const out: AskSource[] = [];
  let chars = 0;
  for (const r of rows) {
    if (isHeading(r) || !r.requirement_text.trim()) continue;
    const heading = [...(paths.get(r.requirement_id) ?? [])].reverse().find((h) => isHeading(h) && names(h));
    if (!heading && !names(r)) continue;
    const text = plainText(r.requirement_text).trim();
    if (chars + text.length > MAX_SOURCE_CHARS || out.length >= MAX_PASSAGES) break;
    chars += text.length;
    out.push({ requirement_id: r.requirement_id, label: fix(heading?.source_label ?? r.source_label ?? null), title: heading ? heading.requirement_text.trim() : null, text });
  }
  return out;
}

const sourceKey = (sources: AskSource[]) => digest(sources.map((s) => [s.requirement_id, s.text]));

type Ev = { event_id: string; sequence: number; event_type: string; actor_id: string; event_at: string; metadata: Record<string, unknown> };

function eventsOf(db: Db, rfp_id: string): Ev[] {
  return db
    .select({ event_id: workflow_events.event_id, sequence: workflow_events.sequence, event_type: workflow_events.event_type, actor_id: workflow_events.actor_id, event_at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["proposal.asks_read", "proposal.asks_checked", "proposal.ask_marked"])))
    .orderBy(asc(workflow_events.sequence))
    .all() as Ev[];
}

const isPart = (v: unknown): v is AskPart => v === "letter" || v === "summary";

function cleanAsks(raw: unknown): StoredAsk[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a): StoredAsk[] => {
    const m = (a ?? {}) as Record<string, unknown>;
    if (typeof m.id !== "string" || !isPart(m.part) || typeof m.words !== "string") return [];
    const kind = m.kind === "commitment" || m.kind === "style" ? m.kind : "content";
    return [{ id: m.id, part: m.part, kind, words: m.words, quote: typeof m.quote === "string" ? m.quote : "", requirement_id: typeof m.requirement_id === "string" ? m.requirement_id : null }];
  });
}

/** Signet's newest read of the RFP's asks, with the version of the RFP's words it read. */
function lastRead(evs: Ev[]): { source: string; asks: StoredAsk[]; at: string } | null {
  const e = evs.findLast((x) => x.event_type === "proposal.asks_read");
  return e ? { source: String(e.metadata.source ?? ""), asks: cleanAsks(e.metadata.asks), at: e.event_at } : null;
}

/** A part's list as it stands: a person's newest edit since Signet's newest read, else that read's. */
export function partAsks(evs: Ev[], part: AskPart): StoredAsk[] {
  const read = evs.findLastIndex((x) => x.event_type === "proposal.asks_read");
  const edit = evs.findLastIndex((x) => x.event_type === "proposal.ask_marked" && x.metadata.kind === "list_edited" && x.metadata.part === part);
  if (edit > read) return cleanAsks(evs[edit].metadata.asks);
  return read < 0 ? [] : cleanAsks(evs[read].metadata.asks).filter((a) => a.part === part);
}

/** What a person said about each ask: done in Word, or a commitment they checked. The newest word on an ask wins; "cleared" takes it back. */
function marks(evs: Ev[]): Map<string, { kind: "done_in_word" | "confirmed"; by: string; at: string }> {
  const out = new Map<string, { kind: "done_in_word" | "confirmed"; by: string; at: string }>();
  for (const e of evs) {
    if (e.event_type !== "proposal.ask_marked" || typeof e.metadata.ask_id !== "string") continue;
    if (e.metadata.kind === "done_in_word" || e.metadata.kind === "confirmed") out.set(e.metadata.ask_id, { kind: e.metadata.kind, by: e.actor_id, at: e.event_at });
    else if (e.metadata.kind === "cleared") out.delete(e.metadata.ask_id);
  }
  return out;
}

/**
 * The words a part is checked against, as saved: the letter as the file prints it (the template's
 * own lines with the saved details in them), and the summary page's lead and summary. With both
 * summary boxes blank, the answer to the RFP's own summary question when it has one (D-241).
 */
export async function partText(db: Db, rfp_id: string, part: AskPart): Promise<string> {
  if (part === "letter") return letterText((await buildProposal(db, rfp_id)).buffer);
  const { lead, summary } = proposalSettings(db, rfp_id).settings.fields;
  const page = [lead, summary].map((s) => s.trim()).filter(Boolean).join("\n\n");
  if (page) return page;
  const q = summaryQuestion(db, rfp_id);
  return q ? plainText(latestResponses(db, rfp_id).get(q.requirement_id)?.response_text ?? "").trim() : "";
}

/**
 * What a check of a part was of, so a later change to the saved words reads as stale without building
 * the file: the letter's saved details and template (its own lines are the template's), or the summary's words.
 */
export function partKey(db: Db, rfp_id: string, part: AskPart): string {
  const { settings } = proposalSettings(db, rfp_id);
  if (part === "letter") {
    // The letter also prints the RFP's own facts (the client, the RFP's name and number, the due date).
    const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
    const facts = rfp ? [rfp.issuer_name, rfp.client_short_name, rfp.rfp_name, rfp.solicitation_number, rfp.rfx_type, rfp.submission_deadline, rfp.submission_timezone, rfp.line_of_business, rfp.entity, rfp.rfp_lead_id] : [];
    return digest("letter", settings.template, settings.lockup, settings.fields, facts);
  }
  const { lead, summary } = settings.fields;
  const q = lead.trim() || summary.trim() ? null : summaryQuestion(db, rfp_id);
  return digest("summary", lead.trim(), summary.trim(), q ? (latestResponses(db, rfp_id).get(q.requirement_id)?.response_text ?? "") : "");
}

/** The letter's words in a built proposal: the section after the cover, up to its section break. */
export async function letterText(docx: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (!xml) return "";
  const { blocks } = splitBody(xml);
  const breaks = blocks.map((b, i) => (hasSectionBreak(b) && b.kind === "p" ? i : -1)).filter((i) => i >= 0);
  if (breaks.length < 2) return "";
  return blocks
    .slice(breaks[0] + 1, breaks[1] + 1)
    .map((b) => textOf(b.xml).trim())
    .filter(Boolean)
    .join("\n");
}

export type AskState = "covered" | "missing" | "unchecked" | "done" | "confirmed";

export interface AsksView {
  asks: { id: string; words: string; kind: AskKind; state: AskState; by?: string }[];
  from: { requirement_id: string; label: string | null; title: string | null; sentences: { text: string; mine: boolean }[] }[];
  /** Signet has read the RFP's asks for this version of its words. */
  read: boolean;
  checked_at: string | null;
  stale: boolean;
  running: boolean;
  failed: string | null;
}

const latestJob = (db: Db, rfp_id: string, part: AskPart) =>
  withExpiry(
    db
      .select()
      .from(jobs)
      .where(and(eq(jobs.rfp_id, rfp_id), eq(jobs.kind, PROPOSAL_ASKS_KIND)))
      .orderBy(desc(jobs.created_at))
      .all()
      .find((j) => (j.payload as { part?: unknown } | null)?.part === part),
  );

/**
 * A part's panel on Draft › Proposal, or null when the RFP says nothing about that part. A check of
 * other words than the part's as saved now reads as stale (`partKey`).
 */
export function asksView(db: Db, rfp_id: string, part: AskPart, nameOf: (actor_id: string) => string): AsksView | null {
  const sources = askSources(db, rfp_id);
  if (sources.length === 0) return null;
  const evs = eventsOf(db, rfp_id);
  const read = lastRead(evs);
  const current = read?.source === sourceKey(sources);
  const list = partAsks(evs, part);
  // Signet read the RFP's words and found nothing for this part, and no person added one.
  if (read && current && list.length === 0) return null;
  const said = marks(evs);
  const check = evs.findLast((e) => e.event_type === "proposal.asks_checked" && e.metadata.part === part && !e.metadata.failed);
  const results = (check?.metadata.results ?? {}) as Record<string, number | null>;
  const min = policy.drafting.requirement_coverage_min.value;
  const asks = list.map((a) => {
    const m = said.get(a.id);
    if (a.kind === "commitment" || a.kind === "style") return m?.kind === "confirmed" ? { id: a.id, words: a.words, kind: a.kind, state: "confirmed" as const, by: nameOf(m.by) } : { id: a.id, words: a.words, kind: a.kind, state: "unchecked" as const };
    if (m?.kind === "done_in_word") return { id: a.id, words: a.words, kind: a.kind, state: "done" as const, by: nameOf(m.by) };
    const p = results[a.id];
    return { id: a.id, words: a.words, kind: a.kind, state: typeof p === "number" ? (p >= min ? ("covered" as const) : ("missing" as const)) : ("unchecked" as const) };
  });
  const quotes = list.map((a) => norm(a.quote)).filter(Boolean);
  const groups = new Map<string, AsksView["from"][number]>();
  for (const s of sources) {
    const key = `${s.label ?? ""}|${s.title ?? s.requirement_id}`;
    const g = groups.get(key) ?? { requirement_id: s.requirement_id, label: s.label, title: s.title, sentences: [] };
    g.sentences.push(...sentencesOf(s.text).map((t) => ({ text: t, mine: quotes.some((q) => norm(t).includes(q) || q.includes(norm(t))) })));
    groups.set(key, g);
  }
  const job = latestJob(db, rfp_id, part);
  const running = isJobLive(job);
  const failedAfter = job && !running && job.status === "failed" && (!check || job.created_at > check.event_at);
  return {
    asks,
    from: [...groups.values()],
    read: !!read && current,
    checked_at: check?.event_at ?? null,
    stale: !!check && check.metadata.key !== partKey(db, rfp_id, part),
    running,
    failed: failedAfter ? (job.error ?? "The check did not finish.") : null,
  };
}

/** Why a person can't check a part now; null when they can. */
export function checkBlocked(db: Db, rfp_id: string, part: AskPart): string | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return "That RFP does not exist.";
  if (isClosed(rfp.state)) return "This RFP is closed.";
  if (!proposalOpen(rfp.state)) return "The proposal opens once the support tier is set on Plan & assign.";
  if (part === "summary" && proposalSettings(db, rfp_id).settings.summary?.on === false) return "A person said the proposal has no executive summary.";
  if (askSources(db, rfp_id).length === 0) return "The RFP says nothing about the letter or the summary.";
  return null;
}

/**
 * Signet's read of the RFP's asks, when there is none for its words as they are now. Each ask keeps
 * only a quote found word for word in the passage it names; the rest are dropped, never guessed.
 */
type ReadResult = { ok: true } | { ok: false; message: string };

// One read per RFP's words at a time: checking the letter and the summary back to back shares the read,
// so it is charged once and both checks key their results to the same asks.
const reading = new Map<string, Promise<ReadResult>>();

function readAsks(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<ReadResult> {
  const source = sourceKey(askSources(db, rfp_id));
  if (lastRead(eventsOf(db, rfp_id))?.source === source) return Promise.resolve({ ok: true });
  const key = `${rfp_id}:${source}`;
  const live = reading.get(key);
  if (live) return live;
  const run = readAsksOnce(db, gateway, rfp_id, correlation_id).finally(() => reading.delete(key));
  reading.set(key, run);
  return run;
}

async function readAsksOnce(db: Db, gateway: AiGateway, rfp_id: string, correlation_id: string): Promise<ReadResult> {
  const sources = askSources(db, rfp_id);
  const source = sourceKey(sources);
  const rfp = db.select({ entity: rfp_opportunities.entity }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  const passages: UntrustedText[] = sources.map((s) => ({ source_object_type: "requirement", source_object_id: s.requirement_id, text: s.text }));
  const run = await gateway.generate(proposalAsksReaderTask, { bidder: rfp?.entity ? COMPANY[rfp.entity] : COMPANY.TSI, passages }, { rfp_id, correlation_id });
  if (run.output.status !== "ok" || !run.output.result) return { ok: false, message: run.output.failure?.summary ?? "Signet could not read what the RFP asks for." };
  // Another server process may have read the same words meanwhile: keep its asks, so ids stay put.
  if (lastRead(eventsOf(db, rfp_id))?.source === source) return { ok: true };
  const byId = new Map(sources.map((s) => [s.requirement_id, norm(s.text)]));
  const asks: StoredAsk[] = run.output.result.asks
    .filter((a) => byId.get(a.source)?.includes(norm(a.quote)))
    .map((a) => ({ id: randomUUID(), part: a.part, kind: a.kind, words: a.words.trim(), quote: a.quote.trim(), requirement_id: a.source }));
  recordEvent(db, { rfp_id, event_type: "proposal.asks_read", actor_id: ASKS_READER, actor_type: "system", correlation_id, related_object_type: "proposal", metadata: { source, asks, ai_run_id: run.ai_run_id, dropped: run.output.result.asks.length - asks.length } });
  return { ok: true };
}

const COVERED_QUESTION = "Do these words say what the ask asks for, in substance, even in other words?";
const COVERED_CRITERIA = {
  true: "The words say it: a reader would find what the ask asks for, stated or plainly described, even in different words.",
  false: "The words do not say it, only hint at it, or say something else.",
};

/** Reads the RFP's asks if needed, then checks a part's content asks against its saved words. Charged to whoever the work runs for. */
export async function checkPart(db: Db, gateway: AiGateway, input: { rfp_id: string; part: AskPart; correlation_id: string }): Promise<{ ok: boolean; message: string }> {
  const blocked = checkBlocked(db, input.rfp_id, input.part);
  if (blocked) return { ok: false, message: blocked };
  const read = await readAsks(db, gateway, input.rfp_id, input.correlation_id);
  if (!read.ok) return read;
  const content = partAsks(eventsOf(db, input.rfp_id), input.part).filter((a) => a.kind === "content");
  const key = partKey(db, input.rfp_id, input.part);
  const text = await partText(db, input.rfp_id, input.part);
  const results: Record<string, number | null> = {};
  if (text) {
    const question: JudgeQuestion = { kind: "noul", id: "covered", question: COVERED_QUESTION, criteria: COVERED_CRITERIA };
    const reads = await mapLimit(content, 4, async (a) => {
      try {
        return readNoul(await gateway.judge({ ask: a.words, rfp_words: a.quote || a.words, text }, [question], { rfp_id: input.rfp_id, correlation_id: input.correlation_id, feature: "proposal_asks", cache: true }), "covered");
      } catch {
        return null;
      }
    });
    content.forEach((a, i) => (results[a.id] = reads[i]));
  } else {
    // Nothing written yet: nothing is covered, and nothing needs a read to say so.
    for (const a of content) results[a.id] = 0;
  }
  const read_none = content.length > 0 && Object.values(results).every((p) => p === null);
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.asks_checked",
    actor_id: ASKS_READER,
    actor_type: "system",
    correlation_id: input.correlation_id,
    related_object_type: "proposal",
    metadata: { part: input.part, key, results, ...(read_none ? { failed: "no ask could be read" } : {}) },
  });
  if (read_none) return { ok: false, message: "the reader did not answer. Nothing changed; press Check now to try again." };
  const missing = content.filter((a) => typeof results[a.id] === "number" && results[a.id]! < policy.drafting.requirement_coverage_min.value).length;
  return { ok: true, message: content.length === 0 ? `Nothing in the ${PART_WORDS[input.part]} for Signet to check; a person checks the rest.` : missing ? `Checked. Signet does not see ${missing} of them in the ${PART_WORDS[input.part]}.` : `Checked. Everything the RFP asks for looks covered.` };
}

/** Check now: a background run charged to the person who pressed it. */
export function startAsksCheck(db: Db, gateway: AiGateway, input: { rfp_id: string; part: AskPart; actor_id: string }): { ok: boolean; message: string } {
  const blocked = checkBlocked(db, input.rfp_id, input.part);
  if (blocked) return { ok: false, message: blocked };
  if (isJobLive(latestJob(db, input.rfp_id, input.part))) return { ok: false, message: "Signet is already checking it." };
  const correlation_id = `proposal-asks-${input.rfp_id}-${Date.now()}`;
  enqueue(db, { kind: PROPOSAL_ASKS_KIND, rfp_id: input.rfp_id, correlation_id, progress_message: `Checking the ${PART_WORDS[input.part]}`, payload: { part: input.part, actor_id: input.actor_id, ...chargedToStarter(input.actor_id) } }, { gateway });
  return { ok: true, message: `Checking the ${PART_WORDS[input.part]} against what the RFP asks for.` };
}

defineJobKind(PROPOSAL_ASKS_KIND, {
  run: async ({ db, gateway, job }) => {
    const part = (job.payload as { part?: unknown }).part;
    const r = isPart(part) ? await checkPart(db, gateway, { rfp_id: job.rfp_id!, part, correlation_id: job.correlation_id }) : { ok: false, message: "That part of the proposal is not one Signet checks." };
    db.update(jobs)
      .set({ status: r.ok ? "succeeded" : "failed", progress: 1, progress_message: r.message, error: r.ok ? null : r.message, finished_at: new Date().toISOString() })
      .where(eq(jobs.job_id, job.job_id))
      .run();
  },
  // A few short reads; checking again after a restart reads the words as they are then.
  again: (_db, job) => job.payload,
});

/**
 * A person's word on one ask: done in Word (a content ask), checked (a commitment or how it reads),
 * or taken back. Never Signet's and never Ask's: AI never confirms.
 */
export function markAsk(db: Db, input: { rfp_id: string; part: AskPart; ask_id: string; kind: "done_in_word" | "confirmed" | "cleared"; actor_id: string }): { ok: boolean; message: string } {
  const evs = eventsOf(db, input.rfp_id);
  const ask = partAsks(evs, input.part).find((a) => a.id === input.ask_id);
  if (!ask) return { ok: false, message: "That ask is not on the list now. Reload the page." };
  if (input.kind === "done_in_word" && ask.kind !== "content") return { ok: false, message: "Only something the words must say can be done in Word." };
  if (input.kind === "confirmed" && ask.kind === "content") return { ok: false, message: "Signet checks that one; mark it done in Word instead." };
  if (input.kind === "cleared" && !marks(evs).has(ask.id)) return { ok: true, message: "" };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.ask_marked",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `proposal-asks-${input.rfp_id}`,
    related_object_type: "proposal",
    metadata: { part: input.part, ask_id: ask.id, kind: input.kind, words: ask.words },
  });
  return { ok: true, message: input.kind === "done_in_word" ? "Marked done in Word." : input.kind === "confirmed" ? "Marked checked." : "Taken back." };
}

/**
 * A person's list for a part, replacing Signet's split (or their own earlier list). The RFP's words
 * don't change. A line left as it was keeps its id, so its check and a person's word on it stay; a
 * reworded line keeps its kind and quote but is checked afresh; a new line is something the words must say. Returns the event, so the page can offer Undo.
 */
export function editAsks(db: Db, input: { rfp_id: string; part: AskPart; lines: { id: string | null; words: string }[]; actor_id: string }): { ok: boolean; message: string; event_id?: string } {
  const before = partAsks(eventsOf(db, input.rfp_id), input.part);
  const was = new Map(before.map((a) => [a.id, a]));
  const kept = before.filter((a) => a.kind === "style");
  const lines = input.lines.map((l) => ({ id: l.id, words: l.words.replace(/\s+/g, " ").trim().slice(0, 140) })).filter((l) => l.words);
  const asks: StoredAsk[] = [
    ...lines.map((l) => {
      const old = l.id ? was.get(l.id) : undefined;
      if (old && old.kind !== "style") return old.words === l.words ? old : { ...old, id: randomUUID(), words: l.words };
      return { id: randomUUID(), part: input.part, kind: "content" as const, words: l.words, quote: "", requirement_id: null };
    }),
    ...kept,
  ];
  if (JSON.stringify(asks) === JSON.stringify(before)) return { ok: true, message: "Nothing changed." };
  const e = recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.ask_marked",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `proposal-asks-${input.rfp_id}`,
    related_object_type: "proposal",
    metadata: { part: input.part, kind: "list_edited", asks, before },
  });
  return { ok: true, message: "List updated.", event_id: e.event_id };
}

/** Undo of a list edit: the list it replaced, as a new edit, while it is still the newest for that part. */
export function undoAsksEdit(db: Db, input: { rfp_id: string; event_id: string; actor_id: string }): { ok: boolean; message: string } {
  const evs = eventsOf(db, input.rfp_id);
  const e = evs.find((x) => x.event_id === input.event_id && x.metadata.kind === "list_edited");
  if (!e || !isPart(e.metadata.part)) return { ok: false, message: "That edit is not there to undo." };
  const part = e.metadata.part;
  const newest = evs.findLast((x) => x.event_type === "proposal.ask_marked" && x.metadata.kind === "list_edited" && x.metadata.part === part);
  const read = evs.findLastIndex((x) => x.event_type === "proposal.asks_read");
  if (newest?.event_id !== e.event_id || read > evs.indexOf(e)) return { ok: false, message: "The list changed again since, so it stays as it is now." };
  recordEvent(db, {
    rfp_id: input.rfp_id,
    event_type: "proposal.ask_marked",
    actor_id: input.actor_id,
    actor_type: "user",
    correlation_id: `proposal-asks-${input.rfp_id}`,
    related_object_type: "proposal",
    metadata: { part, kind: "list_edited", asks: cleanAsks(e.metadata.before), before: cleanAsks(e.metadata.asks), undoes: e.event_id },
  });
  return { ok: true, message: "Put the list back." };
}

/** What the RFP asks the summary to cover, in order, for Signet's summary writer (D-265): only what the words must say. */
export function summaryCovers(db: Db, rfp_id: string): UntrustedText[] {
  return covers(db, rfp_id, "summary");
}

/** D-414. The same for the letter, for Signet's letter writer. */
export function letterCovers(db: Db, rfp_id: string): UntrustedText[] {
  return covers(db, rfp_id, "letter");
}

function covers(db: Db, rfp_id: string, part: AskPart): UntrustedText[] {
  return partAsks(eventsOf(db, rfp_id), part)
    .filter((a) => a.kind === "content")
    .map((a) => ({ source_object_type: "rfp_ask", source_object_id: a.id, text: a.words }));
}

/**
 * The submission checklist's advisory row (Nikki, 10-21: "check against the text" on the final
 * checklist). Null when the RFP says nothing about the letter or summary. Never blocking, and outside
 * the checks-met count: it is Signet's read.
 */
export function asksChecklistRow(db: Db, rfp_id: string): { ok: boolean; unchecked: boolean; detail: string; lines: { text: string; href: string }[] } | null {
  const rfp = db.select({ state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || !proposalOpen(rfp.state)) return null;
  const parts: AskPart[] = proposalSettings(db, rfp_id).settings.summary?.on === false ? ["letter"] : ["letter", "summary"];
  const views = parts.map((p) => [p, asksView(db, rfp_id, p, (id) => id)] as const).filter((v): v is readonly [AskPart, AsksView] => v[1] !== null);
  if (views.length === 0) return null;
  const href = (p: AskPart) => `/rfps/${rfp_id}/drafting/proposal#proposal-${p}-asks`;
  const never = views.filter(([, v]) => !v.checked_at);
  const lines = views.flatMap(([p, v]) => v.asks.filter((a) => a.state === "missing").map((a) => ({ text: `Not in the ${PART_WORDS[p]}: ${a.words.charAt(0).toLowerCase()}${a.words.slice(1)}`, href: href(p) })));
  const toConfirm = views.flatMap(([, v]) => v.asks.filter((a) => a.kind === "commitment" && a.state !== "confirmed")).length;
  if (never.length > 0) {
    return { ok: false, unchecked: true, detail: "Not checked yet. Opening a page never runs the check; a person runs it on Draft › Proposal.", lines: [{ text: "Check on Draft › Proposal", href: href(never[0][0]) }] };
  }
  const stale = views.some(([, v]) => v.stale);
  const at = views.map(([, v]) => v.checked_at!).sort().at(-1)!;
  const time = new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: teamZone() });
  const ok = lines.length === 0 && toConfirm === 0;
  return {
    ok,
    unchecked: false,
    detail: `Signet's read of the saved words, checked ${time}.${stale ? " The words changed since; check again on Draft › Proposal." : ""}${toConfirm ? ` ${toConfirm === 1 ? "One commitment" : `${toConfirm} commitments`} for a person to check.` : ""}`,
    lines: ok ? [] : [...lines, ...(toConfirm && lines.length === 0 ? [{ text: "Check them on Draft › Proposal", href: href("letter") }] : [])],
  };
}
