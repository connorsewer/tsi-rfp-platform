import { SettingsNav } from "@/components/shell/settings-nav";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SectionKeys } from "@/components/tsi/section-keys";
import { SettingsGroup } from "@/components/tsi/settings-group";
import { TextLink } from "@/components/tsi/text-link";
import { accountsByPerson, ROLE_HINT, ROLE_LABEL, type Role } from "@/lib/auth/accounts";
import { getDb } from "@/lib/domain/db";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { adminGateOn } from "@/lib/shell/admin-gate";
import { signInOn } from "@/lib/shell/actor";
import { me, seesSuperAdminEdits } from "@/lib/shell/me";
import { DisplayForm, ZoneForm } from "./settings-forms";
import { myZoneChoice } from "@/lib/shell/viewer-zone";
import { teamZone } from "@/lib/time/zone";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Settings · TSI RFX" };
export const dynamic = "force-dynamic";

const ROW = "flex min-h-(--row-h) items-center justify-between gap-3 border-b border-border py-1.5 text-table";

/**
 * Settings › Team (audit C-05, D-112). Settings opens on what an admin decides about people:
 * who can sign in, what each role can change, and whether edits need the admin password.
 * People themselves are edited on People; the models, keys and spend that keep the app
 * running sit in System, the last view.
 */
export default async function SettingsPage() {
  await showViewerTimes();
  const signedIn = signInOn();
  const viewer = await me();
  const accounts = signedIn ? [...accountsByPerson(getDb()).values()] : [];
  const live = accounts.filter((a) => a.state === "active");
  const byRole = (r: Role) => live.filter((a) => a.role === r).length;
  const invited = accounts.filter((a) => a.state === "invited").length;

  return (
    <PageFrame width="split">
      <SectionKeys acts={[]} />
      <PageHeader title="Settings" nav={<SettingsNav />} meta={signedIn ? `Signed in as ${viewer.name} · ${ROLE_LABEL[viewer.role]}` : "Sign-in is off"} />

      <div className="flex flex-col">
        <SettingsGroup
          id="sign-in"
          title="Sign-in"
          description={signedIn ? "Each person signs in as themselves, and what they can change follows their role." : `Everyone opens the site with the one site password, and every change is recorded as ${viewer.name}.`}
        >
          {signedIn ? (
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
              <li className="pt-3 text-table">
                <TextLink href="/people#people-h">Invite people and set roles on People</TextLink>
              </li>
            </ul>
          ) : (
            <p className="text-table text-pretty text-muted-foreground">
              {/* Beauty pass C3: the variable is for whoever runs the server; it sits in the tooltip. */}
              Off.{" "}
              <span title="Railway variable SIGN_IN=on" className="underline decoration-border decoration-dotted underline-offset-2">
                Connor turns this on
              </span>
              . The first person to sign in with the admin password becomes the super admin and invites the rest from People.
            </p>
          )}
        </SettingsGroup>

        <SettingsGroup id="roles" title="Roles" description="What each role can change once sign-in is on. Nobody's role changes what they can see.">
          <ul>
            {ACCOUNT_ROLE.map((r) => (
              <li key={r} className={ROW}>
                <span className="shrink-0">{ROLE_LABEL[r]}</span>
                <span className="text-right text-muted-foreground">{ROLE_HINT[r]}</span>
              </li>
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
                    <span title="Railway variable ADMIN_PASSWORD" className="underline decoration-border decoration-dotted underline-offset-2">
                      Connor turns the check on
                    </span>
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
      </div>
    </PageFrame>
  );
}
