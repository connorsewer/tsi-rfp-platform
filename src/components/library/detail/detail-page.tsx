import { Card } from "@/components/tsi/card";

/** `flush`: the body is rows or a table that runs to the card's edges, split by `divider`. */
export type DetailSection = { id: string; title: string; count?: number; body: React.ReactNode; flush?: boolean };

/**
 * The entry reads as one page. The answer comes first, then a card for
 * each of Cited in drafts, Drafts that looked at it and Reviews; one with nothing keeps its band and says so inside. D-206: each section is a card with its
 * header band, and what the entry is (owner, tags, review and use) is the properties card beside them.
 * `content` is the answer's own card (ContentEditor: "Answer", or "Document" for a file on a shelf), with its acts in the band.
 */
export function DetailPage({
  content,
  sections,
  side,
}: {
  content: React.ReactNode;
  sections: DetailSection[];
  side?: React.ReactNode;
}) {
  return (
    <div className="@container">
      <div className="grid grid-cols-[minmax(0,1fr)_300px] items-start gap-card-gap @max-4xl:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-card-gap">
          {content}
          {sections.map((s) => (
            <Card key={s.id} id={`${s.id}-h`} title={s.title} meta={s.count ? s.count : undefined} bodyClassName={s.flush ? undefined : "p-4"}>
              {s.body}
            </Card>
          ))}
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
