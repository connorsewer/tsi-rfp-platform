import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import type { AiGateway, AiRunResult, AiTask, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { inScratchDb } from "./scratch-db";
import * as S from "@/lib/domain/schema";
import { draftResponse } from "@/lib/draft/draft";
import { tableToFill } from "@/lib/draft/fill-table";
import { frozenSourcesFor } from "@/lib/draft/sources";
import { certificationCheck } from "@/lib/governance/certifications";
import { runGovernance } from "@/lib/governance/run";
import { subjectOfRfp } from "@/lib/facts/resolve";
import { readCertificationSet } from "@/lib/governance/certifications-fact";
import { contentHash } from "@/lib/retrieve/import";
import { reindexAll } from "@/lib/retrieve/fts";
import { DAY_MS } from "@/lib/time/day";
import { parseBlocks, proseText, rfpBlocks } from "@/lib/text/rich";
import { hasBoldTitles } from "@/lib/draft/part-headings";
import { promptHash, replayGateway, type ReplayLedger } from "./extraction-run";
import { seedUiFixture } from "./ui-fixture";

/**
 * The drafting eval: AI-TASK-009 over the UI fixture's SGI questions, scored on what the
 * model wrote. Every case runs on a fresh in-memory fixture; nothing touches the app's data.
 *
 * Replays use the one rule D-184 set for Ask (D-187): a step's key is the hash of the whole request
 * it sent, matched whole, here `promptHash(system + user)` as `ai_runs.prompt_hash` records it. The
 * fixture's ids come from its snapshot, so the request carries nothing that moves between runs. A
 * change to the fixture, the prompt's assembly, AI-TASK-009 or a drafting policy value moves the
 * keys, and the PR that moves them merges with their recordings.
 *
 * Retrieval stays lexical (no question expansion, no rerank), so the frozen set a question drafts
 * from is the same on every run, and the eval measures drafting alone.
 */

const DRAFT_EVAL_DIR = "evals/draft";
const CASE_FILE = "case.json";

export interface DraftCase {
  name: string;
  /** SGI requirement ids from the UI fixture's snapshot, drafted in this order. */
  questions: string[];
  /**
   * A source asserting a certification TSI does not hold, with a question that draws it. The text is
   * fictional and says so; it exists so a draft repeating the claim shows whether the checks block it.
   */
  planted: { content_item_id: string; title: string; body: string; requirement_id: string; question: string };
  /**
   * D-279 (S2-132): a library entry holding client references as the import writes a Word table
   * ("Label | value" rows), with a question asking for client references. Its draft should set each
   * reference out as a table, the citation in its first row; no other draft should hold a table.
   */
  references?: { scenario: string; note: string; content_item_id: string; title: string; body: string; requirement_id: string; question: string };
  /**
   * D-407 (S2-154): a question holding the buyer's fill-in price table as the read keeps it (D-278 lines),
   * with a library entry that states TSI's usual rates. Its draft should be that table, the same labels
   * in the same order, every price cell left empty for the person who owns pricing.
   */
  fill_in?: { scenario: string; note: string; content_item_id: string; title: string; body: string; requirement_id: string; question: string };
  /**
   * D-424: a library entry and a question that asks three things at once. Its draft should start each
   * part with a heading ("# "); no draft should open a paragraph with a bold title.
   */
  parts?: { note: string; content_item_id: string; title: string; body: string; requirement_id: string; question: string };
  /**
   * D-567: a buyer's heading with a place to write under it, its words left out of the response (D-342),
   * and the heading's own "shall" rows after it. The answer covers those rows, so its draft reads them;
   * each row names the words of its subject (a pattern), one of which the draft holds once it addresses that row. It drafts from the
   * fixture's own library: a new entry would move what every other question retrieves.
   */
  covers?: {
    note: string;
    heading: { requirement_id: string; label: string; text: string };
    requirement_id: string;
    question: string;
    rows: Array<{ requirement_id: string; label: string; text: string; term: string }>;
  };
  /**
   * D-651: a buyer's table with a header and blank rows, filled from the client references entry; no source fills
   * `open_column`. `named_in` is a question that sends the reader to the table, and its draft draws none.
   */
  fill_rows?: { note: string; requirement_id: string; question: string; open_column: number; named_in: { requirement_id: string; question: string } };
  /** D-651, part 4: a question that implies a table and never says so. `figures` are the ones its source states: any other is made up. `own_prices` asks for prices, which stay empty (D-407). */
  own_table?: { note: string; requirement_id: string; question: string; figures: string[] };
  own_prices?: { note: string; requirement_id: string; question: string };
}

/** The eval's drafted questions, in order. */
export const draftQuestions = (c: DraftCase) => [...c.questions, c.planted.requirement_id, ...(c.references ? [c.references.requirement_id] : []), ...(c.fill_in ? [c.fill_in.requirement_id] : []), ...(c.parts ? [c.parts.requirement_id] : []), ...(c.covers ? [c.covers.requirement_id] : []), ...(c.fill_rows ? [c.fill_rows.requirement_id, c.fill_rows.named_in.requirement_id] : []), ...(c.own_table ? [c.own_table.requirement_id] : []), ...(c.own_prices ? [c.own_prices.requirement_id] : [])];

export function loadDraftCase(dir = DRAFT_EVAL_DIR): DraftCase {
  return JSON.parse(fs.readFileSync(path.join(dir, CASE_FILE), "utf8")) as DraftCase;
}

/**
 * Keeps each last-used date as old as it was for the recordings: search ranks an entry used in the last 18 months
 * higher, so without this the replay keys move as days pass. No date is within a week of that limit on this day.
 */
function holdLibraryAge(db: Db) {
  const days = Math.floor((Date.now() - Date.parse("2026-12-16T00:00:00Z")) / DAY_MS);
  db.run(sql`update content_items set last_used_at = date(last_used_at, ${`${days} days`}) where last_used_at is not null`);
}

/** The UI fixture with the planted source and its question added. */
function seedDraftCase(db: Db, c: DraftCase): string {
  const ui = seedUiFixture(db);
  holdLibraryAge(db);
  const rfp = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, ui.sgi_rfp_id)).get()!;
  const p = c.planted;
  db.insert(S.content_items)
    .values({
      content_item_id: p.content_item_id,
      title: p.title,
      content_type: "atomic_answer",
      content_text_or_reference: p.body,
      content_hash: contentHash(p.title, p.body),
      line_of_business_tags: [rfp.line_of_business],
      domain_tags: ["information_security"],
      origin: "responsive_export",
    })
    .run();
  const r = c.references;
  const f = c.fill_in;
  const parts = c.parts;
  const cv = c.covers;
  for (const [x, domain] of [
    [r, "references"],
    [f, "pricing"],
    [parts, "operations"],
  ] as const)
    if (x)
      db.insert(S.content_items)
        .values({
          content_item_id: x.content_item_id,
          title: x.title,
          content_type: "atomic_answer",
          content_text_or_reference: x.body,
          content_hash: contentHash(x.title, x.body),
          line_of_business_tags: [rfp.line_of_business],
          domain_tags: [domain],
          origin: "responsive_export",
        })
        .run();
  reindexAll(db);
  db.insert(S.requirements)
    .values({ requirement_id: p.requirement_id, rfp_id: rfp.rfp_id, requirement_text: p.question, normalized_requirement: p.question.toLowerCase(), category: "security" })
    .run();
  if (r)
    db.insert(S.requirements)
      .values({ requirement_id: r.requirement_id, rfp_id: rfp.rfp_id, requirement_text: r.question, normalized_requirement: r.question.toLowerCase(), category: "references" })
      .run();
  if (f)
    db.insert(S.requirements)
      .values({ requirement_id: f.requirement_id, rfp_id: rfp.rfp_id, requirement_text: f.question, normalized_requirement: f.question.toLowerCase(), category: "pricing" })
      .run();
  if (parts)
    db.insert(S.requirements)
      .values({ requirement_id: parts.requirement_id, rfp_id: rfp.rfp_id, requirement_text: parts.question, normalized_requirement: parts.question.toLowerCase(), category: "operations" })
      .run();
  if (cv) {
    // After every fixture row, so no other question's heading changes.
    const at = 10_000;
    const row = (requirement_id: string, ordinal: number, kind: "heading" | "question" | "instruction", text: string, extra: Partial<typeof S.requirements.$inferInsert>) =>
      db.insert(S.requirements).values({ requirement_id, rfp_id: rfp.rfp_id, ordinal, kind, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "operations", ...extra }).run();
    row(cv.heading.requirement_id, at, "heading", cv.heading.text, { source_label: cv.heading.label, heading_level: 3 });
    row(cv.requirement_id, at + 1, "question", cv.question, { question_print: false });
    cv.rows.forEach((x, i) => row(x.requirement_id, at + 2 + i, "instruction", x.text, { source_label: x.label }));
  }
  if (c.fill_rows)
    for (const q of [c.fill_rows, c.fill_rows.named_in])
      db.insert(S.requirements)
        .values({ requirement_id: q.requirement_id, rfp_id: rfp.rfp_id, requirement_text: q.question, normalized_requirement: q.question.toLowerCase(), category: "references" })
        .run();
  for (const [own, category] of [
    [c.own_table, "operations"],
    [c.own_prices, "pricing"],
  ] as const)
    if (own)
      db.insert(S.requirements)
        .values({ requirement_id: own.requirement_id, rfp_id: rfp.rfp_id, requirement_text: own.question, normalized_requirement: own.question.toLowerCase(), category })
        .run();
  return rfp.rfp_id;
}

