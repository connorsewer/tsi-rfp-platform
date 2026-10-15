import { ChevronRight } from "lucide-react";
import type { LeadIn } from "@/lib/write/lead-in";

/**
 * D-208. The RFP's words above a question, read only: the lead-in the question makes sense
 * with. It sits closed to a line, so a long one doesn't push the answer down, and it is never
 * answered, copied into the response or exported.
 */
export function LeadInNote({ rows, className, open }: { rows: readonly LeadIn[]; className?: string; open?: boolean }) {
  if (rows.length === 0) return null;
  const first = rows[0].text.replace(/\s+/g, " ");
  return (
    <details open={open} className={`group/lead min-w-0 text-meta text-muted-foreground ${className ?? ""}`}>
      <summary className="flex cursor-pointer items-baseline gap-1 rounded-xs outline-none select-none focus-visible:focus-ring">
        <ChevronRight aria-hidden className="size-3 shrink-0 translate-y-0.5 text-tertiary transition-transform group-open/lead:rotate-90" />
        <span className="mr-1 shrink-0 font-semibold text-tertiary">From the RFP</span>
        <span className="truncate group-open/lead:hidden">{first}</span>
      </summary>
      <div className="mt-1 flex flex-col gap-1 border-l-2 border-border pl-3">
        {rows.map((r) => (
          <p key={r.requirement_id} className="text-pretty">
            {r.label && <span className="mr-2 font-mono tabular-nums text-tertiary">{r.label}</span>}
            {r.text.replace(/\s+/g, " ")}
          </p>
        ))}
      </div>
    </details>
  );
}
