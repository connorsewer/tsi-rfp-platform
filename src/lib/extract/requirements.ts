import { log } from "@/lib/log/logger";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { package_items, required_artifacts, requirement_reads, requirements, workflow_events } from "@/lib/domain/schema";
import type { AiGateway, AiTask } from "@/lib/ai-gateway/contracts";
import { GenerateError } from "@/lib/ai-gateway/gateway";
import type { PassageClass } from "@/lib/ai-gateway/task-schemas";
import { requirementClassifierTask } from "@/lib/ai-gateway/tasks/requirement-classifier";
import { questionCheckerTask } from "@/lib/ai-gateway/tasks/question-checker";
import { canStartExtraction } from "@/lib/ingest/portal-checklist";
import { sheetReading } from "@/lib/ingest/text/xlsx";
import { answerSlotFor, marksForCell, NO_SHEETS, readsSheets, withMarks, type SheetReading } from "./answer-slot";
import { ensurePassages, passagesOf, type FileCoverage } from "@/lib/ingest/passages/store";
import { isSpreadsheet, priorityOf, writeSourceReferences } from "./context";
import { obligationPhrase, readsAsLeadIn } from "./obligation";
import { checkClasses, checkKinds, disagree, openHeading, parts, renderPart, rowStarts, shortId, type InForce, type PassageRow } from "./passage-read";
import { NONE_MARKED, requirementFiles } from "./sources";
import { recordEvent } from "@/lib/domain/events";
import { withoutReversed } from "@/lib/actions/reverse";
import { lessonsFor } from "./learned";
import { rowWords, withoutStrayBullets, type RowPassage } from "./row-words";
import { rowsAsWords } from "@/lib/text/rich";
import { staysFurniture } from "./page-furniture";
import { count } from "@/lib/format/count";
import { runInTitle, sameTitle, titleSplit } from "./title-split";
import { REMOVED_STATUS } from "./outline";
import { stillHoldsRows } from "@/lib/chain/rows-lease";

/**
 * WO-extract item 4, parsing step 2 ("the app owns the words"). Each file
 * read for requirements is cut into passages by code (step 1); AI-TASK-036 says what each passage is,
 * by id, and the app copies the row's words and the buyer's number from the passage, so they are the
 * RFP's own. Every passage is accounted for: a row, page furniture, or listed as not read yet, never
 * dropped. AI-TASK-037 reads the same passages again on its own; where the two differ on whether a
 * passage is a question, the row says so and waits for a person (`second_read_kind`).
 */

export const CAPTURED_BY = "extract.requirements";

/** One file's count after a read: what `requirement_reads` keeps. */
export interface FileAccount {
  package_item_id: string;
  name: string;
  passages: number;
  accounted: number;
  /** Passages no read gave a kind. The read isn't done while any are left. */
  unaccounted: number;
  disagreements: number;
  /** Rows the second read couldn't reach: read once, so the file isn't done. */
  read_once: number;
  refused: number;
  complete: boolean;
  message: string | null;
}

export interface DecomposeResult {
  status: "ok" | "skipped";
  reason?: string;
  requirements_written: number;
  by_kind: Record<string, number>;
  /** Passages that rows already on the list hold, so no row was written for them again. */
  already_listed: number;
  artifacts_written: number;
  answer_slots_set: number;
  /** Model calls, first and second reads. */
  windows: number;
  ai_run_ids: string[];
  cost_usd: number;
  /** Per file: every passage, how many the read accounted for, and whether that is all of them. */
  files: FileAccount[];
  /** Every passage of every file read is accounted for. */
  complete: boolean;
  /** Rows the two reads disagreed on, marked for a person to confirm. */
  disagreements: number;
  /** D-633. Passages left unread because the provider broke off (`passage_id`s), so a re-read keeps the rows that hold them. */
  unread: string[];
  /**
   * A re-read only: rows from before that the reader read again, and the place in its reading
   * order where it found each, so a kept row stands where the RFP has it (reread.ts).
   */
  seen_again?: Map<string, number>;
}

/** A failed or declined part is asked once more for the passages it left out. */
const TRIES = 2;
/** How many times a read looks again for files added while it ran, once the files it started with are done. */
const LOOK_AGAIN = 2;
const SECOND_READ_PART = 200;
/** The model calls one file's read makes when every part is answered: the first read's parts, then the second read's. */
export const plannedCalls = (candidates: PassageRow[]): number => (candidates.length ? parts(candidates).length + parts(candidates, { maxPassages: SECOND_READ_PART }).length : 0);

/**
 * D-633. Reads each part in order. A part whose call the provider broke off (no answer in time, an
 * error, an answer that never fit) is read again as two halves, in order: a shorter prompt is a new
 * call that often finishes where the whole one did not. A half that fails again goes to `lost`, so
 * its passages are counted not read and the read goes on. A spend refusal still stops the read.
 * Returns the last failure it absorbed, so a read the provider answered nowhere can still fail as one.
 */
