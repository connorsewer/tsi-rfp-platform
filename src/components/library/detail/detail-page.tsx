import { SectionHeading } from "@/components/tsi/page-header";

export type DetailSection = { id: string; title: string; count?: number; body: React.ReactNode };

/**
 * Audit 2 P5 (LI-08): the entry reads as one page. The answer comes first, then only the
 * sections that have something in them; the empty ones share one quiet line at the foot
 * instead of each being a tab that opens onto "No … yet".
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
  /** The governance column, beside the whole page. */
  side?: React.ReactNode;
}) {
  return (
    <div className="@container">
      <div className="grid grid-cols-[minmax(0,1fr)_300px] gap-8 border-t border-border @max-[52rem]:grid-cols-1">
        <div className="flex min-w-0 flex-col gap-8 pt-5">
          <div>{content}</div>
          {sections.map((s) => (
            <section key={s.id} aria-labelledby={`${s.id}-h`} className="flex flex-col gap-2.5">
              <SectionHeading id={`${s.id}-h`} title={s.title} meta={s.count ? s.count : undefined} />
              {s.body}
            </section>
          ))}
          {empty && <p className="text-table text-muted-foreground">{empty}</p>}
        </div>
        {side && <aside aria-label="About this entry" className="pt-5 @max-[52rem]:border-t @max-[52rem]:border-border">{side}</aside>}
      </div>
    </div>
  );
}
