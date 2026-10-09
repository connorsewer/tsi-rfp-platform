import { SearchX } from "lucide-react";
import { BackToSection } from "@/components/shell/back-to-section";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame } from "@/components/tsi/page-header";

export const metadata = { title: "Not found · TSI RFX" };

/** Audit T-13, B12. A link that points nowhere: say so, then offer the way back to its section. */
export default function NotFound() {
  return (
    <PageFrame width="pane">
      <EmptyState
        variant="panel"
        icon={<SearchX aria-hidden />}
        as="h1"
        title={<>There&rsquo;s nothing at this address</>}
        body="It may have been removed, or the link was copied short."
        action={<BackToSection />}
      />
    </PageFrame>
  );
}
