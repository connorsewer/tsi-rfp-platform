import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { readChoice } from "@/lib/ai-gateway/judge-read";
import { CITATION_JUDGE_QUESTION, CITATION_OPTIONS, verdictFor } from "@/lib/draft/citation-check";
import { answerSentences, bestPassage, contentWords } from "@/lib/draft/sentences";

/**
 * AI plan phase 2. How often the sentence check reads a sentence the way a person would. A pair is
 * a sentence, a source passage and the right answer. Pairs come from a labeled file (Connor's set)
 * or are built from the library, where the answer is known by construction:
 * - supports: a sentence read against the passage of its own entry it came from;
 * - contradicts: the same sentence with one number changed;
 * - says_nothing: the sentence read against the entry that shares the fewest of its words.
 */

export type Expected = (typeof CITATION_OPTIONS)[number];

export interface EvalPair {
  id: string;
  claim: string;
  source_passage: string;
  expected: Expected;
  /** Where the pair came from: "built:<content_item_id>" or a labeler's name. */
  origin: string;
}

export interface EvalRead extends EvalPair {
  choice: string | null;
  probability: number | null;
  calibrated: boolean | null;
  /** The flag colour this read would put on the answer. */
  verdict: ReturnType<typeof verdictFor> | null;
  error?: string;
}

/** Changes the first number in a sentence to a clearly different one, or returns null. */
export function changeANumber(sentence: string): string | null {
  const m = sentence.match(/(\d[\d,]*)(\.\d+)?/);
  if (!m || m.index === undefined) return null;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  // "more than 50" stays true at 17, so a floor is raised instead of lowered. A year stays a plausible year.
  const floor = /(more than|over|at least|exceeds?|in excess of|upwards of)\s*\$?$/i.test(sentence.slice(0, m.index).trimEnd()) || sentence[m.index + m[0].length] === "+";
  const changed = n >= 1990 && n <= 2100 && !m[2] ? n - 7 : floor ? n * 3 + 1 : n >= 3 ? Math.round(n / 3) : n + 4;
  const text = m[1].includes(",") ? changed.toLocaleString("en-US") : String(changed);
  return `${sentence.slice(0, m.index)}${text}${m[2] ?? ""}${sentence.slice(m.index + m[0].length)}`;
}

/** Builds up to `n` pairs of each kind from library entries, deterministically. */
export function buildPairs(entries: Array<{ id: string; text: string }>, n: number): EvalPair[] {
  const usable = entries.filter((e) => e.text.length > 200).sort((a, b) => a.id.localeCompare(b.id));
  const out: EvalPair[] = [];
  const count = { supports: 0, contradicts: 0, says_nothing: 0 };
  for (const [i, e] of usable.entries()) {
    const sentence = answerSentences(e.text).find((s) => s.split(/\s+/).length >= 8 && s.length < 300);
    if (!sentence) continue;
    const own = bestPassage(sentence, e.text);
    if (count.supports < n) {
      out.push({ id: `s-${e.id}`, claim: sentence, source_passage: own.text, expected: "supports", origin: `built:${e.id}` });
      count.supports++;
    }
    const changed = changeANumber(sentence);
    if (changed && count.contradicts < n) {
      out.push({ id: `c-${e.id}`, claim: changed, source_passage: own.text, expected: "contradicts", origin: `built:${e.id}` });
      count.contradicts++;
    }
    if (count.says_nothing < n) {
      const want = new Set(contentWords(sentence));
      // The entry a few places on that shares the fewest words: unrelated, but still library prose.
      const others = usable.slice(i + 1, i + 30).filter((o) => o.id !== e.id);
      const far = others
        .map((o) => ({ o, hit: contentWords(o.text.slice(0, 900)).filter((w) => want.has(w)).length }))
        .sort((a, b) => a.hit - b.hit)[0];
      if (far) {
        out.push({ id: `n-${e.id}`, claim: sentence, source_passage: far.o.text.slice(0, 900), expected: "says_nothing", origin: `built:${e.id}` });
        count.says_nothing++;
      }
    }
    if (count.supports >= n && count.contradicts >= n && count.says_nothing >= n) break;
  }
  return out;
}

/** Reads every pair with the same question and options the sentence check asks. */
export async function readPairs(
  gateway: Pick<AiGateway, "judge">,
  pairs: EvalPair[],
  opts: { correlation_id: string; accept: number; concurrency?: number },
): Promise<EvalRead[]> {
  const out: EvalRead[] = new Array(pairs.length);
  let next = 0;
  const worker = async () => {
    while (next < pairs.length) {
      const i = next++;
      const p = pairs[i];
      try {
        const result = await gateway.judge({ claim: p.claim, source_passage: p.source_passage }, [CITATION_JUDGE_QUESTION], { rfp_id: null, correlation_id: opts.correlation_id, cache: true, feature: "eval" });
        const answer = readChoice(result, CITATION_JUDGE_QUESTION.id);
        out[i] = {
          ...p,
          choice: answer?.choice ?? null,
          probability: answer?.probability ?? null,
          calibrated: result.calibrated,
          verdict: answer ? verdictFor(answer.choice, answer.probability, opts.accept) : null,
        };
      } catch (err) {
        out[i] = { ...p, choice: null, probability: null, calibrated: null, verdict: null, error: err instanceof Error ? err.message : String(err) };
      }
    }
  };
  await Promise.all(Array.from({ length: opts.concurrency ?? 4 }, worker));
  return out;
}

export interface EvalScore {
  pairs: number;
  failed: number;
  /** Share of reads whose choice matches the expected answer. */
  agreement: number;
  /** expected -> choice -> count. */
  confusion: Record<string, Record<string, number>>;
  /** Of the contradicting sentences, the share flagged red. The number that matters most. */
  red_recall: number;
  /** Of the sentences that are not contradicted, the share wrongly flagged red. */
  false_red: number;
  /** Of the supported sentences, the share shown green (the rest go amber and cost a reviewer's time). */
  green_recall: number;
  /** Of the sentences a source does not support, the share wrongly shown green: the miss a reviewer never sees. */
  false_green: number;
  /** Reads made without Jev. */
  stand_in: number;
}

export function scoreReads(reads: EvalRead[]): EvalScore {
  const ok = reads.filter((r) => r.choice !== null);
  const confusion: EvalScore["confusion"] = {};
  for (const r of ok) {
    confusion[r.expected] ??= {};
    confusion[r.expected][r.choice!] = (confusion[r.expected][r.choice!] ?? 0) + 1;
  }
  const share = (num: number, den: number) => (den ? num / den : 0);
  const contra = ok.filter((r) => r.expected === "contradicts");
  const notContra = ok.filter((r) => r.expected !== "contradicts");
  const supported = ok.filter((r) => r.expected === "supports");
  const notSupported = ok.filter((r) => r.expected !== "supports");
  return {
    pairs: reads.length,
    failed: reads.length - ok.length,
    agreement: share(ok.filter((r) => r.choice === r.expected).length, ok.length),
    confusion,
    red_recall: share(contra.filter((r) => r.verdict === "red").length, contra.length),
    false_red: share(notContra.filter((r) => r.verdict === "red").length, notContra.length),
    green_recall: share(supported.filter((r) => r.verdict === "green").length, supported.length),
    false_green: share(notSupported.filter((r) => r.verdict === "green").length, notSupported.length),
    stand_in: ok.filter((r) => r.calibrated === false).length,
  };
}
