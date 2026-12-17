import Link from "@/components/ui/link";
import { Card } from "@/components/tsi/card";
import { PageFrame } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { buttonVariants } from "@/components/ui/button";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { count, plural } from "@/lib/format/count";
import type { StartPage } from "@/lib/rfp/start";
import { needsHeading, type StartCount } from "@/lib/rfp/tab-counts";
import { shownNow } from "@/lib/shell/team-features-on";
import { cn } from "@/lib/utils";

const TILE_COLUMNS: Record<number, string> = { 2: "@lg:grid-cols-2", 3: "@lg:grid-cols-3" };

/**
 * D-531: Signet Lite's Start page (mockup Start.dc.html, L1 plan). One sentence and one button at the top answer "where
 * do I start?", then the answer line, three tiles that each open their page, and the files with what goes back. The
 * Overview stays Full's; Activity is a quiet link at the foot.
 */
export function StartView({
  page,
  primary,
  addFiles,
  unsure,
  needs,
  gates,
  buyerAnswered = 0,
}: {
  page: StartPage;
  primary: React.ReactNode;
  addFiles: React.ReactNode;
  /** Upload-to-draft P2: the unsure rows, one card per Signet guess. */
  unsure?: React.ReactNode;
  /** P2b: what Start lists for a person (`startCount`): the same number as the Start tab and Today. */
  needs?: StartCount;
  /** P2b-2: the gates card, drawn while any gate is open or the last press of Signet's suggestions can still be undone. */
  gates?: React.ReactNode;
  /** Questions the buyer has answered, said on the buyer card. */
  buyerAnswered?: number;
}) {
  const id = page.rfp_id;
  const { lead, tiles } = page;
  const facts = [page.due_at ? `Due ${formatDeadlineTime(page.due_at, page.due_zone)}` : null, page.owner ? `Deal owner ${page.owner}` : null].filter(Boolean).join(" · ");
  const tile = (label: string, value: string, line: React.ReactNode, href: string) => shownNow(href) === null ? null : (
    <li key={label} className="min-w-0">
      <Link href={href} className="flex h-full min-h-11 flex-col gap-1 p-4 outline-none transition-colors duration-(--dur-1) hover:bg-surface-hover focus-visible:focus-ring">
        <span className="text-meta text-muted-foreground">{label}</span>
        <span className="text-figure-sm font-semibold text-foreground tabular-nums">{value}</span>
        {line && <span className="text-meta text-pretty text-muted-foreground">{line}</span>}
      </Link>
    </li>
  );
  // D-636: a tile whose page is hidden with the team features (D-619) is not drawn; the others share the row.
  const shownTiles = [
    tile("Answers approved", `${tiles.approved.done} of ${tiles.approved.total}`, tiles.approved.clean > 0 ? `${count(tiles.approved.clean, "clean answer")} ready to approve` : null, `/rfps/${id}/drafting/document`),
    tile("Sign-off", tiles.signoff ? `${tiles.signoff.answered} of ${tiles.signoff.asks}` : "No asks", tiles.signoff ? "answered by experts" : "Nothing is asked of an expert yet.", `/rfps/${id}/review`),
    tile("Go or no-go", tiles.decision.word, tiles.decision.owner ? `Summary for ${tiles.decision.owner}` : "Open the summary", `/rfps/${id}/decision`),
  ].filter((t) => t !== null);
  return (
    <PageFrame className="gap-card-gap">
      <header className="flex flex-col gap-2">
        {facts && <p className="text-table text-muted-foreground">{facts}</p>}
        <h2 className="text-title font-semibold text-balance">{lead.title}</h2>
        {lead.line && <p className="text-body text-pretty text-muted-foreground">{lead.line}</p>}
        {page.answers && <p className="text-body text-pretty">{page.answers}</p>}
        {(primary || lead.second) && (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {primary}
            {lead.second && (
              <Link href={lead.second.href} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>
                {lead.second.label}
              </Link>
            )}
          </div>
        )}
      </header>
      {needs && (needs.total > 0 || gates) && (
        <section aria-labelledby="needs-title" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="needs-title" className="text-title-sm font-semibold text-balance">
              {needsHeading(needs)}
            </h2>
            <p className="text-body text-pretty text-muted-foreground">The draft does not wait for any of this. Each press is one Undo.</p>
          </div>
          {needs.unsure > 0 && unsure}
          {gates}
          {needs.buyer > 0 && <BuyerCard rfpId={id} drafts={needs.buyer} answered={buyerAnswered} />}
        </section>
      )}
      <Card bodyClassName="p-0">
        <ul className={cn("grid grid-cols-1 divide-y divide-border @lg:divide-x @lg:divide-y-0", TILE_COLUMNS[shownTiles.length])}>{shownTiles}</ul>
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
      <div>
        <TextLink href={`/rfps/${id}/timeline`}>Activity</TextLink>
      </div>
    </PageFrame>
  );
}

/**
 * P2b (Design MUST 4): the buyer's questions TSI has drafted, as one line and one link. Sending goes outside TSI and cannot
 * be taken back, so it stays on Buyer Q&A; Start never sends.
 */
function BuyerCard({ rfpId, drafts, answered }: { rfpId: string; drafts: number; answered: number }) {
  return (
    <Card id="needs-buyer" title={plural(drafts, "1 question for the buyer is ready to send", `${drafts.toLocaleString()} questions for the buyer are ready to send`)} heading="h3" actions={<TextLink href={`/rfps/${rfpId}/qa`}>Open Buyer Q&amp;A</TextLink>} bodyClassName="p-0">
      {answered > 0 ? <p className="px-4 py-3 text-body text-pretty text-muted-foreground">{plural(answered, "The buyer has answered 1 question already.", `The buyer has answered ${answered.toLocaleString()} questions already.`)}</p> : undefined}
    </Card>
  );
}