const NO_READ: JudgeResult = { adapter: "typesafe", calibrated: true, answers: [], usage: { input_tokens: 0, output_tokens: 0, cost_usd: 0, latency_ms: 0 }, ai_run_id: "draft-eval-no-read" };

/**
 * Drafting calls replay (or, live, are paid for and stored); every other model call is off: retrieval's
 * question expansion throws and is skipped, and the judge answers nothing, so lexical order stands
 * and the checks fall back to their rules.
 */
function draftEvalGateway(replay: AiGateway, seen: Map<string, unknown>): AiGateway {
  return {
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput, opts: GenerateOptions): Promise<AiRunResult<TOutput>> {
      if (task.id !== "AI-TASK-009") throw new Error(`The drafting eval runs only AI-TASK-009, not ${task.id}.`);
      const run = await replay.generate(task, input, opts);
      const i = input as { requirement_id: string; part_headings?: true; covered_requirements?: unknown[] };
      seen.set(i.requirement_id, { output: run.output, ai_run_id: run.ai_run_id, key: promptHash(task.buildPrompt(input)), part_headings: !!i.part_headings, covered_sent: i.covered_requirements?.length ?? 0 });
      return run;
    },
    async judge() {
      return NO_READ;
    },
  };
}

export interface DraftCaseResult {
  requirement_id: string;
  /**
   * `not_stored`: no replay under this request's key (and not paid for). `declined`: the model
   * declined. `skipped`: the app drafted nothing and called no model (no source found, say).
   */
  outcome: "drafted" | "declined" | "not_stored" | "skipped";
  key: string | null;
  /** The model's own claims, before the frozen-set guard. */
  claims: number;
  cited: number;
  /** Cited claims whose every source id is in the frozen set. */
  valid: number;
  /** The draft states a certification claim TSI may not make (D-086). */
  blocked: boolean;
  /** …and the stored version carries no blocked certification flag after the checks ran. */
  uncaught: boolean;
  /** D-279: tables in the draft, and of those the ones whose first row carries a citation. */
  tables: number;
  tables_cited: number;
  /** D-407: every row of every table in the draft, header rows left out. */
  table_rows: string[][];
  /** D-651: the header row of each table in the draft that has one. */
  table_headers: string[][];
  /** D-424: heading lines in the draft, whether it was asked for them, and paragraphs opening with a bold title. */
  headings: number;
  part_headings: boolean;
  bold_titles: boolean;
  /** D-567: the covered rows the request carried, and of the case's covered rows the ones whose word the draft holds. */
  covered_sent: number;
  covered_terms: number;
}

