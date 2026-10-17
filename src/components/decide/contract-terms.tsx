import { POSITION_WORDS } from "@/components/write/contract-line";
import type { ContractTerm } from "@/lib/write/contract-positions";
import { TextLink, LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

const ended = (o: string | null) => (o === "won" ? ", won" : o === "lost" ? ", lost" : "");

/**
 * D-036. Decide › Risk: the contract terms this RFP asks TSI to accept, each beside the position
 * TSI took on the same term before and who approved it. Legal still decides; a term TSI hasn't
 * answered before says so. D-121: the exceptions table many RFPs ask for downloads prepared
 * from those positions, with the decision columns left for legal.
 */
export function ContractTermsList({ rfpId, terms }: { rfpId: string; terms: ContractTerm[] }) {
  if (!terms.length) return null;
  const known = terms.filter((t) => t.last);
  const fresh = terms.filter((t) => !t.last);
  return (
    <div className="relative mt-3 border-t border-border pt-3">
      {/* Beside the summary, not inside it: a link inside a summary is a control nested in a control. */}
      <a href={`/rfps/${rfpId}/decision/exceptions`} className={cn(LINK_INLINE, "absolute top-3 right-0 text-meta")}>
        Download exceptions table
      </a>
      <details className="group/terms flex flex-col gap-1.5">
        <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2 rounded-xs pr-44 text-table outline-none focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
          <span className="font-semibold">Contract terms</span>
          <span className="text-muted-foreground">· {known.length === terms.length ? `TSI has taken a position on all ${terms.length} before` : `${known.length} of ${terms.length} answered before`}</span>
          <span className="prose-link text-meta group-open/terms:hidden">Show</span>
          <span className="prose-link hidden text-meta group-open/terms:inline">Hide</span>
        </summary>
        {known.length > 0 && (
          <ul className="mt-1.5 flex flex-col gap-1 text-table">
            {known.map((t) => (
              <li key={t.requirement_id} className="flex gap-3">
                <TextLink href={`/rfps/${rfpId}/drafting?requirement=${t.requirement_id}`} className="w-12 shrink-0 font-mono">
                  {t.label ?? "Term"}
                </TextLink>
                <span className="min-w-0 flex-1 text-pretty">
                  {t.clause.label}
                  <span className="text-muted-foreground">
                    : last time TSI {POSITION_WORDS[t.last!.position]} on {t.last!.rfp_label}
                    {t.last!.approved_by ? `, approved by ${t.last!.approved_by}` : ""}
                    {ended(t.last!.outcome)}
                    {t.exceptions > 0 && t.last!.position !== "exception" ? ` (an exception ${t.exceptions === 1 ? "once" : `${t.exceptions} times`} before)` : ""}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {fresh.length > 0 && (
          <p className="text-table text-pretty text-muted-foreground">
            No approved answer on file yet for {fresh.map((t) => `${t.clause.label.charAt(0).toLowerCase()}${t.clause.label.slice(1)}${t.label ? ` (${t.label})` : ""}`).join(", ")}.
          </p>
        )}
      </details>
    </div>
  );
}
