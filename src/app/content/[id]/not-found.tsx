import { SearchX } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame } from "@/components/tsi/page-header";
import { Button } from "@/components/ui/button";

/** Audit IX-02. A library link that points nowhere, in the same shape as the app's 404. */
export default function ContentItemNotFound() {
  return (
    <PageFrame width="pane">
      <EmptyState
        variant="panel"
        icon={<SearchX aria-hidden />}
        as="h1"
        title="This library entry isn't here"
        body="It may have been removed, or the link was copied short."
        action={
          <Button variant="secondary" render={<Link href="/content" />} nativeButton={false}>
            Back to the Library
          </Button>
        }
      />
    </PageFrame>
  );
}
