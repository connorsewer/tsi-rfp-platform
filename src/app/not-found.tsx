import { SearchX } from "lucide-react";
import Link from "next/link";
import { SearchInstead } from "@/components/shell/search-instead";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame } from "@/components/tsi/page-header";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Not found · TSI RFX" };

/** Audit T-13. A link that points nowhere: say so, then offer search and Today. */
export default function NotFound() {
  return (
    <PageFrame width="pane">
      <EmptyState
        variant="panel"
        icon={<SearchX aria-hidden />}
        as="h1"
        title={<>There&rsquo;s nothing at this address</>}
        body="The RFP, answer or page may have been removed, or the link was copied short. Search for it, or start from Today."
        action={
          <span className="flex items-center gap-2">
            <SearchInstead />
            <Button variant="secondary" render={<Link href="/today" />} nativeButton={false}>
              Go to Today
            </Button>
          </span>
        }
      />
    </PageFrame>
  );
}
