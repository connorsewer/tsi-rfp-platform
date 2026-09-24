import { InboxRead, InboxReview } from "@/components/library/inbox-review";
import { countGrouped } from "@/lib/format/count";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { libraryInbox } from "@/lib/library/inbox";
import { decideInboxCandidate, readInboxWithJev } from "../actions";

export const metadata = { title: "From RFPs · Library · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * D-028. Answers approved on RFPs and answers SMEs sent, offered back to the library. A person
 * adds each one, updates the close entry with it, or dismisses it. Nothing enters on its own.
 */
export default function LibraryInboxPage() {
  const { open, unread, in_library } = libraryInbox(getDb());
  return (
    <PageFrame width="pane">
      <PageHeader
        title="Answers from RFPs"
        meta={
          open.length || in_library ? (
            <>
              {open.length ? `${countGrouped(open.length, "answer")} to decide` : "Nothing to decide"}
              {in_library > 0 && ` · ${countGrouped(in_library, "approved answer")} already in the library word for word`}
            </>
          ) : undefined
        }
      />
      {open.length ? (
        <>
          <InboxRead unread={unread} read={readInboxWithJev} />
          <InboxReview candidates={open} decide={decideInboxCandidate} />
          <p className="text-meta text-tertiary">Adding an answer starts it unreviewed. Updating an approved entry sends it back to review.</p>
        </>
      ) : (
        <EmptyState
          variant="panel"
          title="Nothing waiting"
          body="Answers land here once they're approved on an RFP or an SME replies, so the next draft can start from them."
          action={<TextLink href="/content">Open the Library</TextLink>}
        />
      )}
    </PageFrame>
  );
}
