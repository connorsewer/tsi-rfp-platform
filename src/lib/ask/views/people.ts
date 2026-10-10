import { accountsByPerson } from "@/lib/auth/accounts";
import { directoryView, isAway, type Contact } from "@/lib/people/directory";
import { signInOn } from "@/lib/shell/actor";
import { teamZone } from "@/lib/time/zone";
import { onboardingProgress } from "@/lib/tour/checklist";
import { defineView } from "../view";

/** People: who answers each subject area and who covers for them, and everyone on the roster. */
export const peopleView = defineView({
  route: "/people",
  title: "People",
  roleShaped: true,
  read: ({ db, principal }) => {
    const { areas, people, domains } = directoryView(db);
    const covered = new Set(areas.map((a) => a.domain));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: teamZone() });
    // D-089: who can sign in, and as what, is a super admin's to see, once sign-in is on.
    const accounts = signInOn() && principal.role === "super_admin" ? accountsByPerson(db) : null;
    const started = accounts ? onboardingProgress(db) : null;
    const cover = (c: Contact | null) => (c ? { name: c.name, away: isAway(c, today) } : null);
    return {
      areas: areas.map((a) => ({ topic: a.domain, subject: a.subject, line_of_business: a.line_of_business, owner: cover(a.owner), backup: cover(a.backup), left: a.left })),
      without_owner_or_backup: areas.filter((a) => !a.owner || !a.backup).length,
      topics_nobody_covers: domains.filter((d) => !covered.has(d)),
      people: people.map((p) => {
        const account = accounts?.get(p.person_id);
        return {
          name: p.name,
          title: p.title,
          department: p.department,
          email: p.email,
          phone: p.phone,
          owns: p.owns,
          backs_up: p.backs,
          away_until: p.away_until && isAway(p, today) ? p.away_until : null,
          left: p.left,
          ...(accounts ? { sign_in: account && account.state !== "off" ? { role: account.role, state: account.state } : null } : {}),
          ...(started ? { getting_started: started.get(p.person_id) ?? null } : {}),
        };
      }),
    };
  },
});
