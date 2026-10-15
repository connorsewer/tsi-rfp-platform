import Image from "next/image";
import { TsiSymbol } from "@/components/brand/tsi-logo";
import { DARK as PROPOSAL_DARK } from "@/lib/export/word";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { SettingsGroup, SettingsRow } from "@/components/tsi/settings-group";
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
import { DisplayForm, ZoneForm } from "./settings-forms";
import { myZoneChoice } from "@/lib/shell/viewer-zone";
import { teamZone } from "@/lib/time/zone";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { Tip } from "@/components/tsi/tip";
import { AskNotes } from "@/components/ask/ask-notes";
import { askOn } from "@/lib/ask/flag";
import { NOTE_MAX, NOTES_MAX, notesFor } from "@/lib/ask-notes/notes";
import { count } from "@/lib/format/count";
import { addAskNote, editAskNote, removeAskNote } from "./ask-note-actions";

export const metadata = { title: "Team · Settings · Signet" };
export const dynamic = "force-dynamic";

const SIGN_IN_ACTS = { invite: inviteAction, setRole: setRoleAction, signOutEverywhere: signOutEverywhereAction, turnOff: turnOffAction };
const NOTE_ACTS = { add: addAskNote, edit: editAskNote, remove: removeAskNote };
const noteCount = (n: number) => (n ? count(n, "note") : "None yet");

/** "Last signed in today", "… yesterday", "… Oct 5", in the viewer's zone. */
function seen(at: string | null, now: Date = new Date()): string {
  if (!at) return "Never signed in";
  const zone = shownZone();
  const day = dayInZone(new Date(at), zone);
  if (day === dayInZone(now, zone)) return "Last signed in today";
  if (day === dayInZone(new Date(now.getTime() - 86_400_000), zone)) return "Last signed in yesterday";
  return `Last signed in ${new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: zone })}`;
}

const ROW = "flex min-h-(--row-h) items-center justify-between gap-3 border-b border-border py-1.5 text-table";

