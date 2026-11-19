import { AssignEverySuggestion, OwnerSuggestionList } from "@/components/library/owner-suggestions";
import { countGrouped } from "@/lib/format/count";
import { topicLabel } from "@/components/library/labels";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { UserRound } from "lucide-react";
import Link from "@/components/ui/link";
import { buttonVariants } from "@/components/ui/button";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { anyoneOnMap, ownerSuggestions } from "@/lib/library/owner-suggest";
import { acceptEverySuggestedOwner, acceptSuggestedOwners, suggestedEntriesFor } from "../actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { WhoCan } from "@/components/shell/who-can";
import { LibraryDownloadItems } from "@/components/library/library-downloads";

export const metadata = { title: "Suggested owners · Library · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-042. Entries with no owner, grouped by the expert the subject-area map names for their topic
 * and line of business. A person assigns each group; an entry can also be assigned on its own page.
 */
export default async function SuggestedOwnersPage() {
  await showViewerTimes();
  // A viewer sees the suggestions; assigning owners is a writer's.
  const canWrite = await seesWriterEdits();
  const db = getDb();
  const s = ownerSuggestions(db);
  // After every suggestion is assigned the map still has people on it; only an empty map sends you to the expert list.
  const mapped = anyoneOnMap(db);
  const uncovered = Object.entries(s.uncovered).sort((a, b) => b[1] - a[1]);
  return (
    <PageFrame width="full">
      <PageHeader
        title="Suggested owners"
        more={<LibraryDownloadItems tab="owners" />}
        meta={
          [
            s.groups.length
              ? `${countGrouped(s.suggested, "entry", "entries")} matched to ${countGrouped(s.groups.length, "expert")} by topic and line of business`
              : uncovered.length
                ? `${countGrouped(uncovered.length, "topic")} with no expert yet`
                : null,
            s.no_topic > 0 ? `${countGrouped(s.no_topic, "entry", "entries")} with no topic yet` : null,
          ]
            .filter(Boolean)
            .join(" · ") || "Nothing to assign"
        }
      />
      {s.groups.length ? (
        <Card id="experts-h" title="By expert" meta={s.groups.length} actions={canWrite && s.groups.length > 1 ? <AssignEverySuggestion count={s.suggested} experts={s.groups.length} accept={acceptEverySuggestedOwner} /> : undefined}>
          <p className="border-b border-divider px-4 py-3 text-meta text-pretty text-muted-foreground">
            Each match comes from the entry&rsquo;s subject area or its first topic on the expert map, so check a group before you assign it. The owner rechecks each entry and gets its review links. Assigning goes on each entry&rsquo;s record under your name.
          </p>
          {canWrite ? (
            <OwnerSuggestionList groups={s.groups} accept={acceptSuggestedOwners} load={suggestedEntriesFor} />
          ) : (
            <div className="p-4">
              <WhoCan action="app/content/actions.ts acceptSuggestedOwners" act="assign owners" />
            </div>
          )}
        </Card>
      ) : !mapped && uncovered.length > 0 ? null : (
        // The topics card below says the same thing and carries the link. With an empty SME map "every entry has an owner" was true only because the map covered nothing.
        <Card id="experts-h" title="By expert" bodyClassName="px-4">
          <EmptyState
            icon={UserRound}
            hue="orchid"
            title={mapped ? "Every entry the expert map covers has an owner." : "No experts on the list for these topics yet."}
            action={mapped ? <TextLink href="/content">Open the Library</TextLink> : <TextLink href="/settings/people">Open the expert list</TextLink>}
          />
        </Card>
      )}
      {uncovered.length > 0 && (
        <Card
          id="unmapped-h"
          title="Topics with no expert"
          // X-9 (PR 6b): with no matches, the page's count line already says "13 topics with no expert yet"; the band doesn't say it twice.
          meta={s.groups.length ? countGrouped(uncovered.length, "topic") : undefined}
          actions={<Link href="/settings/people" className={buttonVariants({ variant: "outline", size: "sm" })}>Open the expert list</Link>}
        >
          <ul className="divide-y divide-divider text-table">
            {uncovered.map(([d, n]) => (
              <li key={d} className="flex items-baseline justify-between gap-3 px-4 py-2">
                <TextLink href={`/content?topic=${encodeURIComponent(d)}`} className="min-w-0 truncate text-table">
                  {topicLabel(d)}
                </TextLink>
                <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{countGrouped(n, "entry", "entries")}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </PageFrame>
  );
}
