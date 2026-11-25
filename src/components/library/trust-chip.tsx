import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Tip } from "@/components/tsi/tip";
import { sentBeforeTip, type SentBeforeMark } from "@/lib/library/sent-before-words";

/**
 * An entry's trust state, drawn one way wherever it shows: table, narrow row, preview, entry page,
 * search and review lists. Nearly every imported entry is unreviewed, so that
 * state is quiet grey words and the chip marks the ones that differ; the word is always
 * shown, so the state never reads as missing.
 *
 * D-378 PR 2: an unreviewed entry TSI sent word for word in 2 or more bids this year reads "Sent before" in
 * place of "Unreviewed", in a quiet grey outline (never green: it is not approved), and the tip names the bids.
 */
export function TrustChip({ status, by, title, sent }: { status: string; by?: string | null; title?: string; sent?: SentBeforeMark | null }) {
  const e = encode("trust", status);
  if (status === "imported_unreviewed" && sent)
    return (
      <Tip plain text={title ?? sentBeforeTip(sent)}>
        <span className="rounded-full border border-border px-1.5 text-meta whitespace-nowrap text-muted-foreground">Sent before</span>
      </Tip>
    );
  if (status === "imported_unreviewed") return <Tip plain text={title}><span className="text-meta whitespace-nowrap text-tertiary">{e.label}</span></Tip>;
  return <GovernanceChip family={e.family} label={e.label} icon={e.icon} by={by} title={title} />;
}