/**
 * Settings › Team (D-112). Settings opens on what an admin decides about people:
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
    <PageFrame width="split">
      <SectionKeys acts={[]} />
      <PageHeader title="Team" meta={signedIn ? `Signed in as ${viewer.name} · ${ROLE_LABEL[viewer.role]}` : "Sign-in is off"} />

      <div className="flex flex-col gap-card-gap">
        {/* D-227: the company Signet works for. Proposals carry TSI's logo, never Signet's (word.ts). */}
        <SettingsGroup id="organization" title="Organization" description="Signet works for one company. Its name and logo show in the rail, on sign-in and on proposals sent to buyers.">
          <div className="flex items-center gap-4">
            <span className="grid size-16 shrink-0 place-items-center rounded-lg bg-surface ring-1 ring-border">
              <TsiSymbol className="w-7" />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-title font-semibold text-foreground">TSI</span>
              <span className="text-meta text-muted-foreground">Transworld Systems Inc. · RFP responses</span>
            </div>
          </div>
          <ul>
            <SettingsRow label="Proposal logo">
              <span className="flex flex-wrap items-center gap-3">
                {/* The cover band brandedDocx draws: the white logo on the proposal's dark blue. */}
                <span className="grid h-12 w-36 place-items-center rounded-sm ring-1 ring-border" style={{ backgroundColor: `#${PROPOSAL_DARK}` }}>
                  <Image src="/brand/TSI_Primary_White.png" alt="TSI logo on a proposal cover" width={1401} height={573} className="h-6 w-auto" />
                </span>
                <span className="text-meta text-muted-foreground">Word and PDF proposals carry this logo, never Signet&rsquo;s.</span>
              </span>
            </SettingsRow>
          </ul>
        </SettingsGroup>

        <SettingsGroup
          id="sign-in"
          title="Sign-in"
          description={signedIn ? "Each person signs in as themselves, and what they can change follows their role." : `Everyone opens the site with the one site password, and every change is recorded as ${viewer.name}.`}
        >
          {manages ? (
            <TeamSignIn rows={team} roster={roster} selfId={viewer.personId} acts={SIGN_IN_ACTS} />
          ) : signedIn ? (
            <ul>
              {ACCOUNT_ROLE.map((r) => (
                <li key={r} className={ROW}>
                  <span>{ROLE_LABEL[r]}s</span>
                  <span className="text-muted-foreground tabular-nums">{byRole(r)}</span>
                </li>
              ))}
              {invited > 0 && (
                <li className={ROW}>
                  <span>Invites waiting</span>
                  <span className="text-muted-foreground tabular-nums">{invited}</span>
                </li>
              )}
              {/* Sign-in is managed here only, by a super admin. */}
              <li className="pt-3 text-table text-muted-foreground">A super admin invites people and sets roles here.</li>
            </ul>
          ) : (
            <p className="text-table text-pretty text-muted-foreground">
              {/* The variable is for whoever runs the server; it sits in the tooltip. */}
              Off.{" "}
              <Tip plain text={"Railway variable SIGN_IN=on"}><span className="underline decoration-border decoration-dotted underline-offset-2">
                Connor turns this on
              </span></Tip>
              . The first person to sign in with the admin password becomes the super admin and invites the rest here.
            </p>
          )}
        </SettingsGroup>

        {signedIn && (
          <SettingsGroup id="password" title="Your password" description="Changing it signs you out everywhere else. Agent keys acting for you keep working. Forgot it? A super admin sends you a new sign-in link.">
            <ChangePasswordForm act={changePasswordAction} email={viewer.email} />
          </SettingsGroup>
        )}

        <SettingsGroup id="roles" title="Roles" description="What each role can change once sign-in is on. Nobody's role changes what they can see.">
          <ul>
            {ACCOUNT_ROLE.map((r) => (
              <SettingsRow key={r} label={ROLE_LABEL[r]}>
                {ROLE_HINT[r]}
              </SettingsRow>
            ))}
          </ul>
        </SettingsGroup>

        {!signedIn && (
          <SettingsGroup id="admin" title="Admin edits" description="People, policy and RFP details, while everyone shares one password.">
            <p className="text-table text-pretty text-muted-foreground">
              {adminGateOn()
                ? "On. Those edits ask for the admin password, once per browser for 12 hours."
                : (
                  <>
                    Off. Anyone with the site password can make them.{" "}
                    <Tip plain text={"Railway variable ADMIN_PASSWORD"}><span className="underline decoration-border decoration-dotted underline-offset-2">
                      Connor turns the check on
                    </span></Tip>
                    .
                  </>
                )}
            </p>
          </SettingsGroup>
        )}

        <SettingsGroup
          id="time-zone"
          title="Time zone"
          description={signedIn ? "Yours follows you to any computer you sign in on." : "Yours is kept in this browser while sign-in is off."}
        >
          <ZoneForm mine={await myZoneChoice()} team={teamZone()} canSetTeam={await seesSuperAdminEdits()} />
        </SettingsGroup>

        <SettingsGroup id="display" title="Display" description="Yours only, kept in this browser.">
          <DisplayForm />
        </SettingsGroup>

        {/* D-215: what Ask reads after its own instructions, in people's words. A viewer has no notes of their own and reads the team's. */}
        {notes && writes && (
          <SettingsGroup id="ask-notes" title="Your notes for Ask" meta={noteCount(notes.mine.length)} description="Ask reads these in every conversation of yours. One line each, in your words: how you like things said, or what to check first.">
            <AskNotes scope="mine" notes={notes.mine} canEdit actorName={viewer.name} max={NOTE_MAX} limit={NOTES_MAX} {...NOTE_ACTS} />
          </SettingsGroup>
        )}
        {notes && (writes || notes.team.length > 0) && (
          <SettingsGroup id="ask-team-notes" title="Everyone's notes for Ask" meta={noteCount(notes.team.length)} description={`Ask reads these in everyone's conversations. ${writes ? "Any writer" : "A writer"} adds, changes or removes them.`}>
            <AskNotes scope="team" notes={notes.team} canEdit={writes} actorName={viewer.name} max={NOTE_MAX} limit={NOTES_MAX} {...NOTE_ACTS} />
          </SettingsGroup>
        )}
      </div>
    </PageFrame>
  );
}
