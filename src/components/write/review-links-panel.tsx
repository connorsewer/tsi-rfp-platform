import { formatDateTime } from "@/components/rfp/dates";
import { SectionHeading } from "@/components/tsi/page-header";
import { StatePill } from "@/components/tsi/state-pill";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
    <section aria-labelledby="links-h" className="flex flex-col gap-3">
      <SectionHeading id="links-h" title="Review links" meta={rows.length} />
      {rows.length === 0 ? (
        <p className="border-t border-border pt-3 text-table text-muted-foreground">No review links yet. Ask an expert from an answer to make one.</p>
      ) : (
        <div className="border-t border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reviewer</TableHead>
                <TableHead>On</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.review_id} className="align-top">
                  <TableCell className="py-2">
                    {r.reviewer}
                    {r.department && <span className="block text-meta text-muted-foreground">{r.department}</span>}
                  </TableCell>
                  <TableCell className="py-2 whitespace-nowrap">
                    {r.answerLabel}
                    {r.version !== null && <span className="block text-meta text-muted-foreground">Version {r.version}</span>}
                  </TableCell>
                  <TableCell className="py-2">
                    {/* The usual end state reads as words; only an open link, still waiting on someone, gets a pill. */}
                    {r.shownStatus === "open" ? <StatePill state="open">{STATUS_WORD.open}</StatePill> : <span className="text-muted-foreground">{STATUS_WORD[r.shownStatus]}</span>}
                    <span className="mt-0.5 block text-meta text-muted-foreground">
                      {r.shownStatus === "completed"
                        ? `${r.target_type === "sme_question" ? "Answered" : (REVIEWER_ACTION_LABEL[r.action as ReviewerAction] ?? "Reviewed")}, ${formatDateTime(r.completed_at)}`
                        : r.shownStatus === "open"
                          ? `Stops working ${formatDateTime(r.expires_at)}`
                          : null}
                    </span>
                    {r.reason && <span className="mt-0.5 block text-meta text-pretty text-muted-foreground">&ldquo;{r.reason}&rdquo;</span>}
                  </TableCell>
                  <TableCell className="py-2 text-right">{r.shownStatus === "open" && <WithdrawLinkButton reviewId={r.review_id} reviewer={r.reviewer} withdraw={withdraw} />}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
