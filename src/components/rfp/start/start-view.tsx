import Link from "next/link";
import { Card } from "@/components/tsi/card";
import { PageFrame } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { buttonVariants } from "@/components/ui/button";
import { timeOfDay, weekdayMonthDay } from "@/lib/format/date";
import { count } from "@/lib/format/count";
import type { StartPage } from "@/lib/rfp/start";
import { cn } from "@/lib/utils";

/**
 * D-531: Signet Lite's Start page (mockup Start.dc.html, L1 plan). One sentence and one button at the top answer "where
 * do I start?", then the answer line, three tiles that each open their page, and the files with what goes back. The
 * Overview stays Full's; Activity is a quiet link at the foot.
 */
export function StartView({ page, primary, addFiles }: { page: StartPage; primary: React.ReactNode; addFiles: React.ReactNode }) {
  const id = page.rfp_id;
  const { lead, tiles } = page;
  const facts = [page.due_at ? `Due ${weekdayMonthDay(page.due_at)}, ${timeOfDay(page.due_at)}` : null, page.left, page.owner ? `Deal owner ${page.owner}` : null].filter(Boolean).join(" · ");
  const tile = (label: string, value: string, line: React.ReactNode, href: string) => (
    <li className="min-w-0">
      <Link href={href} className="flex h-full min-h-11 flex-col gap-1 p-4 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring">
        <span className="text-meta text-muted-foreground">{label}</span>
        <span className="text-figure-sm font-semibold text-foreground tabular-nums">{value}</span>
        <span className="text-meta text-pretty text-muted-foreground">{line}</span>
      </Link>
    </li>
  );
  return (
    <PageFrame className="gap-card-gap">
      <header className="flex flex-col gap-2">
        {facts && <p className="text-table text-muted-foreground">{facts}</p>}
        <h1 className="text-title font-semibold text-balance">{lead.title}</h1>
        {lead.line && <p className="text-body text-pretty text-muted-foreground">{lead.line}</p>}
        {page.answers && <p className="text-body text-pretty">{page.answers}</p>}
        {(primary || lead.second || page.unsure > 0) && (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {primary}
            {lead.second && (
              <Link href={lead.second.href} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>
                {lead.second.label}
              </Link>
            )}
            {page.unsure > 0 && (
              <Link href={`/rfps/${id}/requirements`} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>
                See what Signet is unsure of ({page.unsure})
              </Link>
            )}
          </div>
        )}
      </header>
      <Card bodyClassName="p-0">
        <ul className="grid grid-cols-1 divide-y divide-border @lg:grid-cols-3 @lg:divide-x @lg:divide-y-0">
        {tile("Answers approved", `${tiles.approved.done} of ${tiles.approved.total}`, tiles.approved.clean > 0 ? `${count(tiles.approved.clean, "clean answer")} ready to approve` : "Open the draft", `/rfps/${id}/drafting/document`)}
        {tile("Sign-off", tiles.signoff ? count(tiles.signoff.asks, "ask") : "No asks", tiles.signoff ? tiles.signoff.line : "Nothing is asked of an expert yet.", `/rfps/${id}/review`)}
        {tile("Go or no-go", tiles.decision.word, tiles.decision.owner ? `Summary for ${tiles.decision.owner}` : "Open the summary", `/rfps/${id}/decision`)}
        </ul>
      </Card>
      <Card title="Files" actions={addFiles} bodyClassName="p-0">
        {page.files.length === 0 ? (
          <p className="px-4 py-6 text-body text-muted-foreground">No files yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {page.files.map((f) => (
              <li key={f.id} className="grid grid-cols-1 gap-1 px-4 py-3 @2xl:grid-cols-[minmax(0,1fr)_14rem_16rem] @2xl:gap-6">
                <span className="min-w-0 text-body break-words">
                  {f.name}
                  {f.pages ? <span className="text-muted-foreground"> · {count(f.pages, "page")}</span> : null}
                </span>
                <span className="text-table text-muted-foreground @2xl:text-body @2xl:text-foreground">{f.read}</span>
                <span className="text-table text-muted-foreground @2xl:text-body @2xl:text-foreground">{f.back ?? ""}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="text-table text-muted-foreground">
        Everything that happened on this RFP is on <TextLink inline href={`/rfps/${id}/timeline`}>Activity</TextLink>.
      </p>
    </PageFrame>
  );
}
