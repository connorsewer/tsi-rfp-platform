import { OwnerSuggestionList } from "@/components/library/owner-suggestions";
import { countGrouped } from "@/lib/format/count";
import { fmt, topicLabel } from "@/components/library/labels";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { getDb } from "@/lib/domain/db";
import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { acceptSuggestedOwners, suggestedEntriesFor } from "../actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { WhoCan } from "@/components/shell/who-can";

export const metadata = { title: "Suggested owners · Library · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * D-042. Entries with no owner, grouped by the expert the subject-area map names for their topic
 * and line of business. A person assigns each group; an entry can also be assigned on its own page.
 */
export default async function SuggestedOwnersPage() {
  await showViewerTimes();
  // A viewer sees the suggestions; assigning owners is a writer's.
  const canWrite = await seesWriterEdits();
  const s = ownerSuggestions(getDb());
  const uncovered = Object.entries(s.uncovered).sort((a, b) => b[1] - a[1]);
  return (
    <PageFrame width="pane">
      <PageHeader
        title="Suggested owners"
        meta={s.groups.length ? `${countGrouped(s.suggested, "entry", "entries")} matched to ${countGrouped(s.groups.length, "expert")} by topic and line of business` : undefined}
      />
      {s.groups.length ? (
        <Card id="experts-h" title="By expert" meta={s.groups.length}>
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
      ) : (
        // With an empty SME map "every entry has an owner" was true only because the map covered nothing.
        <EmptyState
          variant="panel"
          title={
            uncovered.length > 0
              ? "No topic below has an expert on the list yet, so there is nobody to suggest. Add people to the expert list, or assign an entry on its own page."
              : "Every entry the expert map covers has an owner. An entry can also be assigned on its own page."
          }
          action={uncovered.length > 0 ? <TextLink href="/settings/people">Open the expert list</TextLink> : <TextLink href="/content">Open the Library</TextLink>}
        />
      )}
      {(uncovered.length > 0 || s.no_topic > 0) && (
        <Card
          id="unmapped-h"
          title="Not on the expert map"
          meta={s.no_topic > 0 ? `${countGrouped(s.no_topic, "entry", "entries")} with no topic yet` : undefined}
        >
          {uncovered.length > 0 && (
            <div className="flex flex-col gap-2 p-4">
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-table">
                {uncovered.map(([d, n]) => (
                  <li key={d}>
                    <TextLink href={`/content?topic=${encodeURIComponent(d)}`} className="text-table">
                      {topicLabel(d)}
                    </TextLink>{" "}
                    <span className="text-muted-foreground tabular-nums">{fmt(n)}</span>
                  </li>
                ))}
              </ul>
              <p className="text-meta text-muted-foreground">Add someone for these topics to the expert list to get suggestions for them.</p>
            </div>
          )}
        </Card>
      )}
    </PageFrame>
  );
}
