import { formatDateTime } from "@/components/rfp/dates";
import { StatePill } from "@/components/tsi/state-pill";
import { REVIEWER_ACTION_LABEL, type ReviewerAction } from "@/lib/review/review-links";
import { WithdrawLinkButton } from "./withdraw-link-button";

export interface ReviewLinkRow {
  review_id: string;
  reviewer: string;
  department: string | null;
  answerLabel: string;
  target_type?: string;
  version: number | null;
  shownStatus: "open" | "completed" | "revoked" | "expired";
  expires_at: string;
  completed_at: string | null;
  action: string | null;
  reason: string | null;
}

const STATUS_WORD = { open: "Open", completed: "Recorded", revoked: "Withdrawn", expired: "Expired" } as const;

/** D-018 on Write › SME questions: every review link on this RFP, and withdraw for the open ones. */
export function ReviewLinksPanel({ rows, withdraw }: { rows: ReviewLinkRow[]; withdraw: (review_id: string) => Promise<{ ok: boolean; message: string }> }) {
  return (
    <section aria-labelledby="links-h" className="mb-5 rounded-md border border-border bg-surface">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
        <h2 id="links-h" className="text-[13px] font-semibold">
          Review links <span className="font-normal text-tertiary tabular-nums">{rows.length}</span>
        </h2>
        <p className="text-xs text-muted-foreground">Made from Ask an expert on an answer. Nothing sends; each link opens one answer version for one person.</p>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-[13px] text-muted-foreground">No review links yet.</p>
      ) : (
        <table className="w-full text-[13px]">
          <thead>
            <tr className="border-b border-border text-xs text-muted-foreground">
              <th className="px-4 py-2 font-medium">Reviewer</th>
              <th className="px-4 py-2 font-medium">Answer</th>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.review_id} className="border-b border-border align-top last:border-0">
                <td className="px-4 py-2.5">
                  {r.reviewer}
                  {r.department && <span className="block text-xs text-muted-foreground">{r.department}</span>}
                </td>
                <td className="px-4 py-2.5">
                  <span className="font-mono text-xs">{r.answerLabel}</span>
                  {r.version !== null && <span className="text-muted-foreground"> · version {r.version}</span>}
                </td>
                <td className="px-4 py-2.5">
                  <StatePill state={r.shownStatus} done={r.shownStatus !== "open"}>
                    {STATUS_WORD[r.shownStatus]}
                  </StatePill>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {r.shownStatus === "completed"
                      ? `${r.target_type === "sme_question" ? "Answered" : (REVIEWER_ACTION_LABEL[r.action as ReviewerAction] ?? "Reviewed")}, ${formatDateTime(r.completed_at)}`
                      : r.shownStatus === "open"
                        ? `Stops working ${formatDateTime(r.expires_at)}`
                        : null}
                  </span>
                  {r.reason && <span className="mt-0.5 block text-xs text-pretty text-muted-foreground">&ldquo;{r.reason}&rdquo;</span>}
                </td>
                <td className="px-4 py-2.5 text-right">{r.shownStatus === "open" && <WithdrawLinkButton reviewId={r.review_id} withdraw={withdraw} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
