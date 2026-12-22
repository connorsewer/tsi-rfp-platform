import { ChevronDown } from "lucide-react";
import { Card } from "@/components/tsi/card";

export type DetailSection = { id: string; title: string; count?: number; body: React.ReactNode; flush?: boolean };

/** The answer first, then waiting cards, then one closed History card (D-258 part 4); D-206 properties beside them. */
export function DetailPage({
  content,
  sections,
  history = [],
  historyMeta,
  side,
}: {
  content: React.ReactNode;
  sections: DetailSection[];
  history?: DetailSection[];
  historyMeta?: React.ReactNode;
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
          {history.length > 0 && (
            <Card attrs={{ "aria-labelledby": "history-h" }}>
              <details className="group">
                <summary className="flex min-h-10 cursor-default list-none flex-wrap items-center gap-x-3 gap-y-1 bg-surface-subtle px-4 py-2 outline-none group-open:border-b group-open:border-divider hover:bg-surface-hover focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
                  <h2 id="history-h" className="text-table font-semibold">
                    History
                  </h2>
                  {historyMeta && <span className="text-meta text-muted-foreground tabular-nums">{historyMeta}</span>}
                  <ChevronDown aria-hidden className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
                </summary>
                {history.map((s, i) => (
                  <section key={s.id} aria-labelledby={`${s.id}-h`} className={i > 0 ? "border-t border-divider" : undefined}>
                    <h3 id={`${s.id}-h`} className="px-4 pt-3 pb-1.5 text-meta font-semibold text-muted-foreground">
                      {s.title}
                      {s.count ? <span className="font-normal tabular-nums"> · {s.count}</span> : null}
                    </h3>
                    <div className={s.flush ? undefined : "px-4 pb-4"}>{s.body}</div>
                  </section>
                ))}
              </details>
            </Card>
          )}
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
