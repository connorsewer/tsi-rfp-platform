import { TextLink } from "@/components/tsi/text-link";

/**
 * D-298, D-332. Triage › Requirements: one quiet line under the count line that says whether the
 * response carries a compliance matrix, and opens Draft › Compliance matrix, where the switch is
 * (rule 6: one act, one home). The words are the Draft tab's own. Draft › Proposal shows the same line.
 */
export function MatrixSwitchLine({ rfpId, on, after, empty, canWrite }: {
  rfpId: string;
  on: boolean;
  after: string | null;
  /** On, but every row is left out: the response shows no matrix (build.ts placeMatrix). */
  empty: boolean;
  /** A viewer can't include one, so its link only shows the page. */
  canWrite: boolean;
}) {
  return (
    <p className="text-table text-pretty text-muted-foreground">
      {!on ? "No compliance matrix in the response." : empty ? "The compliance matrix is on, but every row is left out, so the response has none." : `Compliance matrix in the response, placed ${after ? `after ${after}` : "at the end"}.`}{" "}
      <TextLink inline href={`/rfps/${rfpId}/drafting/matrix`} className="pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
        {on ? "Open it" : canWrite ? "Include one" : "See what it would show"}
      </TextLink>
    </p>
  );
}
