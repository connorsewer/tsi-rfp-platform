import Link from "next/link";
import { Panel } from "@/components/rfp/page-header";
import { cn } from "@/lib/utils";

/** The pieces every Insights view is built from: a row of four numbers, cards, quiet empty states. */

export const Tiles = ({ children }: { children: React.ReactNode }) => (
  <section aria-label="Headline numbers" className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-border bg-border lg:grid-cols-4">
    {children}
  </section>
);

export function Tile({ label, value, unit, sub, href, muted }: { label: string; value: string; unit?: string; sub: React.ReactNode; href?: string; muted?: boolean }) {
  const body = (
    <>
      <span className="text-[13px] text-muted-foreground">{label}</span>
      <span className={cn("text-[26px] leading-8 font-semibold tracking-tight", muted && "text-lg leading-8 font-medium text-muted-foreground")}>
        {value}
        {unit && <span className="ml-1 text-sm font-medium text-muted-foreground">{unit}</span>}
      </span>
      <span className="text-xs text-muted-foreground">{sub}</span>
    </>
  );
  const cls = "flex flex-col gap-0.5 bg-card px-4 py-3";
  return href ? (
    <Link href={href} className={cn(cls, "outline-none hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus")}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function Card({ title, note, legend, children }: { title: string; note: string; legend?: React.ReactNode; children: React.ReactNode }) {
  return (
    <Panel className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-balance">{title}</h2>
          <p className="text-xs text-muted-foreground">{note}</p>
        </div>
        {legend}
      </div>
      {children}
    </Panel>
  );
}

export const Quiet = ({ children }: { children: React.ReactNode }) => <p className="py-6 text-[13px] text-pretty text-muted-foreground">{children}</p>;

export const Key = ({ color, children }: { color: string; children: React.ReactNode }) => (
  <span className="flex items-center gap-1.5">
    <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: color }} />
    {children}
  </span>
);
