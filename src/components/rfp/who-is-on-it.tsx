import { monthDay } from "@/lib/format/date";
import { SectionHeading } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import Link from "next/link";
import type { PersonLoad } from "@/lib/rfp/assignments";

/**
 * Flow review Phase 2 (FX-03). Nikki's assignment stage in one place: the owner, lead and writer, then
 * everyone writing or answering on this RFP with where they stand. Task owners stay on the
 * plan's task table below.
 */
export function WhoIsOnIt({
  rfpId,
  ownerId,
  leadId,
  writerIds,
  names,
  load,
  assign,
  canChange = true,
}: {
  rfpId: string;
  ownerId: string | null;
  leadId: string | null;
  /** D-149: who drafts; the first is the one questions with no expert go to. */
  writerIds: string[];
  names: Map<string, string>;
  load: { people: PersonLoad[]; unowned: number; questions: number };
  /** Audit A5-09: the bulk "Assign questions" act, here where assigning happens. */
  assign?: React.ReactNode;
  /** Design C1 and audit B8: a viewer, or anyone on a closed RFP, reads who is on it. */
  canChange?: boolean;
}) {
  const name = (id: string | null) => (id ? (names.get(id) ?? id) : null);
  return (
    <section aria-labelledby="who-h" className="flex flex-col gap-3">
      <SectionHeading
        id="who-h"
        title="Who's on it"
        meta={load.questions ? `${load.questions - load.unowned} of ${load.questions} questions have a writer` : undefined}
        actions={
          <>
            {/* Audit 6 P5: one way to set the three roles, the header's Assign dialog; the cells only say who. */}
            {canChange && (
            <Link href="?assign=1" scroll={false} className="rounded-xs text-table text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {ownerId && leadId && writerIds.length ? "Change owner, lead or writer" : "Set owner, lead and writer"}
            </Link>
            )}
            {load.questions ? assign : null}
          </>
        }
      />
      <dl className="grid gap-x-8 gap-y-3 text-table @md:grid-cols-2 @2xl:grid-cols-4">
        <div>
          <dt className="text-meta text-muted-foreground">Opportunity owner</dt>
          <dd className="flex items-baseline gap-2">
            <span className={ownerId ? "font-semibold" : "text-muted-foreground"}>{name(ownerId) ?? "Unassigned"}</span>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">RFP lead</dt>
          <dd className="flex items-baseline gap-2">
            <span className={leadId ? "font-semibold" : "text-muted-foreground"}>{name(leadId) ?? "Unassigned"}</span>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Writer</dt>
          <dd className="flex items-baseline gap-2">
            <span className={writerIds.length ? "font-semibold" : "text-muted-foreground"}>{writerIds.length ? writerIds.map((id) => name(id)).join(", ") : "Unassigned"}</span>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">Questions with no writer</dt>
          <dd>
            {load.unowned ? (
              <span className="font-semibold tabular-nums">{load.unowned}</span>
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
              <TableHead numeric>Writes</TableHead>
              <TableHead hide="xl">Approved</TableHead>
              <TableHead>Expert questions waiting</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {load.people.map((p) => (
              <TableRow key={p.person_id}>
                <TableCell className="font-semibold">{name(p.person_id)}</TableCell>
                <TableCell numeric>{p.questions || <span className="text-muted-foreground">0</span>}</TableCell>
                <TableCell hide="xl">{p.questions ? `${p.approved} of ${p.questions}` : <span className="text-tertiary">None</span>}</TableCell>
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
