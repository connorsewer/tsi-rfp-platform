import { monthDay } from "@/lib/format/date";
import { SectionHeading } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import type { PersonLoad } from "@/lib/rfp/assignments";

/**
 * Flow review Phase 2 (FX-03). Nikki's assignment stage in one place: the owner and lead, then
 * everyone writing or answering on this RFP with where they stand. Task owners stay on the
 * plan's task table below.
 */
export function WhoIsOnIt({
  rfpId,
  ownerId,
  leadId,
  names,
  load,
}: {
  rfpId: string;
  ownerId: string | null;
  leadId: string | null;
  names: Map<string, string>;
  load: { people: PersonLoad[]; unowned: number; questions: number };
}) {
  const name = (id: string | null) => (id ? (names.get(id) ?? id) : null);
  return (
    <section aria-labelledby="who-h" className="flex flex-col gap-3">
      <SectionHeading
        id="who-h"
        title="Who's on it"
        meta={load.questions ? `${load.questions - load.unowned} of ${load.questions} questions have a writer` : undefined}
      />
      <dl className="grid gap-x-8 gap-y-3 text-table @min-[480px]:grid-cols-2 @min-[720px]:grid-cols-4">
        <div>
          <dt className="text-meta text-muted-foreground">Opportunity owner</dt>
          <dd className="flex items-baseline gap-2">
            <span className={ownerId ? "font-semibold" : "text-muted-foreground"}>{name(ownerId) ?? "Unassigned"}</span>
            {/* Opens the header's Assign dialog, so there is one form for owner and lead. */}
            <Link href="?assign=1" scroll={false} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {ownerId ? "Change" : "Assign"}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">RFP lead</dt>
          <dd className="flex items-baseline gap-2">
            <span className={leadId ? "font-semibold" : "text-muted-foreground"}>{name(leadId) ?? "Unassigned"}</span>
            <Link href="?assign=1" scroll={false} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {leadId ? "Change" : "Assign"}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Questions with no writer</dt>
          <dd>
            {load.unowned ? (
              <TextLink href={`/rfps/${rfpId}/drafting`}>{load.unowned} to assign in Answers</TextLink>
            ) : (
              <span className="text-muted-foreground">{load.questions ? "None" : "No questions yet"}</span>
            )}
          </dd>
        </div>
      </dl>
      {load.people.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead>Writes</TableHead>
              <TableHead>Approved</TableHead>
              <TableHead>SME questions waiting</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {load.people.map((p) => (
              // Audit 2 CS-18: a plain row, so no hover that promises a link.
              <TableRow key={p.person_id} className="hover:bg-transparent">
                <TableCell className="font-semibold">{name(p.person_id)}</TableCell>
                <TableCell>{p.questions || <span className="text-muted-foreground">0</span>}</TableCell>
                <TableCell>{p.questions ? `${p.approved} of ${p.questions}` : <span className="text-muted-foreground">·</span>}</TableCell>
                <TableCell>
                    {p.asked ? (
                      <TextLink href={`/rfps/${rfpId}/review`}>
                        {p.asked}
                        {p.nextDue ? `, due ${monthDay(p.nextDue)}` : ""}
                      </TextLink>
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
