import { count } from "@/lib/format/count";
import type { ChainJob, ChainStatus } from "./status";
import type { StepKind } from "./steps";

/**
 * A5-08. The status line's words, from `chainStatus`. Pure, so the line (a client component),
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
