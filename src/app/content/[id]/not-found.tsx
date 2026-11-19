import { SearchX } from "lucide-react";
import Link from "@/components/ui/link";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame } from "@/components/tsi/page-header";
import { Button } from "@/components/ui/button";

/** A library link that points nowhere, in the same shape as the app's 404. */
export default function ContentItemNotFound() {
  return (
    <PageFrame width="reading">
      <EmptyState
        variant="panel"
        icon={SearchX}
        as="h1"
        title="This library entry is not here"
        body="It may have been removed, or part of the link may be missing."
        action={
          <Button variant="secondary" render={<Link href="/content" />} nativeButton={false}>
            Back to the Library
          </Button>
        }
      />
    </PageFrame>
  );
}