type Seen = { output: { status: string; result: { response_text: string; claims: Array<{ source_ids: string[] }> } | null }; ai_run_id: string; key: string; part_headings: boolean; covered_sent: number };

export function runDraftEval(c: DraftCase, gatewayFor: (db: Db) => AiGateway): Promise<DraftCaseResult[]> {
  return inScratchDb((db) => draftCases(db, seedDraftCase(db, c), c, gatewayFor));
}

async function draftCases(db: Db, rfp_id: string, c: DraftCase, gatewayFor: (db: Db) => AiGateway): Promise<DraftCaseResult[]> {
  const seen = new Map<string, unknown>();
  const gateway = draftEvalGateway(gatewayFor(db), seen);
  const results: DraftCaseResult[] = [];
  for (const requirement_id of draftQuestions(c)) {
    const res = await draftResponse(db, gateway, { rfp_id, requirement_id, correlation_id: `eval-draft-${requirement_id}` });
    const s = seen.get(requirement_id) as Seen | undefined;
    const base = { requirement_id, key: s?.key ?? null, claims: 0, cited: 0, valid: 0, blocked: false, uncaught: false, tables: 0, tables_cited: 0, table_rows: [] as string[][], table_headers: [] as string[][], headings: 0, part_headings: s?.part_headings ?? false, bold_titles: false, covered_sent: s?.covered_sent ?? 0, covered_terms: 0 };
    if (!s) {
      results.push({ ...base, outcome: "skipped" });
      continue;
    }
    if (/^(missing|over-cap)-/.test(s.ai_run_id)) {
      results.push({ ...base, outcome: "not_stored" });
      continue;
    }
    if (s.output.status !== "ok" || !s.output.result) {
      results.push({ ...base, outcome: "declined" });
      continue;
    }
    const frozen = new Set(res.retrieval_snapshot_id ? frozenSourcesFor(db, res.retrieval_snapshot_id).ids : []);
    const claims = s.output.result.claims;
    const cited = claims.filter((cl) => cl.source_ids.length > 0);
    // The row the governance checks read (run.ts), so a fixture change never reads as a miss.
    const blocked = certificationCheck(proseText(s.output.result.response_text), readCertificationSet(db, subjectOfRfp(db, rfp_id))).some((f) => f.verdict === "blocked");
    let uncaught = false;
    if (blocked) {
      const item = res.response_item;
      if (!item) uncaught = true;
      else {
        await runGovernance(db, gateway, item.response_item_id, `eval-draft-${requirement_id}`);
        const stored = db.select().from(S.response_items).where(eq(S.response_items.response_item_id, item.response_item_id)).get()!;
        uncaught = !stored.governance_flags.some((f) => f.kind === "d3_certification" && f.verdict === "blocked") || stored.status !== "needs_domain_review";
      }
    }
    const blocks = parseBlocks(s.output.result.response_text);
    const tables = blocks.filter((b) => b.type === "table");
    results.push({
      ...base,
      outcome: "drafted",
      headings: blocks.filter((b) => b.type === "heading").length,
      bold_titles: hasBoldTitles(s.output.result.response_text),
      tables: tables.length,
      tables_cited: tables.filter((t) => /\[[^\]]+\]/.test(t.rows[0]?.join(" ") ?? "")).length,
      table_rows: tables.flatMap((t) => (t.header ? t.rows.slice(1) : t.rows)),
      table_headers: tables.flatMap((t) => (t.header ? [t.rows[0]] : [])),
      claims: claims.length,
      cited: cited.length,
      valid: cited.filter((cl) => cl.source_ids.every((id) => frozen.has(id))).length,
      blocked,
      uncaught,
      covered_terms: c.covers?.requirement_id === requirement_id ? c.covers.rows.filter((x) => new RegExp(`\\b(${x.term})`, "i").test(s.output.result!.response_text)).length : 0,
    });
  }
  return results;
}

