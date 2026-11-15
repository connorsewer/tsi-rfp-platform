import Image from "next/image";
import { TsiSymbol } from "@/components/brand/tsi-logo";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { SettingRow } from "@/components/tsi/setting-row";
import { TeamSignIn, type TeamRow } from "@/components/people/team-sign-in";
import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { changePasswordAction } from "./password-actions";
import { accountsByPerson, ROLE_HINT, ROLE_LABEL, teamAccounts, type Role } from "@/lib/auth/accounts";
import { people } from "@/lib/domain/schema";
import { peopleWhoLeft } from "@/lib/people/directory";
import { dayInZone } from "@/lib/time/zone";
import { shownZone } from "@/lib/time/request-zone";
import { inviteAction, setRoleAction, signOutEverywhereAction, turnOffAction } from "./people/account-actions";
import { getDb } from "@/lib/domain/db";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { adminGateOn } from "@/lib/shell/admin-gate";
import { signInOn } from "@/lib/shell/actor";
import { shownMe, seesSuperAdminEdits } from "@/lib/shell/me";
import { ZoneForm } from "./settings-forms";
import { RfpViewForm } from "./rfp-view-form";
import { myRfpViewChoice } from "@/lib/shell/viewer-rfp-view";
import { myZoneChoice } from "@/lib/shell/viewer-zone";
import { teamZone } from "@/lib/time/zone";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { Tip } from "@/components/tsi/tip";
import { AskNotes } from "@/components/ask/ask-notes";
import { askOn } from "@/lib/ask/flag";
import { NOTE_MAX, NOTES_MAX, notesFor } from "@/lib/ask-notes/notes";
import { count } from "@/lib/format/count";
import { addAskNote, editAskNote, removeAskNote } from "./ask-note-actions";
import { ADMIN_HOURS } from "@/lib/shell/admin-hours";
import { DAY_MS } from "@/lib/time/day";

export const metadata = { title: "Workspace · Settings · Signet" };
export const dynamic = "force-dynamic";

const SIGN_IN_ACTS = { invite: inviteAction, setRole: setRoleAction, signOutEverywhere: signOutEverywhereAction, turnOff: turnOffAction };
const NOTE_ACTS = { add: addAskNote, edit: editAskNote, remove: removeAskNote };
const noteCount = (n: number) => (n ? count(n, "note") : undefined);

/** "Last signed in today", "… yesterday", "… Oct 5", in the viewer's zone. */
function seen(at: string | null, now: Date = new Date()): string {
  if (!at) return "Never signed in";
  const zone = shownZone();
  const day = dayInZone(new Date(at), zone);
  if (day === dayInZone(now, zone)) return "Last signed in today";
  if (day === dayInZone(new Date(now.getTime() - DAY_MS), zone)) return "Last signed in yesterday";
  return `Last signed in ${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone })}`;
}

/**
 * Settings › Workspace (D-112, D-251: it was Team, so "People" means only the directory). Settings opens on what an admin decides about people:
 * who can sign in, what each role can change, and whether edits need the admin password.
 * A super admin manages sign-in right here (D-166): everyone with an account, and Invite.
 * People themselves are edited on People; the models, keys and spend that keep the app
 * running sit in System, the last view.
 */
