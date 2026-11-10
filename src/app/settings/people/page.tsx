import { label } from "@/components/rfp/labels";
import { AwayControl } from "@/components/people/away-control";
import { AddAreaButton, AreaMenu, CoverCell, PersonDialog } from "@/components/people/people-editor";
import { Avatar } from "@/components/tsi/avatar";
import { EmptyState } from "@/components/tsi/empty-state";
import { Network, Users } from "lucide-react";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LINE_OF_BUSINESS } from "@/lib/domain/enums";
import { getDb } from "@/lib/domain/db";
import { directoryView, isAway } from "@/lib/people/directory";
import { setPersonAway } from "@/app/today/directory-actions";
import { teamZone } from "@/lib/time/zone";
import { ROLE_LABEL, accountsByPerson } from "@/lib/auth/accounts";
import { signInOn } from "@/lib/shell/actor";
import { shownMe } from "@/lib/shell/me";
import { DepartmentsCard, type DepartmentRow } from "@/components/people/departments-card";
import { departmentsByPerson, departmentsView, onlyFor } from "@/lib/people/departments";
import { openItems } from "@/lib/people/department-asks";
import { GROUP_TOPICS, EXPERT_GROUPS, type ExpertGroup } from "@/lib/extract/expert-groups";
import { addDepartmentMember, archiveDepartmentAction, createDepartmentAction, removeDepartmentMember, renameDepartmentAction, addPersonFile, copyExpertLinkAction, createSubjectArea, newExpertPageAction, removeArea, renameArea, savePerson, setAreaCover, setPersonLeft, stopExpertPageAction } from "./actions";
import { pageSummary } from "@/lib/review/expert-page";
import { expertLinkRows } from "@/lib/review/expert-links";
import { ExpertLinksCard } from "@/components/people/expert-links-card";
import { erasePersonAction } from "./account-actions";
import { filesByPerson } from "@/lib/people/files";
import { areaEntries } from "@/lib/library/owner";
import { onboardingProgress } from "@/lib/tour/checklist";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { count } from "@/lib/format/count";
import { Tip } from "@/components/tsi/tip";
import { InfoTip } from "@/components/tsi/info-tip";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { subjectIn } from "@/lib/people/export";

export const metadata = { title: "People · Settings · Signet" };
export const dynamic = "force-dynamic";

/** "3 of 5", with what's left on hover; "Done" once every act is ticked. */
function StartedCell({ progress }: { progress: { done: number; of: number; left: string[] } | null }) {
  if (!progress) return <TableCell hide="3xl" numeric><span className="text-tertiary">None</span></TableCell>;
  const finished = progress.done === progress.of;
  return (
    <TableCell hide="3xl" numeric>
      <Tip plain text={finished ? undefined : `Still to do: ${progress.left.join(", ")}`}><span className={finished ? "text-muted-foreground" : undefined}>
        {finished ? "Done" : `${progress.done} of ${progress.of}`}
      </span></Tip>
    </TableCell>
  );
}

/**
 * D-408, D-449 (P-35). Everyone's Department column says the departments on People they are in ("Finance, HR"), the one
 * meaning the Departments card has. Someone in none says "No department"; the department listed for them is one tap away,
 * with the next step, and is never turned into a membership.
 */
function DepartmentCell({ name, departments, listed, className }: { name: string; departments: string[] | null; listed: string | null; className?: string }) {
  if (departments) return <span className={cn("block text-muted-foreground [overflow-wrap:anywhere]", className)}>{departments.join(", ")}</span>;
  return (
    <span className={cn("flex min-w-0 items-center gap-1 text-tertiary", className)}>
      <span className="truncate">No department</span>
      {/* On a touch screen the (i) is itself the 44 px press area, so nothing comes within 8 px of it (layout.md › Hit areas). */}
      {listed && <InfoTip label={`About ${name}'s department`} text={`${listed} is listed for ${name}. Add ${name} to a department to show it here.`} className="pointer-coarse:size-11 pointer-coarse:after:inset-0" />}
    </span>
  );
}

/** What People's Sign-in column says: the role and state, or that they can be invited on Team. */
function signInText(a: { role: keyof typeof ROLE_LABEL; state: string } | undefined): string {
  if (!a || a.state === "off") return "Not invited";
  if (a.state === "invited") return `${ROLE_LABEL[a.role]} · invited`;
  if (a.state === "expired") return `${ROLE_LABEL[a.role]} · link ran out`;
  return ROLE_LABEL[a.role];
}

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: teamZone() });