export async function inHalves(all: PassageRow[][], lost: (part: PassageRow[]) => void, read: (part: PassageRow[]) => Promise<void>): Promise<GenerateError | undefined> {
  let last: GenerateError | undefined;
  const queue = all.map((part) => ({ part, half: false }));
  for (let next = queue.shift(); next; next = queue.shift()) {
    try {
      await read(next.part);
    } catch (err) {
      if (!(err instanceof GenerateError)) throw err;
      if (next.half || next.part.length < 2) {
        last = err;
        log.warn("extract", "part not read", { passages: next.part.length, half: next.half, err: err.message });
        lost(next.part);
        continue;
      }
      const mid = Math.ceil(next.part.length / 2);
      queue.unshift({ part: next.part.slice(0, mid), half: true }, { part: next.part.slice(mid), half: true });
    }
  }
  return last;
}

export async function decomposeRequirements(
  db: Db,
  gateway: AiGateway,
  rfp_id: string,
  correlation_id: string,
  /**
   * `replacing`: rows a re-read is about to replace, so the passages they hold don't count as already
   * listed. `maxChars`: the self-check's cap on what is read; what it leaves out is counted unread.
   * `package_item_ids`: read only these files (Read this file), not the ones requirements are read from.
   * `onProgress`: called after each model call with the calls made and the calls the read expects in all,
   * so a long read can say how far it is. The total grows when a retry or a file added during the read needs more.
   */
  opts: { maxChars?: number; replacing?: ReadonlySet<string>; package_item_ids?: string[]; onProgress?: (done: number, total: number) => void } = {},
): Promise<DecomposeResult> {
  const empty = { requirements_written: 0, by_kind: {}, already_listed: 0, artifacts_written: 0, answer_slots_set: 0, windows: 0, ai_run_ids: [], cost_usd: 0, files: [], complete: false, disagreements: 0, unread: [] };
  if (!canStartExtraction(db, rfp_id)) {
    return { status: "skipped", reason: "This RFP is closed, so its package is not read again.", ...empty };
  }

  // Only the files requirements are read from (sources.ts): a person's choice, else the RFP's questions by
  // type, else (before the inventory has typed anything) every file nobody marked Not read.
  const files = requirementFiles(db, rfp_id);
  let pool: "chosen" | "fallback" = "chosen";
  let items = await readable(db, rfp_id, opts.package_item_ids ?? files.chosen);
  if (!opts.package_item_ids && !items.some((i) => i.passages.length) && files.fallback.length > 0) {
    pool = "fallback";
    items = await readable(db, rfp_id, files.fallback);
  }
  if (!items.some((i) => i.passages.length)) {
    return { status: "skipped", reason: files.none_marked ? NONE_MARKED : "No questionnaire or solicitation text to decompose.", ...empty };
  }

  // Which row already holds each passage, so a re-run adds nothing twice and a row a person removed
  // or changed isn't added back. Rows read before passages existed are matched by their words.
  const rows = db
    .select({ requirement_id: requirements.requirement_id, requirement_text: requirements.requirement_text, normalized_requirement: requirements.normalized_requirement, passage_ids: requirements.passage_ids })
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .all()
    .filter((r) => !opts.replacing?.has(r.requirement_id));
  const owner = new Map<string, string>(rows.flatMap((r) => r.passage_ids.map((p) => [p, r.requirement_id] as const)));
  const byWords = new Map<string, string>();
  for (const r of [...replacedWordings(db, rfp_id), ...rows.filter((r) => r.passage_ids.length === 0)])
    for (const k of [sameKey(r.requirement_text), r.normalized_requirement ? sameKey(r.normalized_requirement) : ""]) if (k && !byWords.has(k)) byWords.set(k, r.requirement_id);

  // D-427: a heading already on the list with a bold title's words (a person's, or one a Read again keeps) means
  // that title is not cut into a second one.
  const headingWords = new Set(
    db
      .select({ requirement_id: requirements.requirement_id, text: requirements.requirement_text, kind: requirements.kind, status: requirements.status })
      .from(requirements)
      .where(eq(requirements.rfp_id, rfp_id))
      .all()
      .filter((r) => r.kind === "heading" && r.status !== REMOVED_STATUS && !opts.replacing?.has(r.requirement_id))
      .map((r) => sameTitle(r.text)),
  );
  const removedArtifacts = removedArtifactNames(db, rfp_id);
  const lessons = lessonsFor(db, rfp_id);
  const ai_run_ids: string[] = [];
  const by_kind: Record<string, number> = {};
  const accounts: FileAccount[] = [];
  let requirements_written = 0;
  let already_listed = 0;
  let artifacts_written = 0;
  let answer_slots_set = 0;
  let windows = 0;
  let cost_usd = 0;
  let disagreements = 0;
  let ordinal = nextOrdinal(db, rfp_id);
  let budget = opts.maxChars ?? Infinity;
  const seen_again = new Map<string, number>();

  // Page furniture the reader marked is accounted for as it is; everything else is read, up to the self-check's cap.
  const toRead = (item: ReadableFile) => {
    let candidates = item.passages.filter((p) => p.shape !== "furniture");
    if (budget !== Infinity) {
      const kept: PassageRow[] = [];
      for (const p of candidates) {
        if (p.text.length > budget) break;
        budget -= p.text.length;
        kept.push(p);
      }
      candidates = kept;
    }
    return { item, candidates };
  };
  const queue = items.map(toRead);
  const listed = new Set(items.map((i) => i.package_item_id));
  let expected = queue.reduce((n, q) => n + plannedCalls(q.candidates), 0);

  const call = async <I, O>(task: AiTask<I, O>, input: I) => {
    const run = await gateway.generate(task, input, { rfp_id, correlation_id });
    windows++;
    ai_run_ids.push(run.ai_run_id);
    cost_usd += run.usage.cost_usd ?? 0;
    expected = Math.max(expected, windows);
    opts.onProgress?.(windows, expected);
    return run;
  };

  let lastLoss: GenerateError | undefined;
  const unread: string[] = [];
  let lookedAgain = 0;
  for (;;) {
    const next = queue.shift();
    if (!next) {
      // D-518: a file that came in while this read ran (added on Files during the read) is read now. Left for later,
      // it would be in no read at all when it came before the first rows. Once read here it is no addendum
      // (addendaToCheck); one a person already checked as an addendum stays one.
      if (opts.package_item_ids || lookedAgain++ >= LOOK_AGAIN) break;
      const checked = checkedAsAddenda(db, rfp_id);
      const added = (await readable(db, rfp_id, requirementFiles(db, rfp_id)[pool].filter((id) => !listed.has(id) && !checked.has(id)))).filter((i) => i.passages.length);
      if (!added.length) break;
      for (const i of added) {
        listed.add(i.package_item_id);
        const q = toRead(i);
        queue.push(q);
        expected += plannedCalls(q.candidates);
      }
      continue;
    }
    const { item, candidates } = next;
    const file = { name: item.name, type: item.document_type };
    const all = item.passages;
    const byShort = new Map(all.map((p) => [shortId(p), p] as const));

    // The first read: what each passage is, part by part, with the headings in force carried over.
    const classes = new Map<string, PassageClass>();
    const runOf = new Map<string, string>();
    const artifacts: Array<{ name: string; ids: string[]; ai_run_id: string }> = [];
    let refused = 0;
    let inForce: InForce[] = [];
    // A part asked again is only one the model answered but left passages out of: a call that failed
    // whole failed after the gateway's own retries, and asking the same prompt again buys nothing.
    // A call the provider broke off is asked again in halves instead (inHalves).
    const failed = new Set<string>();
    const lost = (part: PassageRow[]) => {
      for (const p of part) failed.add(shortId(p));
    };
    // D-633: passages of a part the provider broke off on. A re-read keeps the rows that hold them.
    const brokenOff = new Set<string>();
    let left = candidates;
    for (let attempt = 0; attempt < TRIES && left.length; attempt++) {
      const lostToProvider = (part: PassageRow[]) => {
        lost(part);
        for (const p of part) brokenOff.add(p.passage_id);
      };
      lastLoss = (await inHalves(parts(left), lostToProvider, async (part) => {
        const ids = part.map(shortId);
        const above = new Set(inForce.map((h) => h.id));
        const run = await call(requirementClassifierTask, {
          file,
          passage_ids: ids,
          passages: { source_object_type: "package_item", source_object_id: item.package_item_id, text: renderPart(part, inForce) },
        });
        const out = run.output;
        if (out.status !== "ok" || !out.result) return lost(part);
        const checked = checkClasses(ids, above, out.result.passages, new Map(part.map((p) => [shortId(p), p.label] as const)));
        refused += checked.refused;
        for (const id of ids) {
          const c = checked.accepted.get(id);
          if (!c) continue;
          classes.set(id, c);
          runOf.set(id, run.ai_run_id);
          if (c.kind === "heading") inForce = openHeading(inForce, { id, level: c.heading_level ?? 1, text: byShort.get(id)!.text.slice(0, 160) });
        }
        for (const a of out.result.required_artifacts) {
          const named = a.passages.filter((id) => ids.includes(id));
          refused += a.passages.length - named.length;
          artifacts.push({ name: a.name, ids: named, ai_run_id: run.ai_run_id });
        }
      })) ?? lastLoss;
      left = left.filter((p) => !classes.has(shortId(p)) && !failed.has(shortId(p)));
    }

    // The second read, on its own: which passages the response must answer. It reads every passage the
    // reader didn't mark as page furniture, so one the first read called furniture or a heading still
    // becomes a row when the second read calls it a question.
    const second = new Map<string, string>();
    let toCheck = candidates.filter((p) => classes.has(shortId(p)));
    const checkFailed = new Set<string>();
    const checkLost = (part: PassageRow[]) => {
      for (const p of part) checkFailed.add(shortId(p));
    };
    for (let attempt = 0; attempt < TRIES && toCheck.length; attempt++) {
      lastLoss = (await inHalves(parts(toCheck, { maxPassages: SECOND_READ_PART }), checkLost, async (part) => {
        const ids = part.map(shortId);
        const run = await call(questionCheckerTask, { file, passage_ids: ids, passages: { source_object_type: "package_item", source_object_id: item.package_item_id, text: renderPart(part, []) } });
        const out = run.output;
        if (out.status !== "ok" || !out.result) return checkLost(part);
        const checked = checkKinds(ids, out.result.passages);
        refused += checked.refused;
        for (const [id, a] of checked.accepted) second.set(id, a.kind);
      })) ?? lastLoss;
      toCheck = toCheck.filter((p) => !second.has(shortId(p)) && !checkFailed.has(shortId(p)));
    }

    // One row per requirement: a passage, with the passages that carry it on. Ids first, so a parent
    // further down the file still resolves.
    const order = candidates.map(shortId);
    const starts = rowStarts(order, classes);
    // D-347: furniture the passage's own words don't bear out becomes a row, as boilerplate.
    const offList = new Set([...staysFurniture(candidates, (p) => classes.get(shortId(p))?.kind === "furniture")].map(shortId));
    const groups = new Map<string, string[]>();
    for (const id of order) {
      const s = starts.get(id);
      if (s && (!offList.has(s) || second.get(s) === "question")) groups.set(s, [...(groups.get(s) ?? []), id]);
    }
    const sheets = await sheetsFor(db, item.package_item_id, item.name);
    stillHoldsRows(db);
    const cellsByPerson = readsSheets(sheets) ? cellsSetByPeople(db, rfp_id) : new Set<string>();
    const rowOf = new Map<string, string>();
    // Places in the reading order are given here, in the file's order, so a kept row met again stands among the new ones.
    const plan: Array<{ start: string; ids: string[]; requirement_id: string; fresh: boolean; at: number; title?: { requirement_id: string; at: number; words: string; rest: string } }> = [];
    for (const [start, ids] of groups) {
      const passage_ids = ids.map((id) => byShort.get(id)!.passage_id);
      const held = passage_ids.map((p) => owner.get(p)).find(Boolean);
      const words = held ? undefined : byWords.get(sameKey(bodyOf(ids.map((id) => byShort.get(id)!))));
      const existing = held ?? words;
      if (existing) {
        already_listed += ids.length;
        if (words) {
          byWords.delete(sameKey(bodyOf(ids.map((id) => byShort.get(id)!))));
          db.update(requirements).set({ passage_ids }).where(eq(requirements.requirement_id, existing)).run();
        }
        // D-451: a kept row with a cell takes its cell from this read of the spreadsheet, with this file's
        // checksum, so reading a file again is what lets its fill run after the file changed.
        if (readsSheets(sheets)) {
          const slot = answerSlotFor(ids.map((id) => byShort.get(id)!), byShort.get(ids[0])!.label, sheets, item.checksum);
          const kept = db.select({ answer_slot: requirements.answer_slot }).from(requirements).where(eq(requirements.requirement_id, existing)).get();
          // A kept row this read finds no cell for loses its old one, so its fill never writes a stale cell. A kept row
          // with no cell gains the one this read finds.
          // D-561: a cell a person set or took off stays as they left it, whatever this read finds.
          const gains = !kept?.answer_slot && !!slot;
          // D-593: a cell a person set still takes the buyer's marks for its row from this read; the cell stays theirs.
          const next = cellsByPerson.has(existing) ? kept?.answer_slot && withMarks(kept.answer_slot, marksForCell(sheets, kept.answer_slot.sheet, kept.answer_slot.cell), item.checksum) : kept?.answer_slot || gains ? slot : undefined;
          if (next !== undefined && JSON.stringify(kept?.answer_slot ?? null) !== JSON.stringify(next)) db.update(requirements).set({ answer_slot: next }).where(eq(requirements.requirement_id, existing)).run();
        }
        for (const p of passage_ids) owner.set(p, existing);
        for (const id of ids) rowOf.set(id, existing);
        // A row from before, met again: it takes this place in the reading order.
        if (opts.replacing && !seen_again.has(existing)) seen_again.set(existing, ordinal++);
        plan.push({ start, ids, requirement_id: existing, fresh: false, at: -1 });
        continue;
      }
      const requirement_id = crypto.randomUUID();
      for (const id of ids) rowOf.set(id, requirement_id);
      for (const p of passage_ids) owner.set(p, requirement_id);
      // D-427: a bold title in front of a question both reads call a question becomes its own heading row, above it,
      // with its own place in the order. Not where a person already set the kind for these words, and not on a row with
      // a cell to answer in.
      const head = byShort.get(start)!;
      const cut =
        ids.length === 1 && classes.get(start)?.kind === "question" && second.get(start) === "question" && !answerSlotFor([head], head.label, sheets, item.checksum)
          ? titleSplit(runInTitle(head.style), bodyOf([head]))
          : null;
      const title = cut && !headingWords.has(sameTitle(cut.title)) && !lessons.kinds.has(sameKey(bodyOf([head]))) ? { requirement_id: crypto.randomUUID(), at: ordinal++, words: cut.title, rest: cut.rest } : undefined;
      plan.push({ start, ids, requirement_id, fresh: true, at: ordinal++, title });
    }

    let fileDisagreements = 0;
    let readOnce = 0;
    // The rows of this file in reading order, as written: a lead-in is told by the row after it.
    const written: Array<{ requirement_id: string; kind: string; text: string; taught: boolean; cut?: boolean } | null> = [];
    for (const { start, ids, requirement_id, fresh, at, title: planned } of plan) {
      if (!fresh) {
        written.push(null);
        continue;
      }
      const c = classes.get(start)!;
      const ps = ids.map((id) => byShort.get(id)!);
      const head = ps[0];
      const other = second.get(start);
      if (other === undefined) readOnce++;
      const split = disagree(c.kind, other);
      if (split) fileDisagreements++;
      // Where the reads differ, the row is a question until a person says otherwise: a question left
      // off Draft costs more than one a writer skips.
      const answer_slot = answerSlotFor(ps, head.label, sheets, item.checksum);
      if (answer_slot) answer_slots_set++;
      // D-427: a row with a cell to answer in was never planned a title.
      const title = planned;
      const text = title ? title.rest : bodyOf(ps);
      // A person's kind for the same words on another RFP settles what the reads would (lessonsFor). A row
      // with a cell to answer in stays a question.
      const taught = answer_slot ? undefined : lessons.kinds.get(sameKey(text));
      const read = answer_slot || split ? "question" : c.kind === "furniture" ? "boilerplate" : c.kind;
      const kind = taught ? (taught.kind as (typeof requirements.$inferSelect)["kind"]) : read;
      // Carried boilerplate takes a row the reader would have sent to Draft out of the work, so it waits
      // for a person here too, with the reader's kind one press away.
      const held = taught && kind === "boilerplate" && (read === "question" || read === "instruction") ? read : null;
      // D-208: background that tells the bidder what to do waits for a person to say what it is.
      const obligation = !taught && kind === "boilerplate" && !split && obligationPhrase(text) !== null;
      const parent_requirement_id = c.parent ? (rowOf.get(c.parent) ?? null) : null;
      if (title) {
        // Its level: one below the heading above it, the same at the deepest level, top level with none.
        const above = c.parent ? classes.get(c.parent) : undefined;
        const heading_level = above?.kind === "heading" && above.heading_level ? Math.min(above.heading_level + 1, 4) : 1;
        db.insert(requirements)
          .values({
            requirement_id: title.requirement_id,
            rfp_id,
            parent_requirement_id,
            ordinal: title.at,
            requirement_text: title.words,
            normalized_requirement: title.words,
            category: c.category,
            kind: "heading",
            heading_level,
            mandatory_level: "informational",
            response_type: c.response_type,
            character_limit: null,
            page_limit: null,
            evaluation_weight: null,
            source_label: head.label,
            source_reference_ids: writeSourceReferences(db, ps.map((p) => citation(item.package_item_id, p)), CAPTURED_BY),
            ai_run_id: runOf.get(start) ?? null,
            passage_ids: ps.map((p) => p.passage_id),
            second_read_kind: null,
          })
          .run();
        // The row's history says the read cut it, in plain words, under its own correlation id.
        recordEvent(db, {
          rfp_id,
          event_type: "requirement.added",
          actor_type: "system",
          actor_id: CAPTURED_BY,
          correlation_id: crypto.randomUUID(),
          new_state: "heading",
          reason: "Signet cut the bold title into its own row.",
          related_object_type: "requirement",
          related_object_id: title.requirement_id,
          metadata: { cut_title: true, from_requirement_id: requirement_id, text: title.words },
        });
        requirements_written++;
        by_kind.heading = (by_kind.heading ?? 0) + 1;
        written.push({ requirement_id: title.requirement_id, kind: "heading", text: title.words, taught: false, cut: true });
      }
      db.insert(requirements)
        .values({
          requirement_id,
          rfp_id,
          // D-427: the question keeps its section, as a person's Split does: scoring weight and the drafter's context
          // read the parent.
          parent_requirement_id,
          ordinal: at,
          requirement_text: text,
          normalized_requirement: text,
          category: c.category,
          kind,
          heading_level: kind === "heading" ? Math.min(Math.max((taught ? taught.heading_level : c.heading_level) ?? 1, 1), 4) : null,
          mandatory_level: c.mandatory_level,
          response_type: c.response_type,
          character_limit: c.character_limit,
          page_limit: c.page_limit,
          evaluation_weight: c.evaluation_weight,
          source_label: title ? null : head.label,
          answer_slot,
          source_reference_ids: writeSourceReferences(db, ps.map((p) => citation(item.package_item_id, p)), CAPTURED_BY),
          ai_run_id: runOf.get(start) ?? null,
          passage_ids: ps.map((p) => p.passage_id),
          second_read_kind: held ?? (taught ? null : split ? ((c.kind === "question" ? other : c.kind) as (typeof requirements.$inferInsert)["second_read_kind"]) : obligation ? "instruction" : null),
        })
        .run();
      requirements_written++;
      by_kind[kind] = (by_kind[kind] ?? 0) + 1;
      written.push({ requirement_id, kind, text, taught: !!taught });
    }
    // D-221: boilerplate that ends on a colon right above a question introduces it ("The Contractor shall:"),
    // so it is a lead-in, carried into the response word for word, not a row to confirm.
    written.forEach((r, i) => {
      // A title the read cut from the question (D-427) stands between them and does not count.
      const next = written.slice(i + 1).find((w) => !w?.cut);
      if (r?.kind !== "boilerplate" || r.taught || next?.kind !== "question" || !readsAsLeadIn(r.text)) return;
      db.update(requirements).set({ kind: "lead_in", second_read_kind: null }).where(eq(requirements.requirement_id, r.requirement_id)).run();
      by_kind.boilerplate -= 1;
      by_kind.lead_in = (by_kind.lead_in ?? 0) + 1;
    });
    disagreements += fileDisagreements;

    for (const a of artifacts) {
      const name = a.name.trim();
      if (!name || removedArtifacts.has(normalize(name)) || artifactExists(db, rfp_id, name)) continue;
      const cited = a.ids.map((id) => byShort.get(id)!);
      db.insert(required_artifacts)
        .values({ rfp_id, name, source_reference_ids: writeSourceReferences(db, cited.map((p) => citation(item.package_item_id, p)), CAPTURED_BY), ai_run_id: a.ai_run_id })
        .run();
      artifacts_written++;
    }

    // The count: every passage is furniture, a row's, or not read yet.
    // Passages the first read called furniture and no row took, whether the second read reached them or
    // not: kept by id so a person can see them, never hidden.
    const furniture: string[] = [];
    for (const id of order) {
      if (classes.get(id)?.kind !== "furniture" || groups.has(id)) continue;
      furniture.push(byShort.get(id)!.passage_id);
      if (!second.has(id)) readOnce++;
    }
    const passageKinds: Record<string, number> = {};
    const tally = (k: string) => (passageKinds[k] = (passageKinds[k] ?? 0) + 1);
    const unaccounted: string[] = [];
    for (const p of all) {
      const id = shortId(p);
      const c = classes.get(id);
      if (p.shape === "furniture") tally("furniture");
      else if (!c) unaccounted.push(p.passage_id);
      else tally(starts.get(id) !== id ? "joined" : c.kind);
    }
    if (readOnce) passageKinds.read_once = readOnce;
    const complete = unaccounted.length === 0 && readOnce === 0 && item.coverage.complete;
    const account: FileAccount = {
      package_item_id: item.package_item_id,
      name: item.name,
      passages: all.length,
      accounted: all.length - unaccounted.length,
      unaccounted: unaccounted.length,
      disagreements: fileDisagreements,
      read_once: readOnce,
      refused,
      complete,
      message: item.coverage.message,
    };
    accounts.push(account);
    unread.push(...unaccounted.filter((p) => brokenOff.has(p)));
    db.insert(requirement_reads)
      .values({ rfp_id, package_item_id: item.package_item_id, correlation_id, passage_count: all.length, accounted: account.accounted, unaccounted_ids: unaccounted, furniture_ids: furniture, by_kind: passageKinds, disagreements: fileDisagreements, refused, message: item.coverage.message, complete })
      .run();
  }

  // D-633: a read the provider answered nowhere failed; it fails as the call did, so the person reads why.
  if (!windows && lastLoss) throw lastLoss;
  // The second read checks only what the first read classed, so it can take fewer parts than planned: the line ends whole.
  if (windows) opts.onProgress?.(windows, windows);
  const complete = accounts.every((a) => a.complete);
  recordEvent(db, {
    correlation_id,
    rfp_id,
    event_type: "extraction.requirements_recorded",
    actor_type: "system",
    actor_id: "extract.decomposeRequirements",
    metadata: {
      read: readSentence(accounts),
      requirements_written,
      by_kind,
      already_listed,
      artifacts_written,
      answer_slots_set,
      windows,
      ai_run_ids,
      complete,
      disagreements,
      files: accounts.map((a) => ({ file: a.name, passages: a.passages, accounted: a.accounted, unaccounted: a.unaccounted, complete: a.complete })),
    },
  });

  return {
    status: "ok",
    requirements_written,
    by_kind,
    already_listed,
    artifacts_written,
    answer_slots_set,
    windows,
    ai_run_ids,
    cost_usd,
    files: accounts,
    complete,
    disagreements,
    unread,
    ...(opts.replacing ? { seen_again } : {}),
  };
}

