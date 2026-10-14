import { Card } from "@/components/tsi/card";

export type DetailSection = { id: string; title: string; count?: number; body: React.ReactNode };

/**
 * The entry reads as one page. The answer comes first, then only the
 * sections that have something in them; the empty ones share one quiet line at the foot
 * instead of each being a tab that opens onto "No … yet". D-206: each section is a card with its
 * header band, and what the entry is (owner, tags, review and use) is the properties card beside them.
 * The answer stays bare: its document card is its own.
 */
export function DetailPage({
  content,
  sections,
  empty,
  side,
}: {
  content: React.ReactNode;
  sections: DetailSection[];
  /** What has nothing recorded yet, in words: "No sources or trust decisions recorded yet." */
  empty?: string | null;
  side?: React.ReactNode;
}) {
  return (
    <div className="@container">
      <div className="grid grid-cols-[minmax(0,1fr)_300px] items-start gap-card-gap @max-4xl:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-card-gap">
          <div>{content}</div>
          {sections.map((s) => (
            <Card key={s.id} id={`${s.id}-h`} title={s.title} meta={s.count ? s.count : undefined} bodyClassName="p-4">
              {s.body}
            </Card>
          ))}
          {empty && <p className="text-table text-muted-foreground">{empty}</p>}
        </div>
        {side && (
          <Card as="div" className="bg-surface-subtle" bodyClassName="flex flex-col p-4">
            <aside aria-label="About this entry">{side}</aside>
          </Card>
        )}
      </div>
    </div>
  );
}
