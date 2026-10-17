import { eq } from "drizzle-orm";
import { accountsByPerson, ROLE_HINT, ROLE_LABEL, teamAccounts } from "@/lib/auth/accounts";
import { notesFor } from "@/lib/ask-notes/notes";
import { ACCOUNT_ROLE } from "@/lib/domain/enums";
import { people } from "@/lib/domain/schema";
import { adminGateOn } from "@/lib/shell/admin-gate";
import { signInOn } from "@/lib/shell/actor";
import { pickableZone, teamZone } from "@/lib/time/zone";
import { defineView, viewerOf } from "../view";

/**
 * Settings › Workspace: whether people sign in, the accounts, what each role can change, and the time
 * zones. D-166: a super admin sees each account, with its email and last sign-in; anyone else sees
 * only how many there are of each role. D-215: the notes for Ask, the person's own and everyone's, by id,
 * which are people's own words. Nothing on it comes from outside TSI.
 */
export const settingsView = defineView({
  route: "/settings",
  title: "Workspace",
  roleShaped: true,
  read: ({ db, principal }) => {
    const you = viewerOf(db, principal);
    const roles = ACCOUNT_ROLE.map((r) => ({ role: r, label: ROLE_LABEL[r], can: ROLE_HINT[r] }));
    const notes = notesFor(db, principal.actor_id);
    const line = ({ note_id, text }: { note_id: string; text: string }) => ({ note_id, text });
    const notes_for_ask = { yours: notes.mine.map(line), everyones: notes.team.map(line) };
    if (!signInOn()) {
      // Your own zone lives in your browser while sign-in is off.
      return { sign_in: "off", changes_recorded_as: you.name, admin_edits_need_password: adminGateOn(), roles, time_zone: { team: teamZone() }, notes_for_ask };
    }
    const accounts = [...accountsByPerson(db).values()];
    const live = accounts.filter((a) => a.state === "active");
    const mine = db.select({ zone: people.time_zone }).from(people).where(eq(people.person_id, principal.person_id)).get();
    return {
      sign_in: "on",
      signed_in_as: { name: you.name, role: principal.role },
      accounts:
        principal.role === "super_admin"
          ? teamAccounts(db).map((a) => ({ name: a.name, email: a.email, role: a.role, state: a.state, last_signed_in: a.lastSignIn }))
          : { ...Object.fromEntries(ACCOUNT_ROLE.map((r) => [r, live.filter((a) => a.role === r).length])), invites_waiting: accounts.filter((a) => a.state === "invited").length },
      roles,
      // Yours follows you; null reads the team's.
      time_zone: { yours: pickableZone(mine?.zone), team: teamZone() },
      notes_for_ask,
    };
  },
});