/** "every passage of RFP.pdf and Appendix A.xlsx" or "212 of 215 passages of RFP.pdf; 3 not read yet". */
export function readSentence(files: Array<Pick<FileAccount, "name" | "passages" | "accounted" | "unaccounted">>): string {
  const names = (fs: typeof files) => fs.map((f) => f.name).join(", ");
  const short = files.filter((f) => f.unaccounted > 0);
  if (!short.length) return `every passage of ${names(files)}`;
  const passages = files.reduce((n, f) => n + f.passages, 0);
  const accounted = files.reduce((n, f) => n + f.accounted, 0);
  return `${accounted.toLocaleString()} of ${count(passages, "passage")} of ${names(files)}; ${(passages - accounted).toLocaleString()} not read yet`;
}

interface ReadableFile {
  package_item_id: string;
  name: string;
  checksum: string | null;
  document_type: string;
  coverage: FileCoverage;
  passages: PassageRow[];
}

/** Files a person checked as an addendum (checkAddendum). */
function checkedAsAddenda(db: Db, rfp_id: string): Set<string> {
  return new Set(
    db
      .select({ id: workflow_events.related_object_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "package_item.addendum_checked")))
      .all()
      .flatMap((e) => (e.id ? [e.id] : [])),
  );
}

/** The files to read, questionnaire and solicitation first, each with its passages (read now if never read). */
async function readable(db: Db, rfp_id: string, ids: string[]): Promise<ReadableFile[]> {
  if (!ids.length) return [];
  const rows = db.select().from(package_items).where(and(eq(package_items.rfp_id, rfp_id), inArray(package_items.package_item_id, ids))).all();
  rows.sort((a, b) => priorityOf(a.document_type, a.original_filename) - priorityOf(b.document_type, b.original_filename) || a.normalized_display_name.localeCompare(b.normalized_display_name));
  const out: ReadableFile[] = [];
  for (const r of rows) {
    const coverage = await ensurePassages(db, r.package_item_id);
    out.push({ package_item_id: r.package_item_id, name: r.original_filename ?? r.normalized_display_name, checksum: r.checksum, document_type: r.document_type, coverage, passages: coverage.status === "read" ? passagesOf(db, r.package_item_id) : [] });
  }
  return out;
}

