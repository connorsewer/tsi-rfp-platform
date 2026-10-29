import { TRUST_WORDS } from "@/lib/tsi/governance-map";

const NOT_REVIEWED = new Set(["imported_unreviewed", "review_needed"]);
const standing = (status: string) => (NOT_REVIEWED.has(status) ? "imported_unreviewed" : status);

/** Whether a source's chip would say the same as the usual standing's line. */
export const sameStanding = (status: string, usual: string) => standing(status) === standing(usual);

/**
 * The expert page's sources say their standing once, not once per source (Design, #778): the status most
 * of them share is said in one neutral line, and a chip marks only a source that differs. Approved is the
 * norm when nothing is shared by most, and approved needs no line.
 */
export function usualTrust(sources: ReadonlyArray<{ trust_status: string }>): string {
  const counts = new Map<string, number>();
  // Unreviewed and in review both say no one has reviewed it yet, so they count as one standing.
  for (const s of sources) counts.set(standing(s.trust_status), (counts.get(standing(s.trust_status)) ?? 0) + 1);
  const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ["approved_trusted", 0];
  return n * 2 > sources.length ? top : "approved_trusted";
}

/** The one line for the usual status, or null when it is approved. */
export function trustLine(sources: ReadonlyArray<{ trust_status: string }>): string | null {
  const usual = usualTrust(sources);
  if (usual === "approved_trusted") return null;
  const all = sources.every((s) => sameStanding(s.trust_status, usual));
  if (NOT_REVIEWED.has(usual)) return all ? (sources.length === 1 ? "This source has not been reviewed yet." : "None of these sources has been reviewed yet.") : "Most of these sources have not been reviewed yet.";
  return `${all ? (sources.length === 1 ? "This source is" : "All of these sources are") : "Most of these sources are"} marked “${TRUST_WORDS[usual] ?? usual}”.`;
}
