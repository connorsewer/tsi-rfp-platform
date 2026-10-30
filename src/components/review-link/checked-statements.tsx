import { cn } from "@/lib/utils";
import { STATEMENT_LABEL, type StatementAnswer } from "@/lib/review/statement-words";

const TONE: Record<StatementAnswer, string> = {
  yes: "bg-gov-supports-bg text-gov-supports",
  no: "bg-gov-contradicts-bg text-gov-contradicts",
  change: "bg-gov-unverified-bg text-gov-unverified",
};

/**
 * D-338. Statements as the expert checked them, read-only: Yes, No or Changed beside each, a
 * change with the old words struck through and the expert's words under them, and "Not checked"
 * when they sent words without choosing. The expert's sheet after Send and the writer's view share it.
 */
export function CheckedStatements({ rows }: { rows: ReadonlyArray<{ id: string; text: string; answer: { answer: StatementAnswer; correction: string | null } | null }> }) {
  return (
    <ul className="flex flex-col">
      {rows.map((r) => (
        <li key={r.id} className="flex items-start justify-between gap-3 border-t border-divider py-2.5 first:border-t-0">
          <div className="flex min-w-0 flex-col gap-0.5 font-reading text-reading text-pretty break-words">
            {r.answer?.answer === "change" ? (
              <>
                <s className="text-muted-foreground">{r.text}</s>
                <span>{r.answer.correction}</span>
              </>
            ) : (
              <span>{r.text}</span>
            )}
          </div>
          <span className={cn("inline-flex h-5 shrink-0 items-center rounded-full px-2 text-meta font-medium whitespace-nowrap", r.answer ? TONE[r.answer.answer] : "bg-tag text-tag-foreground")}>
            {r.answer ? STATEMENT_LABEL[r.answer.answer] : "Not checked"}
          </span>
        </li>
      ))}
    </ul>
  );
}
