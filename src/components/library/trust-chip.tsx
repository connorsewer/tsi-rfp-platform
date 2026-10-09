import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Tip } from "@/components/tsi/tip";

/**
 * An entry's trust state, drawn one way wherever it shows: table, narrow row, preview, entry page,
 * search and review lists (design audit B14). Nearly every imported entry is unreviewed, so that
 * state is quiet grey words and the chip marks the ones that differ (LI-13); the word is always
 * shown, so the state never reads as missing (P9).
 */
export function TrustChip({ status, by, title }: { status: string; by?: string | null; title?: string }) {
  const e = encode("trust", status);
  if (status === "imported_unreviewed") return <Tip plain text={title}><span className="text-meta whitespace-nowrap text-tertiary">{e.label}</span></Tip>;
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} by={by} title={title} />;
}
