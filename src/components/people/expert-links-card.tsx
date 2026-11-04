import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { weekdayMonthDay } from "@/lib/format/date";
import type { ExpertLinkRow } from "@/lib/review/expert-links";
import { cn } from "@/lib/utils";
import { HIT_Y } from "@/components/ui/hit-area";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { ExpertLinkActs, type CopyAct, type LinkAct } from "./expert-link-control";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** D-341. A link that works is plain text; only one that does not gets a chip, in ink. */
function LinkState({ row }: { row: ExpertLinkRow }) {
  if (row.state === "open") return <span className="whitespace-nowrap">Works until {weekdayMonthDay(row.at!)}</span>;
  const chip = (text: string) => <span className="inline-flex items-center rounded-full border border-primary px-2 py-px text-meta whitespace-nowrap text-primary">{text}</span>;
  if (row.state === "lapsed") return chip(`Expired ${weekdayMonthDay(row.at!)}`);
  if (row.state === "stopped") return chip(row.at ? `Stopped ${weekdayMonthDay(row.at)}` : "Stopped");
  return <span className="text-muted-foreground">{row.rfp_links ? `Older RFP ${row.rfp_links === 1 ? "link works" : "links work"}` : "No link yet"}</span>;
}

/** D-341. A date only. Signet records opens only for links it keeps, so an older link reads "Not recorded". */
const opened = (r: ExpertLinkRow) => (r.last_opened ? weekdayMonthDay(r.last_opened) : r.state === "none" ? "" : r.kept ? "Not opened yet" : "Not recorded");

/**
 * D-341. Every expert anything was sent to, with their one link (D-273): whether it works, what is still
 * waiting for them, when they last opened it, the way to see their page inside Signet, and Copy link, New
 * link and Stop it. Writers and super
 * admins see it; the rows that need a new link come first.
 */
export function ExpertLinksCard({ rows, make, stop, copy }: { rows: ExpertLinkRow[]; make: LinkAct; stop: LinkAct; copy: CopyAct }) {
  const needs = rows.filter((r) => r.needs_link).length;
  return (
    <Card id="expert-links-h" title="Expert links" meta={[plural(rows.length, "expert"), needs ? `${needs} ${needs === 1 ? "needs" : "need"} a new link` : null].filter(Boolean).join(" · ")}>
      <Table fixed inset="card" aria-labelledby="expert-links-h">
        <TableHeader>
          <TableRow>
            <TableHead>Expert</TableHead>
            <TableHead hide="2xl" className="w-52">
              Link
            </TableHead>
            <TableHead hide="3xl" className="w-48">
              Waiting
            </TableHead>
            <TableHead hide="4xl" className="w-36">
              Last opened
            </TableHead>
            <TableHead numeric className="w-64 @max-2xl:w-36">
              <span className="sr-only">Acts</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.person_id}>
              <TableCell className="max-w-0">
                <span className="flex min-w-0 items-center gap-2">
                  <Avatar name={r.name} size="sm" />
                  <span className="min-w-0">
                    <span className="block truncate" title={r.name}>
                      {r.name}
                    </span>
                    {r.department && <span className="block truncate text-meta text-muted-foreground">{r.department}</span>}
                  </span>
                </span>
                {/* A narrow pane folds the link and what is waiting under the name. */}
                <span className="mt-1 flex flex-col items-start gap-1 pl-8 text-meta @2xl:hidden">
                  <LinkState row={r} />
                  <span className="text-muted-foreground">
                    {[r.waiting ? `${plural(r.waiting, "question")} on ${plural(r.rfps, "RFP")}` : "Nothing waiting", r.last_opened ? `opened ${weekdayMonthDay(r.last_opened)}` : null].filter(Boolean).join(" · ")}
                  </span>
                  <a href={`/people/${r.person_id}/expert-page`} className={cn(LINK_ALONE, HIT_Y, "rounded-xs text-table")}>
                    See their page
                  </a>
                </span>
              </TableCell>
              <TableCell hide="2xl" className="max-w-0">
                <LinkState row={r} />
              </TableCell>
              <TableCell hide="3xl" className={cn("max-w-0 tabular-nums", !r.waiting && "text-muted-foreground")}>
                {r.waiting ? `${plural(r.waiting, "question")} on ${plural(r.rfps, "RFP")}` : "Nothing waiting"}
              </TableCell>
              <TableCell hide="4xl" className={cn("max-w-0 whitespace-nowrap", !r.last_opened && "text-muted-foreground")}>
                {opened(r)}
              </TableCell>
              <TableCell numeric className="py-1">
                <ExpertLinkActs personId={r.person_id} name={r.name} opens={r.state === "open" || r.rfp_links > 0} waiting={r.open_items} needsLink={r.needs_link} make={make} stop={stop} copy={copy} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