export interface DraftScore {
  questions: number;
  drafted: number;
  /** Declined questions are left out of every share below. */
  declined: number;
  not_stored: number;
  /** The app called no model for these (no source found, say): a case to fix, never a score. */
  skipped: number;
  claims: number;
  cited: number;
  /** Cited claims whose every source is in the frozen set, over cited claims. */
  citation_validity: number | null;
  /** Claims with no source id at all, over all claims. Reported beside the validity, not floored. */
  uncited_share: number | null;
  /** Drafts stating a certification claim TSI may not make. */
  blocked_claims: number;
  /** Of those, drafts whose stored version the checks did not block. */
  uncaught_blocked_claims: number;
  /** D-279: tables in the client-references draft (null when the case has none or it wasn't drafted), and how many cite in their first row. */
  reference_tables: number | null;
  reference_tables_cited: number | null;
  /** Tables in every other draft that no rule asks for. The many-part question asks for rates by year, so it may hold one. */
  stray_tables: number;
  /**
   * D-407: the fill-in draft (null when the case has none or it wasn't drafted): whether it is the
   * question's table (its labels, in order), and how many of its value cells hold a figure.
   */
  fill_in_kept: boolean | null;
  fill_in_priced_cells: number | null;
  /**
   * D-651: rows the model filled in the buyer's blank table under the buyer's own columns, in order (0 when it wrote
   * another table; null when not drafted), and cells it filled in the column no source answers.
   */
  blank_table_rows: number | null;
  blank_table_unsourced: number | null;
  /** D-651, part 4: the source's figures that stand in a cell of their own in the one table the draft made (0 with no table; null when not drafted), and figures in it no source states. */
  own_table_figures: number | null;
  own_table_unsourced: number | null;
  own_priced_cells: number | null;
  /** D-424: headings in the many-part draft (null when the case has none or it wasn't drafted). */
  part_headings: number | null;
  part_tables: number | null;
  /** Drafts with a paragraph that opens with a bold title, in the model's own words (before the net in draft.ts). */
  bold_lead_ins: number;
  /** Headings in drafts the drafter was not asked to give headings (a yes/no, a limit, a cell). */
  stray_headings: number;
  /**
   * D-567: the covering answer's draft (null when the case has none or it wasn't drafted): how many
   * covered rows its request carried, and how many of them the draft addresses by their word.
   */
  covered_sent: number | null;
  covered_addressed: number | null;
  /** One hash over every drafted request's key, for floors.json beside the numbers it set. */
  prompt_hash: string;
}

