import { CircleCheck } from "lucide-react";
import Link from "@/components/ui/link";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DataToFix, FixGroup } from "@/lib/insights/data-fix";
import { PLACE_HUE } from "@/lib/design/identity";
import { monthDayYear } from "@/lib/format/date";
import { whoCanLine } from "@/lib/shell/who-can-words";
import { ChartCard } from "./parts";

/**
 * Insights › Data to fix (D-326). One card per kind of gap that has rows, each row linking to where a person
 * fixes it; the kinds with nothing to fix are named once at the end. Read-only: the acts live on the RFP's pages.
 */
export function DataFixView({ data, can }: { data: DataToFix; can: { writer: boolean; superAdmin: boolean } }) {
  if (data.total === 0)
    return <EmptyState icon={CircleCheck} hue={PLACE_HUE.insights} title="Nothing to fix. Every number on Insights counts every record." />;
  const open = data.groups.filter((g) => g.rows.length > 0);
  const clear = data.groups.filter((g) => g.rows.length === 0);
  return (
    <div className="flex flex-col gap-10">
      {open.map((g) => {
        const allowed = g.who === "writer" ? can.writer : can.superAdmin;
        const note = allowed ? g.why : `${g.why} ${whoCanLine(g.gate, g.fix)}`;
        return (
          <ChartCard key={g.key} download={{ view: "fix", card: g.key }} title={`${g.title} (${g.rows.length})`} note={note} table>
            <FixTable group={g} allowed={allowed} />
          </ChartCard>
        );
      })}
      {clear.length > 0 && <p className="text-meta text-muted-foreground">Nothing to fix in: {clear.map((g) => g.title).join(", ")}.</p>}
    </div>
  );
}

function FixTable({ group: g, allowed }: { group: FixGroup; allowed: boolean }) {
  return (
    <Table fixed inset="card" frameClassName="border-t border-divider" aria-label={g.title}>
      <TableHeader>
        <TableRow>
          <TableHead>RFP</TableHead>
          <TableHead className="w-[9rem]">Deadline</TableHead>
          <TableHead hide="2xl" className="w-[22%]">
            Deal owner
          </TableHead>
          {/* Every card keeps this column, so the columns line up down the page; on a phone the link moves under the name. */}
          <TableHead hide="xl" className="w-[10rem]">
            <span className="sr-only">Fix</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {g.rows.map((r) => (
          <TableRow key={r.rfp_id}>
            <TableCell className="max-w-0">
              <Link href={`/rfps/${r.rfp_id}`} className="block truncate rounded-xs outline-none hover:underline focus-visible:focus-ring" title={r.rfp}>
                {r.rfp}
              </Link>
              {allowed && (
                <TextLink href={r.href} className="hidden text-meta @max-xl:inline">
                  {g.act}
                </TextLink>
              )}
            </TableCell>
            <TableCell className="max-w-0">
              {r.due ? (
                <>
                  <span className="block">{monthDayYear(r.due)}</span>
                  {r.days_past !== null && <span className="block truncate text-meta text-muted-foreground">{r.days_past === 0 ? "Today" : `${r.days_past} ${r.days_past === 1 ? "day" : "days"} ago`}</span>}
                </>
              ) : (
                <span className="text-muted-foreground">No deadline</span>
              )}
            </TableCell>
            <TableCell hide="2xl" className="max-w-0">
              <span className={r.owner ? "block truncate" : "text-muted-foreground"} title={r.owner ?? undefined}>
                {r.owner ?? "No deal owner"}
              </span>
            </TableCell>
            <TableCell hide="xl">
              {allowed && (
                <TextLink href={r.href} className="whitespace-nowrap">
                  {g.act}
                </TextLink>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