/** A row's words: the first passage after the buyer's number (the Label column shows it), then the passages that carry it on; a buyer's table kept as one (D-407, `rowWords`). */
export function bodyOf(ps: RowPassage[]): string {
  return rowWords(ps);
}

/** Where a row's words are: the page for a PDF, the sheet row or paragraph otherwise, with the words themselves. */
function citation(package_item_id: string, p: PassageRow) {
  const sheet = /\brow \d+$/i.test(p.locator);
  return {
    source_object_type: "package_item" as const,
    source_object_id: package_item_id,
    locator_type: p.page ? ("page" as const) : sheet ? ("row" as const) : ("paragraph" as const),
    locator_value: p.page ? `page ${p.page}` : p.locator,
    evidence_text: p.text.slice(0, 600),
  };
}

const DIRECTIVE = /\b(shall|must|should|will|provide|describe|confirm|submit|include|identify|explain|list|attach|indicate|state|demonstrate|complete|specify|propos|require|ensure|maintain|support|name|define|outline|detail|summari[sz]e|give|answer|respond|offer|certify|acknowledge)/i;

/** Lines this many words or longer are never noise. A word-count heuristic; a classifier if real questions start getting dropped. */
export const NOISE_MAX_WORDS = 8;

/**
 * A page header, footer, page number, banner or sheet title that a fast model
 * emitted as a "requirement". Short, asks nothing, directs nothing.
 */
