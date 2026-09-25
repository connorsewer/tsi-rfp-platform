import { Users } from "lucide-react";
import { label } from "@/components/rfp/labels";
import { AwayControl } from "@/components/people/away-control";
import { AddAreaButton, AreaMenu, CoverCell, PersonDialog } from "@/components/people/people-editor";
import { Avatar } from "@/components/tsi/avatar";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame, PageHeader, SectionHeading } from "@/components/tsi/page-header";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { directoryView, isAway } from "@/lib/people/directory";
import { setPersonAway } from "@/app/today/directory-actions";
import { TSI_ZONE } from "@/lib/time/zone";
import { SignInCell } from "@/components/people/sign-in-cell";
import { accountsByPerson } from "@/lib/auth/accounts";
import { signInOn } from "@/lib/shell/actor";
import { me } from "@/lib/shell/me";
import { inviteAction, setRoleAction, signOutEverywhereAction, turnOffAction } from "./account-actions";
import { createSubjectArea, removeArea, renameArea, savePerson, setAreaCover, setPersonLeft } from "./actions";

const SIGN_IN_ACTS = { invite: inviteAction, setRole: setRoleAction, signOutEverywhere: signOutEverywhereAction, turnOff: turnOffAction };

export const metadata = { title: "People · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

/** "Pricing: rate cards" under the Pricing group reads "rate cards"; the group already names the area. */
function subjectIn(domain: string, subject: string | null) {
  if (!subject) return label(domain);
  const prefix = `${label(domain)}:`;
  return subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject.slice(prefix.length).trim().replace(/^./, (c) => c.toUpperCase()) : subject;
}

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: TSI_ZONE });

/**
 * Audit T-10. The SME directory in one place (D-022): who answers each subject area and who
 * covers for them, and everyone on the roster. Everything on it is edited in place: click an
 * owner or backup to change them, a name to edit the person, the row menu to rename or remove
 * an area. The SME import still seeds it; gaps are named here and on Today.
 */
