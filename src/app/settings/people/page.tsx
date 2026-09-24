import { Users } from "lucide-react";
import { label } from "@/components/rfp/labels";
import { AwayControl } from "@/components/people/away-control";
import { Avatar } from "@/components/tsi/avatar";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader, SectionHeading } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getDb } from "@/lib/domain/db";
import { directoryView, isAway, type Contact } from "@/lib/people/directory";
import { setPersonAway } from "@/app/today/directory-actions";
import { TSI_ZONE } from "@/lib/time/zone";

export const metadata = { title: "People · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

/** "Pricing: rate cards" under the Pricing group reads "rate cards"; the group already names the area. */
function subjectIn(domain: string, subject: string | null) {
  if (!subject) return label(domain);
  const prefix = `${label(domain)}:`;
  return subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject.slice(prefix.length).trim().replace(/^./, (c) => c.toUpperCase()) : subject;
}

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: TSI_ZONE });

/** A name in a cover column. Away is said once, quietly: the backup column already shows who covers. */
function Who({ c, today }: { c: Contact | null; today: string }) {
  if (!c) return <span className="text-tertiary">Nobody</span>;
  return (
    <span className="block truncate" title={[c.title, c.phone, c.email].filter(Boolean).join(" · ") || undefined}>
      {c.name}
      {isAway(c, today) && <span className="text-muted-foreground"> · away</span>}
    </span>
  );
}

/**
 * Audit T-10. The SME directory in one place (D-022): who answers each subject area and who
 * covers for them, and everyone on it with a way to mark them away ahead of time.
 * The list itself comes from the SME import; gaps are named on Today.
 */
export default function PeoplePage() {
  const { areas, people } = directoryView(getDb());
  const today = todayIso();
  const byDomain = Map.groupBy(areas, (a) => a.domain);
  const away = people.filter((p) => isAway(p, today)).length;
  const uncovered = areas.filter((a) => !a.owner || !a.backup).length;

  if (areas.length === 0) {
    return (
      <PageFrame width="split">
        <PageHeader title="People" />
        <EmptyState
          variant="panel"
          icon={<Users aria-hidden />}
          title="No SME list loaded yet"
          body="Once the subject-area list is imported, each area shows its owner and backup here, and anyone can be marked away."
        />
      </PageFrame>
    );
  }

  return (
    <PageFrame width="split" className="gap-8">
      <PageHeader
        title="People"
        meta={
          <>
            {areas.length} subject areas · {people.length} people
            {away > 0 && ` · ${away} away`}
            {uncovered > 0 && (
              <>
                {" · "}
                <TextLink href="/today">
                  {uncovered} {uncovered === 1 ? "area needs" : "areas need"} an owner or backup
                </TextLink>
              </>
            )}
          </>
        }
      />

      <section aria-labelledby="areas-h" className="flex flex-col gap-3">
        <SectionHeading id="areas-h" title="Subject areas" meta={areas.length} />
        <Table className="table-fixed border-t border-border">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Subject area</TableHead>
              <TableHead scope="col" className="w-[30%]">
                Owner
              </TableHead>
              <TableHead scope="col" className="w-[30%]">
                Backup
              </TableHead>
            </TableRow>
          </TableHeader>
          {[...byDomain.entries()].map(([domain, rows]) => (
            <TableBody key={domain}>
              <TableRow className="hover:bg-transparent">
                <th scope="rowgroup" colSpan={3} className="h-row-head bg-surface-subtle px-(--cell-px) text-left text-meta font-medium text-muted-foreground">
                  {label(domain)} <span className="font-normal text-tertiary tabular-nums">{rows.length}</span>
                </th>
              </TableRow>
              {rows.map((a) => (
                <TableRow key={`${a.subject}|${a.line_of_business}`}>
                  <TableCell className="max-w-0">
                    <span className="block truncate">
                      <span title={a.subject ?? undefined}>{subjectIn(domain, a.subject)}</span>
                      {a.line_of_business && <span className="text-muted-foreground"> · {label(a.line_of_business)}</span>}
                    </span>
                  </TableCell>
                  <TableCell className="max-w-0">
                    <Who c={a.owner} today={today} />
                  </TableCell>
                  <TableCell className="max-w-0">
                    <Who c={a.backup} today={today} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      </section>

      <section aria-labelledby="people-h" className="flex flex-col gap-3">
        {/* The rule sits with the control it governs, not in an intro paragraph. */}
        <SectionHeading id="people-h" title="Everyone on the list" meta="Marking someone away sends their questions to the backup until they’re back." />
        {/* On a phone the row keeps the name and the away control; the counts are on the subject areas above. */}
        <Table className="min-w-[48rem] table-fixed border-t border-border max-sm:min-w-0">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col" className="w-56 max-sm:hidden">
                Department
              </TableHead>
              <TableHead scope="col" className="w-20 text-right max-sm:hidden">
                Owns
              </TableHead>
              <TableHead scope="col" className="w-20 text-right max-sm:hidden">
                Backs up
              </TableHead>
              <TableHead scope="col" className="w-60 text-right max-sm:w-[55%]">
                <span className="sr-only">Away</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map((p) => (
              <TableRow key={p.person_id}>
                <TableCell className="max-w-0">
                  <span className="flex min-w-0 items-center gap-2" title={[p.title, p.phone, p.email].filter(Boolean).join(" · ") || undefined}>
                    <Avatar name={p.name} size="sm" />
                    <span className="truncate font-medium">{p.name}</span>
                  </span>
                </TableCell>
                <TableCell className="max-w-0 max-sm:hidden">
                  <span className="block truncate text-muted-foreground" title={p.department ?? undefined}>{p.department ?? "Not set"}</span>
                </TableCell>
                <TableCell className="text-right max-sm:hidden">{p.owns || <span className="text-tertiary">0</span>}</TableCell>
                <TableCell className="text-right max-sm:hidden">{p.backs || <span className="text-tertiary">0</span>}</TableCell>
                <TableCell className="py-1 text-right">
                  <AwayControl personId={p.person_id} name={p.name} awayUntil={p.away_until} today={today} setAway={setPersonAway} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </PageFrame>
  );
}