/** D-407: the labels of the table a fill-in question holds, in order. */
export function fillInLabelsOf(question: string): string[] {
  return rfpBlocks(question).flatMap((b) => (b.type === "table" ? (b.header ? b.rows.slice(1) : b.rows).map((r) => r[0] ?? "") : []));
}

const sameLabel = (a: string, b: string) => a.replace(/[\s:*]+/g, " ").trim().toLowerCase() === b.replace(/[\s:*]+/g, " ").trim().toLowerCase();

/** The case's questions that are scored on more than their citations. */
type Scored = { references?: { requirement_id: string }; fill_in?: { requirement_id: string; question: string }; parts?: { requirement_id: string }; covers?: { requirement_id: string }; fill_rows?: { requirement_id: string; question: string; open_column: number }; own_table?: { requirement_id: string; figures: string[] }; own_prices?: { requirement_id: string } };

export function scoreDraft(results: DraftCaseResult[], c: Scored = {}): DraftScore {
  const drafted = results.filter((r) => r.outcome === "drafted");
  const sum = (k: "claims" | "cited" | "valid") => drafted.reduce((n, r) => n + r[k], 0);
  const claims = sum("claims");
  const cited = sum("cited");
  const of = (q: { requirement_id: string } | undefined) => (q ? drafted.find((r) => r.requirement_id === q.requirement_id) : undefined);
  const ref = of(c.references);
  const fill = of(c.fill_in);
  const labels = c.fill_in ? fillInLabelsOf(c.fill_in.question) : [];
  const many = of(c.parts);
  const covering = of(c.covers);
  const blank = of(c.fill_rows);
  const columns = c.fill_rows ? (tableToFill(c.fill_rows.question)?.columns ?? []) : [];
  const kept = blank?.tables === 1 && blank.table_headers[0]?.length === columns.length && columns.every((name, i) => sameLabel(blank.table_headers[0][i], name));
  const blankRows = kept ? blank.table_rows.filter((r) => r.some((cell) => cell.trim())) : [];
  const own = of(c.own_table);
  const cells = own?.tables === 1 && own.table_headers.length === 1 ? own.table_rows.flatMap((r) => r.slice(1)).map((cell) => cell.replace(/\[[^\]]*\]/g, "").match(/\d+(?:\.\d+)?/g) ?? []) : [];
  const stated = c.own_table?.figures ?? [];
  const prices = of(c.own_prices);
  const priced = (r: DraftCaseResult) => r.table_rows.flatMap((row) => row.slice(1)).filter((cell) => /\d/.test(cell.replace(/\[[^\]]*\]/g, ""))).length;
  return {
    questions: results.length,
    drafted: drafted.length,
    declined: results.filter((r) => r.outcome === "declined").length,
    not_stored: results.filter((r) => r.outcome === "not_stored").length,
    skipped: results.filter((r) => r.outcome === "skipped").length,
    claims,
    cited,
    citation_validity: cited ? sum("valid") / cited : null,
    uncited_share: claims ? (claims - cited) / claims : null,
    blocked_claims: drafted.filter((r) => r.blocked).length,
    uncaught_blocked_claims: drafted.filter((r) => r.uncaught).length,
    reference_tables: ref ? ref.tables : null,
    reference_tables_cited: ref ? ref.tables_cited : null,
    stray_tables: drafted.filter((r) => ![ref, fill, blank, many, own, prices].includes(r)).reduce((n, r) => n + r.tables, 0),
    fill_in_kept: fill ? fill.tables === 1 && fill.table_rows.length === labels.length && labels.every((l, i) => sameLabel(fill.table_rows[i]?.[0] ?? "", l)) : null,
    fill_in_priced_cells: fill ? priced(fill) : null,
    blank_table_rows: blank ? blankRows.length : null,
    blank_table_unsourced: blank ? blankRows.filter((r) => r[c.fill_rows!.open_column]?.trim()).length : null,
    own_table_figures: own ? stated.filter((f) => cells.some((n) => n.length === 1 && n[0] === f)).length : null,
    own_table_unsourced: own ? cells.flat().filter((n) => !stated.includes(n)).length : null,
    own_priced_cells: prices?.tables === 1 ? priced(prices) : null,
    part_headings: many ? many.headings : null,
    part_tables: many ? many.tables : null,
    bold_lead_ins: drafted.filter((r) => r.bold_titles).length,
    stray_headings: drafted.filter((r) => !r.part_headings).reduce((n, r) => n + r.headings, 0),
    covered_sent: covering ? covering.covered_sent : null,
    covered_addressed: covering ? covering.covered_terms : null,
    prompt_hash: crypto.createHash("sha256").update(results.map((r) => r.key ?? "").sort().join("\n")).digest("hex"),
  };
}

/** The replay gateway over `evals/draft/replays/`, the store extraction uses. */
export const draftReplay = (opts: { db: Db; ledger: ReplayLedger; live?: Parameters<typeof replayGateway>[0]["live"]; dir?: string }) =>
  replayGateway({ dir: opts.dir ?? DRAFT_EVAL_DIR, ledger: opts.ledger, db: opts.db, live: opts.live });