export function isNoise(text: string): boolean {
  const t = text.trim();
  if (isPageFurniture(t)) return true;
  const words = t.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
  if (words.length >= NOISE_MAX_WORDS) return false;
  // A short line that is a sentence (ends in . or !) or asks or directs is kept.
  return !/[.!?]$/.test(t) && !DIRECTIVE.test(t);
}

/** A page number, a "Page" line or a confidentiality banner: never a requirement or a heading. */
function isPageFurniture(text: string): boolean {
  const t = text.trim();
  return !t || /P\s?a\s?g\s?e\b|^proprietary and confidential\b|\bpage \d+ of \d+\b/i.test(t) || /^\d+$/.test(t);
}

function nextOrdinal(db: Db, rfp_id: string): number {
  const rows = db.select({ ordinal: requirements.ordinal }).from(requirements).where(eq(requirements.rfp_id, rfp_id)).all();
  return rows.reduce((max, r) => Math.max(max, r.ordinal + 1), 0);
}

function artifactExists(db: Db, rfp_id: string, name: string): boolean {
  return db
    .select({ name: required_artifacts.name })
    .from(required_artifacts)
    .where(eq(required_artifacts.rfp_id, rfp_id))
    .all()
    .some((r) => normalize(r.name) === normalize(name));
}

