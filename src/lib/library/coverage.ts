import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { content_items, requirements, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { libraryScope } from "@/lib/draft/library-scope";
import { rerankWithJudge } from "@/lib/retrieve/rerank";
import { POOL_SIZE, findCandidates, type MeaningSearch } from "@/lib/retrieve/candidates";
import type { RetrieveGateway } from "@/lib/retrieve/retrieve";
import { outcomeSignals } from "@/lib/outcomes/signals";
import { COVERAGE_LEVELS, type CoverageLevel } from "./coverage-words";
import { recordEvent } from "@/lib/domain/events";
import { APPROVED_TRUST } from "@/lib/domain/trust-sets";
import { REMOVED_STATUS } from "@/lib/extract/outline";
import { sentBefore } from "./sent-before";

export { COVERAGE_LEVELS, COVERAGE_WORDS, type CoverageLevel } from "./coverage-words";

/**
 * D-069. How much of an RFP the library already answers, read once the questions
 * are extracted and before anyone drafts. Each question goes through drafting's own retrieval
 * (the same pooled candidates, lines of business and usable entries, D-080) and Jev reads them
 * against it. Nothing is frozen and nothing is written but one `library.coverage_read` event. The
 * read costs Jev calls and one cached fast-tier expansion per question; drafting later reuses
 * both (D-063 cache, expand.ts).
 *
 * A question is covered by an approved entry when an approved entry answers it well (Jev 4 or
 * 5); "unreviewed only" when only entries nobody approved do; "partly" when the best answer
 * needs substantial rewriting (3); "none" otherwise. The misses join the library's gaps list.
 */

/** Jev's score an answer needs to count as covering the question. */
export const COVERS = 4;
const APPROVED = new Set<string>(APPROVED_TRUST);

/** One question's level from its ranked matches; null when Jev read none of them. */
export function coverageLevel(hits: Array<{ trust_status: string; score: number | null }>): CoverageLevel | null {
  if (!hits.length) return "none";
  if (hits.every((h) => h.score === null)) return null;
  const strong = hits.filter((h) => (h.score ?? 0) >= COVERS);
  if (strong.some((h) => APPROVED.has(h.trust_status))) return "approved";
  if (strong.length) return "unreviewed_only";
  return Math.max(...hits.map((h) => h.score ?? 0)) >= 3 ? "partial" : "none";
}

export interface CoverageRow {
  requirement_id: string;
  level: CoverageLevel;
  /** The best answer Jev found, approved first among the strong ones. */
  best: { content_item_id: string; title: string; trust_status: string; score: number } | null;
}

export interface CoverageRead {
  at: string;
  rows: CoverageRow[];
  counts: Record<CoverageLevel, number>;
  /** Questions Jev couldn't read; they carry no level. */
  unread: number;
  /** D-375: questions on the list now that this read gave no level: Jev couldn't read them, or they came after it (Read again, a question added by hand). */
  unchecked: number;
}

type Stored = { r: string; l: CoverageLevel; c: string | null; s: number | null };

const countOf = (rows: Array<{ level: CoverageLevel }>) => Object.fromEntries(COVERAGE_LEVELS.map((l) => [l, rows.filter((r) => r.level === l).length])) as Record<CoverageLevel, number>;

async function inTurns<T, R>(items: T[], width: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Reads the library against every question of the RFP and records the result. Throws when Jev read nothing. */
export async function readCoverage(db: Db, gateway: RetrieveGateway | undefined, rfp_id: string, correlation_id: string, opts: { width?: number; meaning?: MeaningSearch } = {}): Promise<CoverageRead> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error("No such RFP.");
  const questions = db
    .select({ id: requirements.requirement_id, text: requirements.requirement_text })
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), ne(requirements.status, REMOVED_STATUS)))
    .orderBy(requirements.ordinal)
    .all();
  if (!questions.length) throw new Error("There are no questions to read the library against yet.");
  const { lob, excludeLob, sharedIfNeutral } = libraryScope(rfp);
  const signals = outcomeSignals(db);
  // D-378: read once for the whole check, not once per question.
  const proven = sentBefore(db);

  const read = await inTurns(questions, opts.width ?? 4, async (q) => {
    // Drafting's retrieval, word for word, so its Jev read is the one drafting reuses.
    const hits = await findCandidates(db, { gateway, meaning: opts.meaning }, { question: q.text, filters: { lob, excludeLob, sharedIfNeutral, usableOnly: true }, rfp_id, correlation_id, signals });
    const ranked = await rerankWithJudge(gateway, q.text, hits, { rfp_id, correlation_id, db, topN: POOL_SIZE, sentBefore: proven });
    const level = coverageLevel(ranked);
    const strong = ranked.filter((h) => h.score !== null).sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || Number(APPROVED.has(b.trust_status)) - Number(APPROVED.has(a.trust_status)));
    const top = level === "approved" ? strong.find((h) => APPROVED.has(h.trust_status) && (h.score ?? 0) >= COVERS) : strong[0];
    return { requirement_id: q.id, level, best: top ? { content_item_id: top.content_item_id, title: top.title, trust_status: top.trust_status, score: top.score ?? 0 } : null };
  });

  const rows = read.filter((r): r is CoverageRow => r.level !== null);
  if (read.some((r) => r.level === null) && !read.some((r) => r.best)) {
    throw new Error("The fact checker could not read the library against these questions. Try again later.");
  }
  const result: CoverageRead = { at: new Date().toISOString(), rows, counts: countOf(rows), unread: read.length - rows.length, unchecked: read.length - rows.length };
  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "library.coverage_read",
    actor_type: "system",
    actor_id: "library.coverage",
    related_object_type: "rfp_opportunity",
    related_object_id: rfp_id,
    metadata: { counts: result.counts, unread: result.unread, rows: rows.map((r): Stored => ({ r: r.requirement_id, l: r.level, c: r.best?.content_item_id ?? null, s: r.best?.score ?? null })) },
  });
  return result;
}