export default async function PeoplePage() {
  const db = getDb();
  const { areas, people, domains } = directoryView(db);
  // D-089. Who can sign in, and as what: shown once sign-in is on, to super admins.
  const signed = await me();
  const accounts = signInOn() && signed.role === "super_admin" ? accountsByPerson(db) : null;
  const today = todayIso();
  const byDomain = Map.groupBy(areas, (a) => a.domain);
  const order = [...domains].sort((a, b) => label(a).localeCompare(label(b)));
  const current = people.filter((p) => !p.left);
  const picks = current.map((p) => ({ id: p.person_id, name: p.name }));
  const away = current.filter((p) => isAway(p, today)).length;
  const bare = order.filter((d) => !byDomain.has(d));
  const uncovered = areas.filter((a) => !a.owner || !a.backup).length + bare.length;
  const lines = LINE_OF_BUSINESS.filter((l) => l !== "TSI_CANADA");

  if (people.length === 0) {
    return (
      <PageFrame width="split">
        <PageHeader title="People" />
        <EmptyState
          variant="panel"
          icon={<Users aria-hidden />}
          title="Nobody on the list yet"
          body="Add people here, or import the SME list. Each subject area then shows its owner and backup."
          action={<PersonDialog trigger="add" save={savePerson} />}
        />
      </PageFrame>
    );
  }

  return (
    <PageFrame width="wide" className="gap-8">
      <PageHeader
        title="People"
        meta={
          <>
            {areas.length} subject areas · {current.length} people
            {away > 0 && ` · ${away} away`}
            {uncovered > 0 && (
              <>
                {" · "}
                <TextLink href="#areas-h">
                  {uncovered} {uncovered === 1 ? "area needs" : "areas need"} an owner or backup
                </TextLink>
              </>
            )}
          </>
        }
      />

      <section aria-labelledby="areas-h" className="flex flex-col gap-3">
        <SectionHeading
          id="areas-h"
          title="Subject areas"
          meta={areas.length}
          actions={<AddAreaButton domains={order} lines={lines} people={picks} act={createSubjectArea} />}
        />
        {bare.length > 0 && (
          <p className="text-table text-muted-foreground">
            Nobody covers{" "}
            {bare.map((d, i) => (
              <span key={d}>
                {i > 0 && (i === bare.length - 1 ? " or " : ", ")}
                <AddAreaButton as="link" domain={d} domains={order} lines={lines} people={picks} act={createSubjectArea} />
              </span>
            ))}{" "}
            yet. Pick one to add a subject area and its owner.
          </p>
        )}
        {areas.length > 0 && (
          <Table className="table-fixed border-t border-border">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Subject area</TableHead>
                <TableHead scope="col" className="w-[28%]">
                  Owner
                </TableHead>
                <TableHead scope="col" className="w-[28%]">
                  Backup
                </TableHead>
                <TableHead scope="col" className="w-10">
                  <span className="sr-only">More</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            {order.filter((d) => byDomain.has(d)).map((domain) => {
              const rows = byDomain.get(domain) ?? [];
              return (
                <TableBody key={domain}>
                  <TableRow className="group hover:bg-transparent">
                    <th scope="rowgroup" colSpan={4} className="h-row-head bg-surface-subtle px-(--cell-px) text-left text-meta font-semibold text-muted-foreground">
                      <span className="flex items-center justify-between gap-2">
                        <span>
                          {label(domain)} <span className="font-normal text-tertiary tabular-nums">{rows.length}</span>
                        </span>
                        <AddAreaButton domain={domain} domains={order} lines={lines} people={picks} act={createSubjectArea} />
                      </span>
                    </th>
                  </TableRow>
                  {rows.map((a) => (
                    <TableRow key={`${a.subject}|${a.line_of_business}`}>
                      <TableCell className="max-w-0">
                        <span className="block truncate">
                          <span title={a.subject ?? undefined}>{subjectIn(domain, a.subject)}</span>
                          {a.line_of_business && <span className="text-muted-foreground"> · {label(a.line_of_business)}</span>}
                          {a.left.length > 0 && <span className="text-muted-foreground"> · {a.left.join(" and ")} left</span>}
                        </span>
                      </TableCell>
                      {(["primary", "backup"] as const).map((role) => {
                        const c = role === "primary" ? a.owner : a.backup;
                        return (
                          <TableCell key={role} className="max-w-0 py-1">
                            <CoverCell
                              area={a}
                              role={role}
                              current={c && { id: c.person_id, name: c.name, title: [c.title, c.phone, c.email].filter(Boolean).join(" · ") || null }}
                              away={!!c && isAway(c, today)}
                              people={picks}
                              act={setAreaCover}
                            />
                          </TableCell>
                        );
                      })}
                      <TableCell className="py-1 text-right">
                        <AreaMenu area={a} rename={renameArea} remove={removeArea} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              );
            })}
          </Table>
        )}
      </section>

      <section aria-labelledby="people-h" className="flex flex-col gap-3">
        {/* The rule sits with the control it governs, not in an intro paragraph. */}
        <SectionHeading
          id="people-h"
          title="Everyone"
          meta="Click a name to edit it. Marking someone away sends their questions to the backup until they’re back."
          actions={<PersonDialog trigger="add" save={savePerson} />}
        />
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
              {accounts && (
                <TableHead scope="col" className="w-44 text-right max-sm:hidden">
                  Sign-in
                </TableHead>
              )}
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
                    <PersonDialog trigger="name" person={{ ...p, covers: p.owns + p.backs }} save={savePerson} setLeft={setPersonLeft} />
                  </span>
                </TableCell>
                <TableCell className="max-w-0 max-sm:hidden">
                  <span className="block truncate text-muted-foreground" title={p.department ?? undefined}>{p.department ?? "Not set"}</span>
                </TableCell>
                <TableCell className="text-right max-sm:hidden">{p.owns || <span className="text-tertiary">0</span>}</TableCell>
                <TableCell className="text-right max-sm:hidden">{p.backs || <span className="text-tertiary">0</span>}</TableCell>
                {accounts && (
                  <TableCell className="max-w-0 py-1 text-right max-sm:hidden">
                    {p.left && !accounts.get(p.person_id) ? (
                      <span className="text-tertiary">—</span>
                    ) : (
                      <SignInCell personId={p.person_id} name={p.name} email={p.email} account={accounts.get(p.person_id) ?? null} isSelf={p.person_id === signed.personId} acts={SIGN_IN_ACTS} />
                    )}
                  </TableCell>
                )}
                <TableCell className="py-1 text-right">
                  {p.left ? (
                    <span className="pr-2.5 text-muted-foreground">Left</span>
                  ) : (
                    <AwayControl personId={p.person_id} name={p.name} awayUntil={p.away_until} today={today} setAway={setPersonAway} />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>
    </PageFrame>
  );
}
