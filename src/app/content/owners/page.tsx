import Link from "next/link";
import { OwnerSuggestionList } from "@/components/library/owner-suggestions";
import { fmt, topicLabel } from "@/components/library/labels";
import { getDb } from "@/lib/domain/db";
import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { acceptSuggestedOwners } from "../actions";

export const metadata = { title: "Suggested owners · Library · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * D-041. Entries with no owner, grouped by the SME the subject-area map names for their topic
 * and line of business. A person assigns each group; an entry can also be assigned on its own page.
 */
export default function SuggestedOwnersPage() {
  const s = ownerSuggestions(getDb());
  const uncovered = Object.entries(s.uncovered).sort((a, b) => b[1] - a[1]);
  return (
    <div className="flex max-w-[76ch] flex-col gap-3">
      <div>
        <h1 className="text-lg leading-6 font-semibold tracking-[-0.005em]">Suggested owners</h1>
        <p className="text-[13px] text-pretty text-muted-foreground">
          Entries with no owner, matched to the SME the subject-area map names for their topic and line of business. The owner rechecks the entry and gets its review links. Assigning goes on each
          entry&rsquo;s record under your name.
        </p>
      </div>
      {s.groups.length ? (
        <OwnerSuggestionList groups={s.groups} accept={acceptSuggestedOwners} />
      ) : (
        <div className="rounded-md border border-dashed border-border-strong bg-surface px-6 py-10 text-center">
          <p className="text-sm">No suggestions right now. Every entry the map covers has an owner.</p>
          <Link href="/content" className="mt-2 inline-block text-[13px] text-link hover:underline">
            Open the Library
          </Link>
        </div>
      )}
      {(uncovered.length > 0 || s.no_topic > 0) && (
        <p className="text-xs text-pretty text-tertiary">
          {uncovered.length > 0 &&
            `Nobody on the map for ${uncovered.map(([d, n]) => `${topicLabel(d).toLowerCase()} (${fmt(n)})`).join(", ")}; add them to the SME list to cover these. `}
          {s.no_topic > 0 && `${fmt(s.no_topic)} ${s.no_topic === 1 ? "entry has" : "entries have"} no topic yet, so no suggestion.`}
        </p>
      )}
    </div>
  );
}
