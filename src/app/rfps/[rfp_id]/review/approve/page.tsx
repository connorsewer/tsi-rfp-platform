import WriteAnswersPage from "../../drafting/page";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "To approve · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * Audit A5-12. Review › To approve: the answers list and answer, opening on the drafts waiting
 * for approval, at Review's own path. A filter chip changes what the list shows, never the stage
 * that is lit. The old Draft › Answers link with `?filter=review` still works.
 */
export default async function ToApprovePage({ params, searchParams }: PageProps<"/rfps/[rfp_id]/review/approve">) {
  await showViewerTimes();
  const query = await searchParams;
  return WriteAnswersPage({ params, searchParams: Promise.resolve({ ...query, view: "approve" }) });
}
