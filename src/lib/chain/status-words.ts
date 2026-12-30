import { count } from "@/lib/format/count";
import type { ChainJob, ChainProgress, ChainStatus } from "./status";
import type { StepKind } from "./steps";

/**
 * The status line's words, from `chainStatus`. Pure, so the line (a client component),
 * Fields and The RFP drawer all say the same thing from the same read.
 */

/** Everything the AI is doing on this RFP, as the line says it: "Reading the RFP again · Checking 3 answers". */
export function workingWords(s: Pick<ChainStatus, "running" | "drafting" | "checking">): string | null {
  const parts = [s.running?.message, s.drafting, s.checking ? `Checking ${count(s.checking, "answer")}` : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** The steps that read the package. */
const READ_KINDS: readonly StepKind[] = ["inventory", "extraction", "reread"];

/** The package read running now, or one that stopped and is still on the line. */
export function packageRead(s: Pick<ChainStatus, "running" | "failed">): ChainJob | null {
  if (s.running && READ_KINDS.includes(s.running.kind)) return s.running;
  if (s.failed && READ_KINDS.includes(s.failed.kind)) return s.failed;
  return null;
}

/**
 * D-557. Whether anything a page shows has moved while a step runs: which steps exist and how each stands, the
 * drafting count, which runs draft and check answers, and the step that stopped. A step's progress words are left out: they
 * change the line, not the page.
 */
export function chainPageKey(p: ChainProgress): string {
  return JSON.stringify([p.jobs.map((j) => [j.job_id, j.status]), p.drafting, p.runs, p.failed?.job_id ?? null]);
}
