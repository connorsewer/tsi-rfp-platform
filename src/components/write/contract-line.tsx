import Link from "next/link";
import type { ContractTerm, Position } from "@/lib/write/contract-positions";

export const POSITION_WORDS: Record<Position, string> = {
  exception: "took an exception",
  accepted: "accepted it",
  stated: "answered it",
};

const ended = (o: string | null) => (o === "won" ? ", won" : o === "lost" ? ", lost" : "");

/**
 * D-036. One line under a question that asks about a contract term TSI has answered before:
 * the last position, who approved it and how that bid ended. Nothing shows for a term with no
 * history, and nothing is copied: legal exceptions stay a person's call.
 */
export function ContractLine({ term }: { term: ContractTerm }) {
  const last = term.last;
  if (!last) return null;
  const others = term.earlier - 1;
  return (
    <p className="mt-1 text-table text-pretty text-muted-foreground">
      <span className="font-semibold text-foreground">{term.clause.label}.</span> Last time TSI {POSITION_WORDS[last.position]} (
      <Link href={`/rfps/${last.rfp_id}/drafting?requirement=${last.requirement_id}`} className="text-link underline-offset-2 hover:underline outline-none focus-visible:focus-ring rounded-xs">
        {last.rfp_label}
        {last.label ? ` ${last.label}` : ""}
      </Link>
      {last.approved_by ? `, approved by ${last.approved_by}` : ""}
      {ended(last.outcome)}
      {others > 0 ? `; ${others} earlier ${others === 1 ? "answer" : "answers"}, ${term.exceptions} with an exception` : ""}): &ldquo;{last.excerpt}&rdquo;
    </p>
  );
}
