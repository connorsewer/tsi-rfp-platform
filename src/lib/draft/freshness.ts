import type { Db } from "@/lib/domain/db";
import type { AiGateway, TokenUsage } from "@/lib/ai-gateway/contracts";
import { policy } from "@/config/policy";
import { STALE_TEXT_CHARS } from "@/lib/library/staleness";
import { readStaleness, type StaleRead } from "@/lib/library/stale-read";

/**
 * D-034. Jev reads each source a draft cites (the frozen slice the drafter read) as current or
 * likely stale. A stale read at or above `policy.drafting.stale_read_accept` lowers the draft's freshness to that
 * read, which routes it to the content owner, and names the source in an amber flag. Below
 * the line the drafter's number stands: only a decisive read moves it, so a sound answer
 * never shows a low freshness it didn't earn.
 *
 * Checked live on 16 library-style passages before building: every stale one (a 2022 SOC 2
 * period, a 2021 headcount, a 2023 insurance certificate, a 2022 account team) read 0.99 to
 * 1.00; every current one read 0.01 to 0.78, including "founded in 1970" (0.23) and an
 * undated client count (0.74). The tagging pass's out-of-date question misread those two
 * (0.81 on the founding year); since A-05 the tagging pass asks this one instead.
 */

/** Characters of each source the judge reads: the start of drafting's frozen slice. */
const SOURCE_CHARS = STALE_TEXT_CHARS;

export type { StaleRead };

export interface StaleCheck {
  /** Sources read stale at or above the line. */
  stale: StaleRead[];
  usages: TokenUsage[];
}

/** A-05: the library's one out-of-date read (library/staleness.ts), asked of each cited source. */
export async function staleCheck(
  db: Db,
  gateway: Pick<AiGateway, "judge">,
  sources: Array<{ source_id: string; text: string }>,
  opts: { rfp_id: string | null; correlation_id: string },
): Promise<StaleCheck> {
  const accept = policy.drafting.stale_read_accept.value;
  const { reads, usages } = await readStaleness(db, gateway, sources.map((s) => ({ ...s, text: s.text.slice(0, SOURCE_CHARS) })), opts);
  return { stale: reads.filter((r) => r.probability >= accept), usages };
}