export default async function SettingsPage() {
  await showViewerTimes();
  const signedIn = signInOn();
  const viewer = await shownMe();
  const accounts = signedIn ? [...accountsByPerson(getDb()).values()] : [];
  const live = accounts.filter((a) => a.state === "active");
  const byRole = (r: Role) => live.filter((a) => a.role === r).length;
  const invited = accounts.filter((a) => a.state === "invited").length;
  // D-166. A super admin sees each account and manages it here; everyone else sees the counts.
  const manages = signedIn && viewer.role === "super_admin";
  const team: TeamRow[] = manages ? teamAccounts(getDb()).map((a) => ({ personId: a.personId, name: a.name, email: a.email, account: { role: a.role, state: a.state }, seen: seen(a.lastSignIn) })) : [];
  const left = new Set(manages ? peopleWhoLeft(getDb()).values() : []);
  const withAccount = new Set(team.filter((t) => t.account.state !== "off").map((t) => t.personId));
  const writes = viewer.role !== "viewer";
  const notes = askOn() ? notesFor(getDb(), viewer.actorId) : null;
  const roster = manages
    ? getDb()
        .select({ id: people.person_id, name: people.name, email: people.email })
        .from(people)
        .all()
        .filter((p) => !withAccount.has(p.id) && !left.has(p.id))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];

  return (
    <PageFrame width="reading">
      <SectionKeys acts={[]} />
      <PageHeader title="Workspace" meta={signedIn ? `Signed in as ${viewer.name} · ${ROLE_LABEL[viewer.role]}` : "Sign-in is off"} />

      <div className="flex flex-col gap-card-gap">
        {/* D-227: the company Signet works for. Proposals carry TSI's logo, never Signet's (word.ts). */}
        <SettingsGroup id="organization" title="Organization">
          <div className="flex flex-wrap items-center gap-4">
            <span className="grid size-16 shrink-0 place-items-center rounded-lg bg-surface ring-1 ring-border">
              <TsiSymbol className="w-7" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-title font-semibold text-foreground">TSI</span>
              <span className="text-meta text-muted-foreground">Transworld Systems Inc.</span>
            </div>
            {/* The cover band brandedDocx draws: the white logo on DARK (word.ts), kept as a literal so the page doesn't load the Word builder. */}
            <span className="grid h-12 w-36 shrink-0 place-items-center rounded-sm ring-1 ring-border" style={{ backgroundColor: "#001E41" }}>
              <Image src="/brand/TSI_Primary_White.png" alt="TSI logo on a Word file cover" width={1401} height={573} className="h-6 w-auto" />
            </span>
          </div>
        </SettingsGroup>

        <SettingsGroup
          id="sign-in"
          title="Sign-in"
          state={signedIn ? "Each person signs in as themselves, and what they can change follows their role." : `Everyone opens the site with the one site password, and every change is recorded as ${viewer.name}.`}
        >
          {manages ? (
            <TeamSignIn rows={team} roster={roster} selfId={viewer.personId} acts={SIGN_IN_ACTS} />
          ) : signedIn ? (
            <ul>
              {ACCOUNT_ROLE.map((r) => (
                <SettingRow key={r} label={`${ROLE_LABEL[r]}s`}>
                  <span className="tabular-nums">{byRole(r)}</span>
                </SettingRow>
              ))}
              {invited > 0 && (
                <SettingRow label="Invites waiting">
                  <span className="tabular-nums">{invited}</span>
                </SettingRow>
              )}
              {/* Sign-in is managed here only, by a super admin. */}
              <li className="pt-3 text-table text-muted-foreground">A super admin invites people and sets roles here.</li>
            </ul>
          ) : (
            <p className="text-table text-pretty text-muted-foreground">
              {/* The state line above says it is off; the variable is for the TSI admin, in the tooltip. */}
              <Tip plain text={"Railway variable SIGN_IN=on"}><span className="underline decoration-border decoration-dotted underline-offset-2">
                The TSI admin turns sign-in on
              </span></Tip>
              . The first person to sign in with the admin password becomes the super admin and invites the rest here.
            </p>
          )}
        </SettingsGroup>

        {signedIn && (
          <SettingsGroup id="password" title="Your password" state="Changing it signs you out everywhere else. Agent keys acting for you keep working. Forgot it? A super admin sends you a new sign-in link.">
            <ChangePasswordForm act={changePasswordAction} email={viewer.email} />
          </SettingsGroup>
        )}

        <SettingsGroup id="roles" title="Roles">
          <ul>
            {ACCOUNT_ROLE.map((r) => (
              <SettingRow key={r} label={ROLE_LABEL[r]}>
                {ROLE_HINT[r]}
              </SettingRow>
            ))}
          </ul>
        </SettingsGroup>

        {!signedIn && (
          <SettingsGroup id="admin" title="Admin edits">
            <p className="text-table text-pretty text-muted-foreground">
              {adminGateOn()
                ? `On. Those edits ask for the admin password, once per browser for ${ADMIN_HOURS} hours.`
                : (
                  <>
                    Off.{" "}
                    <Tip plain text={"Railway variable ADMIN_PASSWORD"}><span className="underline decoration-border decoration-dotted underline-offset-2">
                      The TSI admin turns this on
                    </span></Tip>
                    . Until then anyone with the site password can make them.
                  </>
                )}
            </p>
          </SettingsGroup>
        )}

        <SettingsGroup id="rfp-view" title="Lite or Full">
          <RfpViewForm mine={await myRfpViewChoice()} />
        </SettingsGroup>

        <SettingsGroup
          id="time-zone"
          title="Time zone"
        >
          <ZoneForm mine={await myZoneChoice()} team={teamZone()} canSetTeam={await seesSuperAdminEdits()} />
        </SettingsGroup>

        {/* D-215: what Ask reads after its own instructions, in people's words. A viewer has no notes of their own and reads the team's. */}
        {notes && writes && (
          <SettingsGroup id="ask-notes" title="Your notes for Signet" meta={noteCount(notes.mine.length)}>
            <AskNotes scope="mine" notes={notes.mine} canEdit actorName={viewer.name} max={NOTE_MAX} limit={NOTES_MAX} {...NOTE_ACTS} />
          </SettingsGroup>
        )}
        {notes && (writes || notes.team.length > 0) && (
          <SettingsGroup id="ask-team-notes" title="Everyone's notes for Signet" meta={noteCount(notes.team.length)} state="Signet reads these in everyone's conversations.">
            <AskNotes scope="team" notes={notes.team} canEdit={writes} actorName={viewer.name} max={NOTE_MAX} limit={NOTES_MAX} {...NOTE_ACTS} />
          </SettingsGroup>
        )}
      </div>
    </PageFrame>
  );
}
