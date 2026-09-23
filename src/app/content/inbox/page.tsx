import Link from "next/link";
import { InboxReview } from "@/components/library/inbox-review";
import { getDb } from "@/lib/domain/db";
import { libraryInbox } from "@/lib/library/inbox";
import { decideInboxCandidate } from "../actions";

export const metadata = { title: "Inbox · Library · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * D-028. Answers approved on RFPs and answers SMEs sent, offered back to the library. A person
 * adds each one, updates the close entry with it, or dismisses it. Nothing enters on its own.
 */
export default function LibraryInboxPage() {
  const { open, in_library } = libraryInbox(getDb());
  return (
    <div className="flex max-w-[76ch] flex-col gap-3">
      <div>
        <h1 className="text-lg leading-6 font-semibold tracking-[-0.005em]">Inbox</h1>
        <p className="text-[13px] text-pretty text-muted-foreground">
          Answers approved on an RFP and answers SMEs sent, so the next draft starts from them. Adding one starts it unreviewed; updating an approved entry sends it back to review.
          {in_library > 0 && ` ${in_library} approved ${in_library === 1 ? "answer is" : "answers are"} already in the library word for word.`}
        </p>
      </div>
      {open.length ? (
        <InboxReview candidates={open} decide={decideInboxCandidate} />
      ) : (
        <div className="rounded-md border border-dashed border-border-strong bg-surface px-6 py-10 text-center">
          <p className="text-sm">Nothing waiting. Answers land here once they&rsquo;re approved on an RFP or an SME replies.</p>
          <Link href="/content" className="mt-2 inline-block text-[13px] text-link hover:underline">
            Open the Library
          </Link>
        </div>
      )}
    </div>
  );
}
