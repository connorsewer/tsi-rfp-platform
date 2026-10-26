import { SearchX } from "lucide-react";
import { CrumbName } from "@/components/shell/crumb-name";
import { BackToSection } from "@/components/shell/back-to-section";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame } from "@/components/tsi/page-header";

export const metadata = { title: "Not found · Signet" };

export default function NotFound() {
  return (
    <PageFrame width="reading">
      {/* The top-bar crumb reads "<section> › Not found", as any page names itself. */}
      <CrumbName name="Not found" />
      <EmptyState
        variant="panel"
        icon={SearchX}
        as="h1"
        title={<>There&rsquo;s nothing at this address</>}
        body="It may have been removed, or part of the link may be missing."
        action={<BackToSection />}
      />
    </PageFrame>
  );
}
