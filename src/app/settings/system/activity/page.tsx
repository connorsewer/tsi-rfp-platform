import { History } from "lucide-react";
import { TextLink } from "@/components/tsi/text-link";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { EmptyCard } from "@/components/tsi/empty-state";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { buttonVariants } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableEmpty, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EXPORT_CAP, filtersFrom, orgActivity, PAGE, queryOf } from "@/lib/activity/org-activity";
import { getDb } from "@/lib/domain/db";
import { fullMoment, monthDayTime } from "@/lib/format/date";
import { seesSuperAdminEdits } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { Tip } from "@/components/tsi/tip";

export const metadata = { title: "Activity · System · Settings · Signet" };
export const dynamic = "force-dynamic";

/**
 * Every event on the record, across RFPs and outside them (sign-ins, settings, backups,
 * policy), newest first, two hundred at a time. Filters by person, kind of event, RFP and the
 * team's days; the filtered set downloads as CSV or JSON. Read-only: nothing here changes the
 * record. A super admin's page, as the record names people and what they did.
 */
export default async function OrgActivityPage({ searchParams }: PageProps<"/settings/system/activity">) {
  await showViewerTimes();
  if (!(await seesSuperAdminEdits())) {
    return (
      <PageFrame width="reading">
        <PageHeader title="Activity" />
        <EmptyCard id="activity-h" band="The record" icon={History} title="Only a super admin can see this" body="It names people and what they did. Each RFP's own Activity page is open to its team." action={<TextLink href="/settings/system">Back to System</TextLink>} />
      </PageFrame>
    );
  }
  const filters = filtersFrom(await searchParams);
  const view = orgActivity(getDb(), filters);
  const { before: _before, ...kept } = filters;
  void _before;
  const exportQuery = (format: "csv" | "json") => `${queryOf(kept)}${queryOf(kept) ? "&" : "?"}format=${format}`;
  const filtered = !!(filters.actor || filters.family || filters.rfp || filters.from || filters.to);
  const older = view.more ? `/settings/system/activity${queryOf({ ...kept, before: view.rows.at(-1)?.sequence ?? null })}` : null;

  return (
    <PageFrame>
      <PageHeader
        title="Activity"
        meta={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
            <span>
              {view.matching.toLocaleString("en-US")} {view.matching === 1 ? "event" : "events"}
              {filtered ? " match" : " on the record"}
            </span>
          </span>
        }
        secondary={
          view.matching > 0 && (
            <a href={`/settings/system/activity/export${exportQuery("csv")}`} className={buttonVariants({ variant: "outline" })}>
              Download CSV
            </a>
          )
        }
        more={
          view.matching > 0 && (
            <DropdownMenuItem render={<a href={`/settings/system/activity/export${exportQuery("json")}`} />}>Download JSON</DropdownMenuItem>
          )
        }
      />

      <form method="get" action="/settings/system/activity" className="flex flex-wrap items-end gap-3" aria-label="Filter the record">
        <Pick label="Who" name="actor" value={filters.actor} anyLabel="Everyone" options={view.options.actors.map((a) => ({ value: a.id, label: a.name }))} />
        <Pick label="Event" name="family" value={filters.family} anyLabel="Every kind" options={view.options.families.map((f) => ({ value: f.id, label: f.name }))} />
        <Pick
          label="RFP"
          name="rfp"
          value={filters.rfp}
          anyLabel="Every RFP and none"
          options={[{ value: "none", label: "Not about an RFP" }, ...view.options.rfps.map((r) => ({ value: r.id, label: r.name }))]}
        />
        <label className="flex flex-col gap-1 text-meta text-muted-foreground">
          From
          <Input type="date" name="from" defaultValue={filters.from ?? ""} className="h-8 w-40" />
        </label>
        <label className="flex flex-col gap-1 text-meta text-muted-foreground">
          To
          <Input type="date" name="to" defaultValue={filters.to ?? ""} className="h-8 w-40" />
        </label>
        <button type="submit" className={buttonVariants({ size: "sm" })}>
          Show
        </button>
        {filtered && (
          <TextLink href="/settings/system/activity">
            Clear filters
          </TextLink>
        )}
      </form>

      {/* Fixed widths that turn into shares on a narrow pane, so Time, Who and Event always fit beside Ask. */}
      <Table fixed className="tabular-nums" aria-label="Events across every RFP">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[28%] @3xl:w-[150px]">Time</TableHead>
            <TableHead className="w-[28%] @3xl:w-[170px]">Who</TableHead>
            <TableHead className="w-auto @4xl:w-[260px]">Event</TableHead>
            <TableHead hide="2xl" className="w-[220px]">
              RFP
            </TableHead>
            <TableHead hide="4xl" className="w-auto">
              Reason
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {view.rows.length === 0 ? (
            <TableEmpty colSpan={5}>{filtered ? "No event matches these filters." : "Nothing is on the record yet."}</TableEmpty>
          ) : (
            view.rows.map((r) => (
              <TableRow key={r.sequence}>
                <Tip plain text={fullMoment(r.event_at)}><TableCell>{monthDayTime(r.event_at)}</TableCell></Tip>
                <TableCell>
                  <span className="block truncate" title={r.actor_id}>{r.who}</span>
                </TableCell>
                <TableCell>
                  <span className="block truncate">{r.label}</span>
                  {r.sub && <span className="block truncate text-meta text-muted-foreground">{r.sub}</span>}
                  {(r.previous_state || r.new_state) && (
                    <span className="block truncate text-meta text-muted-foreground">
                      {r.previous_state ?? "—"} → {r.new_state ?? "—"}
                    </span>
                  )}
                </TableCell>
                <TableCell hide="2xl" className="truncate">
                  {r.rfp_id && r.rfp_name ? (
                    <TextLink href={`/rfps/${r.rfp_id}/timeline`}>
                      {r.rfp_name}
                    </TextLink>
                  ) : r.rfp_id ? (
                    <span className="text-muted-foreground">Removed RFP</span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
                <TableCell hide="4xl" className="truncate text-muted-foreground" title={r.reason ?? undefined}>
                  {r.reason ?? ""}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>

      <p className="flex flex-wrap items-center gap-x-3 text-meta text-muted-foreground">
        <span>
          Newest first, {PAGE} at a time. A download holds every matching event, oldest first, up to {EXPORT_CAP.toLocaleString("en-US")}; narrow the dates for more.
        </span>
        {older && (
          <TextLink inline href={older}>
            Older events
          </TextLink>
        )}
        {filters.before && (
          <TextLink inline href={`/settings/system/activity${queryOf(kept)}`}>
            Back to the newest
          </TextLink>
        )}
      </p>
    </PageFrame>
  );
}

function Pick({ label, name, value, anyLabel, options }: { label: string; name: string; value: string | null; anyLabel: string; options: { value: string; label: string }[] }) {
  return (
    <label className="flex flex-col gap-1 text-meta text-muted-foreground">
      {label}
      <ChoiceSelect name={name} defaultValue={value ?? "any"} options={[{ value: "any", label: anyLabel }, ...options]} className="h-8 w-52" aria-label={label} />
    </label>
  );
}
