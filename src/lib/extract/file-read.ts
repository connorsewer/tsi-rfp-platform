import { log } from "@/lib/log/logger";
import type { AiRunResult, AiTask } from "@/lib/ai-gateway/contracts";
import { GenerateError } from "@/lib/ai-gateway/gateway";
import type { PassageClass } from "@/lib/ai-gateway/task-schemas";
import { requirementClassifierTask } from "@/lib/ai-gateway/tasks/requirement-classifier";
import { questionCheckerTask } from "@/lib/ai-gateway/tasks/question-checker";
import { allSettledThenThrow } from "@/lib/concurrency";
import { checkClasses, checkKinds, openHeading, parts, renderPart, shortId, type InForce, type PassageRow } from "./passage-read";

/**
 * The model's two reads of one file for the requirements read (`decomposeRequirements`), apart from
 * the rows it writes. The first read (AI-TASK-036) is a chain: each part is shown the headings the
 * parts before it found, and may name one as a passage's parent, so a file's parts are asked in order.
 * The second read (AI-TASK-037) shows each part on its own, so its parts are asked together (D-635).
 * Nothing here writes; the caller writes each file's rows in file order.
 */

/** A failed or declined part is asked once more for the passages it left out. */
const TRIES = 2;
const SECOND_READ_PART = 200;

/** The model calls one file's read makes when every part is answered: the first read's parts, then the second read's. */
export const plannedCalls = (candidates: PassageRow[]): number => (candidates.length ? parts(candidates).length + parts(candidates, { maxPassages: SECOND_READ_PART }).length : 0);

/** One model call. `chain`: the call is the next step of a file's first read, which every later part of that file waits on. */
export type Ask = <I, O>(task: AiTask<I, O>, input: I, chain: boolean) => Promise<AiRunResult<O>>;

export interface FileRead {
  /** What the first read said each passage is, by short id. */
  classes: Map<string, PassageClass>;
  /** The run that said it. */
  runOf: Map<string, string>;
  artifacts: Array<{ name: string; ids: string[]; ai_run_id: string }>;
  /** What the second read said each passage is, by short id. */
  second: Map<string, string>;
  /** Answers that named a passage the part didn't hold, or answered one twice. */
  refused: number;
  /** D-633: passages of a part the provider broke off on (`passage_id`s). A re-read keeps the rows that hold them. */
  brokenOff: Set<string>;
  /** The last provider failure the read absorbed. */
  lastLoss?: GenerateError;
}

/**
 * D-633. Reads each part. A part whose call the provider broke off (no answer in time, an error, an
 * answer that never fit) is read again as two halves: a shorter prompt is a new call that often finishes
 * where the whole one did not. A half that fails again goes to `lost`, so its passages are counted not
 * read and the read goes on. A spend refusal still stops the read. Returns the last failure it
 * absorbed, so a read the provider answered nowhere can still fail as one.
 *
 * In order by default: a part, its halves, then the next part. `together` (D-635) asks every part at
 * once, for parts that don't read each other's answers, and settles them all before it throws.
 */
export async function inHalves(all: PassageRow[][], lost: (part: PassageRow[]) => void, read: (part: PassageRow[]) => Promise<void>, opts: { together?: boolean } = {}): Promise<GenerateError | undefined> {
  let last: GenerateError | undefined;
  const each = async (group: PassageRow[][], half: boolean) => {
    if (opts.together) await allSettledThenThrow(group.map((part) => one(part, half)));
    else for (const part of group) await one(part, half);
  };
  const one = async (part: PassageRow[], half: boolean): Promise<void> => {
    try {
      await read(part);
    } catch (err) {
      if (!(err instanceof GenerateError)) throw err;
      if (half || part.length < 2) {
        last = err;
        log.warn("extract", "part not read", { passages: part.length, half, err: err.message });
        lost(part);
        return;
      }
      const mid = Math.ceil(part.length / 2);
      await each([part.slice(0, mid), part.slice(mid)], true);
    }
  };
  await each(all, false);
  return last;
}