/**
 * The wording people replaced on this RFP's questions (`requirement.edited`, src/lib/extract/edit.ts).
 * A re-run that reads the original wording again maps it to the corrected row.
 */
export function replacedWordings(db: Db, rfp_id: string): Array<{ requirement_id: string; requirement_text: string; normalized_requirement: string | null }> {
  const edits = db
    .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.edited")))
    .orderBy(workflow_events.sequence)
    .all();
  // An edit Undo this turn took back replaced nothing.
  return withoutReversed(edits).flatMap((e) => {
    const before = (e.metadata.before ?? {}) as { requirement_text?: string; normalized_requirement?: string | null };
    return e.id && before.requirement_text ? [{ requirement_id: e.id, requirement_text: before.requirement_text, normalized_requirement: before.normalized_requirement ?? null }] : [];
  });
}

/** The rows whose answer cell a person set or took off (`requirement.edited`, not undone): a read of the file never gives one back. */
function cellsSetByPeople(db: Db, rfp_id: string): Set<string> {
  const edits = db
    .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.edited")))
    .all();
  return new Set(withoutReversed(edits).flatMap((e) => (e.id && Array.isArray(e.metadata.changed) && e.metadata.changed.includes("answer_slot") ? [e.id] : [])));
}

/** Required artifacts a person took off the list, by normalized name, so a re-run doesn't add them back. */
function removedArtifactNames(db: Db, rfp_id: string): Set<string> {
  const events = db
    .select({ event_id: workflow_events.event_id, type: workflow_events.event_type, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["required_artifact.removed", "required_artifact.added", "required_artifact.edited"])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const removed = new Set<string>();
  // In order, so adding one back by hand after removing it lets extraction see it again. A change Undo this turn took back counts as never made.
  for (const e of withoutReversed(events)) {
    const name = typeof e.metadata.artifact === "string" ? normalize(e.metadata.artifact) : "";
    if (!name) continue;
    // D-210: a renamed form's old name is one the read doesn't add back; its new name is on the list.
    if (e.type === "required_artifact.edited") {
      if (typeof e.metadata.renamed_to !== "string") continue;
      removed.add(name);
      removed.delete(normalize(e.metadata.renamed_to));
    } else if (e.type === "required_artifact.removed") removed.add(name);
    else removed.delete(name);
  }
  return removed;
}

export function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").replace(/[^a-z0-9 ]/g, "").trim();
}

