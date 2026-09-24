import { SectionHeading } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import Link from "next/link";
import type { PersonLoad } from "@/lib/rfp/assignments";
import { TSI_ZONE } from "@/lib/time/zone";

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: TSI_ZONE });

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
            <span className={ownerId ? "font-medium" : "text-muted-foreground"}>{name(ownerId) ?? "Unassigned"}</span>
            {/* Opens the header's Assign dialog, so there is one form for owner and lead. */}
            <Link href="?assign=1" scroll={false} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              {ownerId ? "Change" : "Assign"}
            </Link>
          </dd>
        </div>
        <div>
          <dt className="text-meta text-muted-foreground">RFP lead</dt>
          <dd className="flex items-baseline gap-2">
            <span className={leadId ? "font-medium" : "text-muted-foreground"}>{name(leadId) ?? "Unassigned"}</span>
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
        <div className="overflow-x-auto">
          <table className="w-full text-table">
            <thead>
              <tr className="border-b border-border text-left text-meta text-muted-foreground">
                <th className="py-1.5 pr-4 font-normal">Person</th>
                <th className="py-1.5 pr-4 font-normal tabular-nums">Writes</th>
                <th className="py-1.5 pr-4 font-normal tabular-nums">Approved</th>
                <th className="py-1.5 font-normal">SME questions waiting</th>
              </tr>
            </thead>
            <tbody>
              {load.people.map((p) => (
                <tr key={p.person_id} className="border-b border-border last:border-0">
                  <td className="py-1.5 pr-4 font-medium">{name(p.person_id)}</td>
                  <td className="py-1.5 pr-4 tabular-nums">{p.questions || <span className="text-muted-foreground">0</span>}</td>
                  <td className="py-1.5 pr-4 tabular-nums">{p.questions ? `${p.approved} of ${p.questions}` : <span className="text-muted-foreground">·</span>}</td>
                  <td className="py-1.5">
                    {p.asked ? (
                      <TextLink href={`/rfps/${rfpId}/review`}>
                        {p.asked}
                        {p.nextDue ? `, due ${day(p.nextDue)}` : ""}
                      </TextLink>
                    ) : (
                      <span className="text-muted-foreground">None</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
