import { BookOpen } from "lucide-react";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { PLACE_HUE } from "@/lib/design/identity";

/** `flush`: the body is rows or a table that runs to the card's edges, split by `divider`. */
export type DetailSection = { id: string; title: string; count?: number; body: React.ReactNode; flush?: boolean };

/**
 * The entry reads as one page. The answer comes first, then only the
 * sections that have something in them; the empty ones share one empty state at the foot
 * instead of each being a tab that opens onto "No … yet". D-206: each section is a card with its
 * header band, and what the entry is (owner, tags, review and use) is the properties card beside them.
 * The answer is the first card, titled by `contentTitle` ("Answer", or "Document" for a file on a shelf).
 */
export function DetailPage({
  content,
  contentTitle = "Answer",
  sections,
  empty,
  side,
}: {
  content: React.ReactNode;
  contentTitle?: string;
  sections: DetailSection[];
  /** What has nothing recorded yet, in words: "No sources or trust decisions recorded yet." */
  empty?: string | null;
  side?: React.ReactNode;
}) {
  return (
    <div className="@container">
      <div className="grid grid-cols-[minmax(0,1fr)_300px] items-start gap-card-gap @max-4xl:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-card-gap">
          <Card id="answer-h" title={contentTitle} bodyClassName="p-4 @4xl:px-5">
            {content}
          </Card>
          {sections.map((s) => (
            <Card key={s.id} id={`${s.id}-h`} title={s.title} meta={s.count ? s.count : undefined} bodyClassName={s.flush ? undefined : "p-4"}>
              {s.body}
            </Card>
          ))}
          {empty && <EmptyState icon={BookOpen} hue={PLACE_HUE.library} className="py-0" title={empty} />}
        </div>
        {side && (
          <Card id="about-h" title="About this entry" className="bg-surface-subtle" bodyClassName="flex flex-col p-4">
            {side}
          </Card>
        )}
      </div>
    </div>
  );
}