/** "1.01 ", "4.2) ", "A.3: " or "2. " at the start: an outline label, not part of what is asked. A bare "3 " is kept. */
const LEADING_LABEL = /^\s*\(?(?:(?:[A-Za-z]|\d+)(?:\.\d+)+[.):]?|\d+[.)])\s+(?=\S)/;

/** The key two runs agree on: one window writes "1.01 Describe your company", another "Describe your company". */
export function sameKey(text: string): string {
  // D-407: a kept table matches the same words read before tables were kept.
  // Word's "o" bullets go too, so a row read with them matches the same row read without.
  return normalize(withoutStrayBullets(rowsAsWords(text)).replace(LEADING_LABEL, ""));
}

/** The text without the row's own label in front: the Label column already shows it. */
export function withoutLabel<T extends string | null>(text: T, label: string | null | undefined): T {
  if (!text || !label) return text;
  const t = text.trimStart();
  const l = label.trim();
  if (!l || !t.startsWith(l)) return text;
  // "1.1 Describe" loses its label; "1.10 Describe" and "1.1.2 Describe" are other labels and stay whole.
  const gap = /^[.):]?\s+(?=\S)/.exec(t.slice(l.length));
  return (gap ? t.slice(l.length + gap[0].length) : text) as T;
}

/** XLSX files only: the sheet layouts that hold the answer columns, and the form tables' answer cells (D-592). */
async function sheetsFor(db: Db, package_item_id: string, name: string): Promise<SheetReading> {
  if (!isSpreadsheet(name)) return NO_SHEETS;
  try {
    return await sheetReading(db, package_item_id);
  } catch (err) {
    log.warn("extract", "no sheet layout", { file: name, err });
    return NO_SHEETS;
  }
}