/** Both reads of one file's `candidates` (its passages that aren't page furniture), every call through `ask`. */
export async function readFile(item: { package_item_id: string; name: string; document_type: string }, candidates: PassageRow[], ask: Ask): Promise<FileRead> {
  const file = { name: item.name, type: item.document_type };
  const passages = (part: PassageRow[], inForce: InForce[]) => ({ source_object_type: "package_item" as const, source_object_id: item.package_item_id, text: renderPart(part, inForce) });
  const read: FileRead = { classes: new Map(), runOf: new Map(), artifacts: [], second: new Map(), refused: 0, brokenOff: new Set() };
  const { classes, second } = read;
  const absorbed = (loss: GenerateError | undefined) => {
    if (loss) read.lastLoss = loss;
  };

  // The first read: what each passage is, part by part, with the headings in force carried over.
  // A part asked again is only one the model answered but left passages out of: a call that failed
  // whole failed after the gateway's own retries, and asking the same prompt again buys nothing.
  // A call the provider broke off is asked again in halves instead (inHalves).
  let inForce: InForce[] = [];
  const failed = new Set<string>();
  const lost = (part: PassageRow[]) => {
    for (const p of part) failed.add(shortId(p));
  };
  const lostToProvider = (part: PassageRow[]) => {
    lost(part);
    for (const p of part) read.brokenOff.add(p.passage_id);
  };
  let left = candidates;
  for (let attempt = 0; attempt < TRIES && left.length; attempt++) {
    absorbed(
      await inHalves(parts(left), lostToProvider, async (part) => {
        const ids = part.map(shortId);
        const text = new Map(part.map((p) => [shortId(p), p.text] as const));
        const above = new Set(inForce.map((h) => h.id));
        const run = await ask(requirementClassifierTask, { file, passage_ids: ids, passages: passages(part, inForce) }, true);
        const out = run.output;
        if (out.status !== "ok" || !out.result) return lost(part);
        const checked = checkClasses(ids, above, out.result.passages, new Map(part.map((p) => [shortId(p), p.label] as const)));
        read.refused += checked.refused;
        for (const id of ids) {
          const c = checked.accepted.get(id);
          if (!c) continue;
          classes.set(id, c);
          read.runOf.set(id, run.ai_run_id);
          if (c.kind === "heading") inForce = openHeading(inForce, { id, level: c.heading_level ?? 1, text: text.get(id)!.slice(0, 160) });
        }
        for (const a of out.result.required_artifacts) {
          const named = a.passages.filter((id) => ids.includes(id));
          read.refused += a.passages.length - named.length;
          read.artifacts.push({ name: a.name, ids: named, ai_run_id: run.ai_run_id });
        }
      }),
    );
    left = left.filter((p) => !classes.has(shortId(p)) && !failed.has(shortId(p)));
  }

  // The second read, on its own: which passages the response must answer. It reads every passage the
  // first read answered for, so one the first read called furniture or a heading still becomes a row
  // when the second read calls it a question.
  let toCheck = candidates.filter((p) => classes.has(shortId(p)));
  const checkFailed = new Set<string>();
  const checkLost = (part: PassageRow[]) => {
    for (const p of part) checkFailed.add(shortId(p));
  };
  for (let attempt = 0; attempt < TRIES && toCheck.length; attempt++) {
    absorbed(
      await inHalves(
        parts(toCheck, { maxPassages: SECOND_READ_PART }),
        checkLost,
        async (part) => {
          const ids = part.map(shortId);
          const run = await ask(questionCheckerTask, { file, passage_ids: ids, passages: passages(part, []) }, false);
          const out = run.output;
          if (out.status !== "ok" || !out.result) return checkLost(part);
          const checked = checkKinds(ids, out.result.passages);
          read.refused += checked.refused;
          for (const [id, a] of checked.accepted) second.set(id, a.kind);
        },
        { together: true },
      ),
    );
    toCheck = toCheck.filter((p) => !second.has(shortId(p)) && !checkFailed.has(shortId(p)));
  }
  return read;
}