/**
 * The SME directory in one place (D-022): who answers each subject area and who
 * covers for them, and everyone on the roster. Everything on it is edited in place: click an
 * owner or backup to change them, a name to edit the person, the row menu to rename or remove
 * an area. The SME import still seeds it; gaps are named here and on Today.
 */
export default async function PeoplePage() {
  await showViewerTimes();
  const db = getDb();
  const { areas, people, domains } = directoryView(db);
  const files = filesByPerson(db, people);
  // What a new owner of each area could take over in the Library.
  const entriesOf = areaEntries(db);
  // D-089. Who can sign in, and as what: shown once sign-in is on, to super admins.
  const signed = await shownMe();
  const accounts = signInOn() && signed.role === "super_admin" ? accountsByPerson(db) : null;
  // People and areas are a super admin's to change (with sign-in off, the admin password asks
  // on save). Anyone else reads the page; a writer can still mark someone away.
  const edits = !signInOn() || signed.role === "super_admin";
  const canAway = signed.role !== "viewer";
  // D-133: how far each signed-in person has got with getting started, so a nudge goes to the right person.
  const started = accounts ? onboardingProgress(db) : null;
  const today = todayIso();
  const byDomain = Map.groupBy(areas, (a) => a.domain);
  const order = [...domains].sort((a, b) => label(a).localeCompare(label(b)));
  const current = people.filter((p) => !p.left);
  const picks = current.map((p) => ({ id: p.person_id, name: p.name }));
  // Owns and Backs up say nothing while every value is 0 (rule 7): they come back with the first subject area.
  const showCounts = people.some((p) => p.owns > 0 || p.backs > 0);
  const away = current.filter((p) => isAway(p, today)).length;
  const bare = order.filter((d) => !byDomain.has(d));
  // Two gaps, counted apart so neither clashes with the area count: areas short of a person, and topics with no area at all.
  const uncovered = areas.filter((a) => !a.owner || !a.backup).length;
  const lines = LINE_OF_BUSINESS.filter((l) => l !== "TSI_CANADA");
  // D-341: writers and super admins see every expert's link, and act on it, in one place.
  const expertLinks = canAway ? expertLinkRows(db) : [];
  const needLinks = expertLinks.filter((r) => r.needs_link).length;
  // D-408. Departments experts are asked in; writers change members, super admins the departments themselves.
  const deptView = departmentsView(db);
  const deptsOf = departmentsByPerson(deptView);
  const leftIds = new Set(people.filter((p) => p.left).map((p) => p.person_id));
  // D-409: each department's open items, as its page counts them.
  const openByDept = new Map<string, number>();
  for (const it of openItems(db, { viewer: signed.actorId })) openByDept.set(it.department_id, (openByDept.get(it.department_id) ?? 0) + 1);
  const deptRows: DepartmentRow[] = deptView.map((d) => ({
    department_id: d.department_id,
    name: d.name,
    suggested: d.key && (EXPERT_GROUPS as readonly string[]).includes(d.key) ? GROUP_TOPICS[d.key as ExpertGroup] : null,
    open: openByDept.get(d.department_id) ?? 0,
    members: d.members.map((m) => ({ person_id: m.person_id, name: m.name, title: m.title, only_for_lob: m.only_for_lob, only: m.only_for_lob ? onlyFor(m.only_for_lob) : null, left: leftIds.has(m.person_id) })),
  }));

  if (people.length === 0) {
    return (
      <PageFrame width="full">
        <PageHeader title="People" />
        <EmptyState
          icon={Users}
          title="Nobody on the list yet"
          body={edits ? "Add people here, or import the expert list. Each subject area then shows its owner and backup." : "A super admin adds people here. Each subject area then shows its owner and backup."}
          action={edits ? <PersonDialog trigger="add" save={savePerson} /> : undefined}
        />
      </PageFrame>
    );
  }

  return (
    <PageFrame width="full">
      <PageHeader
        title="People"
        meta={
          <>
            {count(areas.length, "subject area")} · {count(current.length, "person", "people")}
            {away > 0 && ` · ${away} away`}
            {needLinks > 0 && (
              <>
                {" · "}
                <TextLink href="#expert-links-h">
                  Expert links, {needLinks} {needLinks === 1 ? "needs" : "need"} a new link
                </TextLink>
              </>
            )}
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
        secondary={
          areas.length > 0 && (
            <a href="/people/export" download className={buttonVariants({ variant: "outline" })}>
              Download .xlsx
            </a>
          )
        }
      />

      <Card
        id="areas-h"
        title="Subject areas"
        meta={areas.length || undefined}
        actions={edits && <AddAreaButton domains={order} uncovered={bare} lines={lines} people={picks} act={createSubjectArea} />}
      >
        {/* The gap named once; the add form lists the uncovered topics first. With no areas at all the body says so and the band keeps the add. */}
        {areas.length === 0 && (
          <EmptyState
            icon={Network}
            className="px-4"
            title={bare.length > 0 ? `${bare.length} library ${bare.length === 1 ? "topic has" : "topics have"} no area yet.` : "No subject areas yet."}
          />
        )}
        {bare.length > 0 && areas.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-2 px-4 py-2 text-table text-muted-foreground">
            {bare.length === 1 ? "1 library topic has" : `${bare.length} library topics have`} no area yet.
            {edits && <AddAreaButton domains={order} uncovered={bare} lines={lines} people={picks} act={createSubjectArea} label="Add a subject area" />}
          </p>
        )}
        {areas.length > 0 && (
          <Table fixed inset="card" frameClassName={bare.length > 0 ? "border-t border-divider" : undefined} aria-labelledby="areas-h">
            <TableHeader>
              <TableRow>
                <TableHead>Subject area</TableHead>
                <TableHead className="w-[28%]">
                  Owner
                </TableHead>
                <TableHead className="w-[28%]">
                  Backup
                </TableHead>
                <TableHead className="w-10">
                  <span className="sr-only">More</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            {order.filter((d) => byDomain.has(d)).map((domain) => {
              const rows = byDomain.get(domain) ?? [];
              return (
                <TableBody key={domain}>
                  <TableRow className="group">
                    <th scope="rowgroup" colSpan={4} className="h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-semibold text-muted-foreground">
                      <span className="flex items-center justify-between gap-2">
                        <span>
                          {label(domain)} <span className="font-normal text-tertiary tabular-nums">{rows.length}</span>
                        </span>
                        {edits && <AddAreaButton domain={domain} domains={order} lines={lines} people={picks} act={createSubjectArea} />}
                      </span>
                    </th>
                  </TableRow>
                  {rows.map((a) => (
                    <TableRow key={`${a.subject}|${a.line_of_business}`}>
                      <TableCell className="max-w-0">
                        <span className="block truncate">
                          <Tip plain text={a.subject ?? undefined}><span>{subjectIn(domain, a.subject)}</span></Tip>
                          {a.line_of_business && <span className="text-muted-foreground"> · {label(a.line_of_business)}</span>}
                          {a.left.length > 0 && <span className="text-muted-foreground"> · {a.left.join(" and ")} left</span>}
                        </span>
                      </TableCell>
                      {(["primary", "backup"] as const).map((role) => {
                        const c = role === "primary" ? a.owner : a.backup;
                        return (
                          <TableCell key={role} className="max-w-0 py-1">
                            {edits ? (
                              <CoverCell
                                area={a}
                                role={role}
                                current={c && { id: c.person_id, name: c.name, title: [c.title, c.phone, c.email].filter(Boolean).join(" · ") || null }}
                                away={!!c && isAway(c, today)}
                                people={picks}
                                act={setAreaCover}
                                entries={role === "primary" ? entriesOf.of(a.domain, c?.person_id ?? null).length : 0}
                              />
                            ) : (
                              <span className="block truncate" title={c ? [c.title, c.phone, c.email].filter(Boolean).join(" · ") || undefined : undefined}>
                                {c ? c.name : <span className="text-tertiary">Nobody</span>}
                                {c && isAway(c, today) && <span className="text-muted-foreground"> · away</span>}
                              </span>
                            )}
                          </TableCell>
                        );
                      })}
                      <TableCell className="py-1 text-right">
                        {edits && <AreaMenu area={a} rename={renameArea} remove={removeArea} />}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              );
            })}
          </Table>
        )}
      </Card>

      <DepartmentsCard
        rows={deptRows}
        actorName={signed.name}
        people={picks}
        lines={LINE_OF_BUSINESS.map((l) => ({ value: l, label: label(l) }))}
        edit={canAway}
        admin={edits}
        acts={{ create: createDepartmentAction, rename: renameDepartmentAction, archive: archiveDepartmentAction, add: addDepartmentMember, remove: removeDepartmentMember }}
      />

      {/* The rule sits with the control it governs, not in an intro paragraph. */}
      <Card
        id="people-h"
        title="Everyone"
        meta={edits ? undefined : "A super admin adds and edits people"}
        actions={edits && <PersonDialog trigger="add" save={savePerson} />}
      >
        {/* A narrow pane keeps the name and the away control; the counts are on the subject areas above. */}
        <Table fixed inset="card" aria-labelledby="people-h">
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead hide="3xl" className="w-40">
                Department
              </TableHead>
              {showCounts && (
                <>
                  <TableHead hide="2xl" numeric className="w-20">
                    Owns
                  </TableHead>
                  <TableHead hide="2xl" numeric className="w-20">
                    Backs up
                  </TableHead>
                </>
              )}
              {accounts && (
                <TableHead hide="2xl" className="w-40">
                  Sign-in
                </TableHead>
              )}
              {started && (
                <TableHead hide="3xl" numeric className="w-28">
                  Getting started
                </TableHead>
              )}
              {/* The away control's width, not more, so Name keeps at least 160 px at 1440. */}
              <TableHead numeric className="w-44 @max-2xl:w-28">
                <span className="sr-only">Away</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map((p) => (
              <TableRow key={p.person_id}>
                <TableCell className="max-w-0">
                  <Tip plain text={[p.title, p.phone, p.email].filter(Boolean).join(" · ")}>
                    <span className="flex min-w-0 items-center gap-2">
                      <Avatar name={p.name} size="sm" />
                      {edits ? (
                        <PersonDialog trigger="name" person={{ ...p, covers: p.owns + p.backs, files: files.get(p.person_id) }} save={savePerson} setLeft={setPersonLeft} addFile={addPersonFile} erase={erasePersonAction} expertLink={pageSummary(db, p.person_id)} />
                      ) : (
                        <span className="truncate" title={p.name}>{p.name}</span>
                      )}
                    </span>
                  </Tip>
                  {(deptsOf.get(p.person_id) ?? p.department) && <DepartmentCell name={p.name} departments={deptsOf.get(p.person_id) ?? null} listed={p.department} className="pl-8 text-meta @3xl:hidden pointer-coarse:mt-2" />}
                </TableCell>
                <TableCell hide="3xl" className="max-w-0">
                  <DepartmentCell name={p.name} departments={deptsOf.get(p.person_id) ?? null} listed={p.department} />
                </TableCell>
                {showCounts && (
                  <>
                    <TableCell hide="2xl" numeric>{p.owns || <span className="text-tertiary">0</span>}</TableCell>
                    <TableCell hide="2xl" numeric>{p.backs || <span className="text-tertiary">0</span>}</TableCell>
                  </>
                )}
                {accounts && (
                  <TableCell hide="2xl" className="max-w-0 py-1">
                    {/* Sign-in is managed on Settings › Workspace only; this says where each person stands and goes there. */}
                    {p.left && !accounts.get(p.person_id) ? (
                      <span className="text-tertiary">None</span>
                    ) : (
                      <TextLink href="/settings#sign-in" className="text-muted-foreground">
                        {signInText(accounts.get(p.person_id))}
                      </TextLink>
                    )}
                  </TableCell>
                )}
                {started && <StartedCell progress={started.get(p.person_id) ?? null} />}
                <TableCell className="py-1 text-right">
                  {p.left ? (
                    <span className="pr-2.5 text-muted-foreground">Left</span>
                  ) : !canAway ? (
                    isAway(p, today) && <span className="pr-2.5 text-muted-foreground">Away</span>
                  ) : (
                    <AwayControl personId={p.person_id} name={p.name} awayUntil={p.away_until} today={today} setAway={setPersonAway} />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {expertLinks.length > 0 && <ExpertLinksCard rows={expertLinks} make={newExpertPageAction} stop={stopExpertPageAction} copy={copyExpertLinkAction} />}
    </PageFrame>
  );
}
