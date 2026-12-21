import { monthDay } from "@/lib/format/date";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PersonLoad } from "@/lib/rfp/assignments";
import { Tip } from "@/components/tsi/tip";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";

/**
 * Nikki's assignment stage in one place: the deal owner, lead and writer, then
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
  move,
  canChange = true,
}: {
  rfpId: string;
  ownerId: string | null;
  leadId: string | null;
  /** D-149: who drafts; the first is the one questions with no expert go to. */
  writerIds: string[];
  names: Map<string, string>;
  load: { people: PersonLoad[]; unowned: { questions: number; done: number }; questions: number };
  /** The bulk "Assign questions" act, here where assigning happens. */
  assign?: React.ReactNode;
  /** X-9: while nobody owns or leads the RFP, the card's primary is the move Overview sends people here for. */
  move?: React.ReactNode;
  /** A viewer, or anyone on a closed RFP, reads who is on it. */
  canChange?: boolean;
}) {
  const team = teamFeaturesOn();
  const experts = team;
  const name = (id: string | null) => (id ? (names.get(id) ?? id) : null);
  const confirming = load.people.some((p) => p.confirms > 0);
  const set = !!(ownerId || leadId || writerIds.length);
  // D-650: with the team features off nothing asks for a deal owner or lead; one that is set still shows.
  const roleShown = (id: string | null) => team || !!id;
  const nobody = !!load.questions && load.unowned.questions === load.questions;
  return (
    <Card
        id="who-h"
        title="Who works on it"
        // The tour's "Take the lead" step points at the whole card, band and its Set owner link included.
        attrs={{ "data-tour": "who" }}
        // D-302: said once. With nobody set, one phrase; the count reads only once someone writes.
        meta={!load.questions || (nobody && !team && !set) ? undefined : nobody ? "No writers yet" : `${load.questions - load.unowned.questions} of ${load.questions} questions have a writer`}
        actions={
          // Once someone is set, changing them is here as well as in the header's More menu.
          set && canChange ? (
            <>
              <TextLink href="?assign=1" scroll={false} aria-label="Change deal owner, lead or writer">
                Change
              </TextLink>
              {load.questions ? assign : null}
            </>
          ) : (team && move) || load.questions ? (
            <>
              {team && move}
              {load.questions ? assign : null}
            </>
          ) : undefined
        }
      >
      <div className="@container">
      {set ? (
        <dl className="grid gap-x-8 gap-y-3 p-4 text-table @md:grid-cols-2 @2xl:grid-cols-4">
          {roleShown(ownerId) && (
            <div>
              <dt className="text-meta text-muted-foreground">Deal owner</dt>
              <dd className={ownerId ? "font-semibold" : "text-muted-foreground"}>{name(ownerId) ?? "Unassigned"}</dd>
            </div>
          )}
          {roleShown(leadId) && (
            <div>
              <dt className="text-meta text-muted-foreground">RFP lead</dt>
              <dd className={leadId ? "font-semibold" : "text-muted-foreground"}>{name(leadId) ?? "Unassigned"}</dd>
            </div>
          )}
          <div>
            <dt className="text-meta text-muted-foreground">Writer</dt>
            <dd className={writerIds.length ? "font-semibold" : "text-muted-foreground"}>{writerIds.length ? writerIds.map((id) => name(id)).join(", ") : "Unassigned"}</dd>
          </div>
          {load.unowned.questions > 0 && (
            <div>
              <dt className="text-meta text-muted-foreground">No writer yet</dt>
              <dd className="font-semibold tabular-nums">{load.unowned.questions}</dd>
            </div>
          )}
        </dl>
      ) : !team ? (
        <p className="p-4 text-table text-muted-foreground">No writer yet.</p>
      ) : (
        // Nothing set: one line with the act, not three Unassigned fields.
        <p className="p-4 text-table text-muted-foreground">
          No deal owner or lead yet.{canChange && !move && (
            <>
              {" "}
              <TextLink inline href="?assign=1" scroll={false}>
                Assign a deal owner and lead
              </TextLink>
            </>
          )}
        </p>
      )}
      {load.people.length > 0 && (
        <Table inset="card" frameClassName="border-t border-divider">
          <TableHeader>
            <TableRow>
              <TableHead>Person</TableHead>
              <TableHead numeric>Questions</TableHead>
              <TableHead hide="xl">Done</TableHead>
              {/* D-205: instructions routed in Triage; the column shows once anyone has one. */}
              {confirming && (
                <TableHead numeric>
                  <Tip plain text="Instructions this person confirms we can comply with">
                    <span>Confirms</span>
                  </Tip>
                </TableHead>
              )}
              {/* At a phone's meta size (14) the name runs past its column, so it wraps there. */}
              {experts && <TableHead className="max-sm:whitespace-normal">Expert questions waiting</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {load.people.map((p) => (
              <TableRow key={p.person_id}>
                <TableCell className="font-semibold">
                  {name(p.person_id)}
                  {/* Where the Done column drops, the count reads under the name. */}
                  {p.questions > 0 && <span className="block text-meta font-normal whitespace-nowrap text-muted-foreground @xl:hidden">Done {p.done} of {p.questions}</span>}
                </TableCell>
                <TableCell numeric>{p.questions || <span className="text-muted-foreground">0</span>}</TableCell>
                <TableCell hide="xl">{p.questions ? `${p.done} of ${p.questions}` : <span className="text-tertiary">None</span>}</TableCell>
                {confirming && (
                  <TableCell numeric>
                    {p.confirms ? <TextLink href={`/rfps/${rfpId}/requirements?kind=instruction`}>{p.confirms}</TextLink> : <span className="text-muted-foreground">0</span>}
                  </TableCell>
                )}
                {experts && (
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
                )}
              </TableRow>
            ))}
            {/* D-480: questions nobody owns have their own row, so Done adds up to the RFP's count. */}
            {load.unowned.questions > 0 && (
              <TableRow>
                <TableCell className="text-muted-foreground">
                  No owner
                  <span className="block text-meta whitespace-nowrap text-muted-foreground @xl:hidden">Done {load.unowned.done} of {load.unowned.questions}</span>
                </TableCell>
                <TableCell numeric>{load.unowned.questions}</TableCell>
                <TableCell hide="xl">{`${load.unowned.done} of ${load.unowned.questions}`}</TableCell>
                {confirming && <TableCell numeric />}
                {experts && <TableCell />}
              </TableRow>
            )}
          </TableBody>
        </Table>
      )}
      </div>
    </Card>
  );
}