/** The RFP's latest read, with each best answer's current title and trust status. */
export function latestCoverage(db: Db, rfp_id: string): CoverageRead | null {
  const e = db
    .select({ at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "library.coverage_read")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  if (!e) return null;
  const m = e.metadata as { rows?: Stored[]; unread?: number };
  const stored = m.rows ?? [];
  const ids = [...new Set(stored.map((s) => s.c).filter((c): c is string => !!c))];
  const items = new Map(
    (ids.length ? db.select({ id: content_items.content_item_id, title: content_items.title, trust: content_items.trust_status }).from(content_items).where(inArray(content_items.content_item_id, ids)).all() : []).map((i) => [i.id, i] as const),
  );
  // D-375: only the questions on the list now. Read again deletes the rows it replaces, and a person removes or retypes
  // rows, so a read on file can name rows that are gone; those never count, and the questions it never saw are unchecked.
  const live = new Set(
    db
      .select({ id: requirements.requirement_id })
      .from(requirements)
      .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question"), ne(requirements.status, REMOVED_STATUS)))
      .all()
      .map((r) => r.id),
  );
  const rows: CoverageRow[] = stored
    .filter((s) => live.has(s.r))
    .map((s) => {
      const item = s.c ? items.get(s.c) : undefined;
      return { requirement_id: s.r, level: s.l, best: item ? { content_item_id: item.id, title: item.title, trust_status: item.trust, score: s.s ?? 0 } : null };
    });
  return { at: e.at, rows, counts: countOf(rows), unread: m.unread ?? 0, unchecked: live.size - rows.length };
}

/** "41 of 62 questions have an approved answer in the library; 12 only unreviewed ones; 5 partly; 4 none." */
export function coverageSentence(c: Pick<CoverageRead, "counts"> & Partial<Pick<CoverageRead, "unchecked">>): string {
  const total = COVERAGE_LEVELS.reduce((n, l) => n + c.counts[l], 0) + (c.unchecked ?? 0);
  const rest = [
    c.counts.unreviewed_only ? `${c.counts.unreviewed_only} only unreviewed ones` : null,
    c.counts.partial ? `${c.counts.partial} partly` : null,
    c.counts.none ? `${c.counts.none} nothing` : null,
    c.unchecked ? `${c.unchecked} not checked yet` : null,
  ].filter(Boolean);
  return `${c.counts.approved} of ${total} ${total === 1 ? "question has" : "questions have"} an approved answer in the library${rest.length ? `; ${rest.join("; ")}` : ""}.`;
}

/** The decision package's line (trusted counts only), or null before the read. */
export function coverageSummary(db: Db, rfp_id: string): string | null {
  const c = latestCoverage(db, rfp_id);
  return c ? `Library coverage (the fact checker's read of the library against each question, before drafting): ${coverageSentence(c)}` : null;
}
