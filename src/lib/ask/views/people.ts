import { accountsByPerson } from "@/lib/auth/accounts";
import { directoryView, isAway, type Contact } from "@/lib/people/directory";
import { signInOn } from "@/lib/shell/actor";
import { teamZone } from "@/lib/time/zone";
import { onboardingProgress } from "@/lib/tour/checklist";
import { expertLinkRows } from "@/lib/review/expert-links";
import { departmentsView, onlyFor } from "@/lib/people/departments";
import { openItems } from "@/lib/people/department-asks";
import { EXPERT_GROUPS, GROUP_TOPICS, type ExpertGroup } from "@/lib/extract/expert-groups";
import { defineView } from "../view";

/** People: who answers each subject area and who covers for them, the departments experts are asked in, and everyone on the roster. */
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
    // D-341: each expert's one link, as the Expert links card shows it to writers and super admins. Never the link itself.
    const expertLinks = principal.role === "viewer" ? null : expertLinkRows(db);
    const open = new Map<string, number>();
    for (const it of openItems(db, { viewer: principal.actor_id })) open.set(it.department_id, (open.get(it.department_id) ?? 0) + 1);
    return {
      areas: areas.map((a) => ({ topic: a.domain, subject: a.subject, line_of_business: a.line_of_business, owner: cover(a.owner), backup: cover(a.backup), left: a.left })),
      without_owner_or_backup: areas.filter((a) => !a.owner || !a.backup).length,
      topics_nobody_covers: domains.filter((d) => !covered.has(d)),
      // D-408. Writers and super admins change members; only a super admin adds, renames or archives a department.
      departments: departmentsView(db).map((d) => ({
        department_id: d.department_id,
        name: d.name,
        // D-409: what is with it now; its page has each item's id, reply-by date and who sent it.
        open_items: open.get(d.department_id) ?? 0,
        page: `/people/departments/${d.department_id}`,
        gates_about: d.key && (EXPERT_GROUPS as readonly string[]).includes(d.key) ? GROUP_TOPICS[d.key as ExpertGroup] : null,
        members: d.members.map((m) => ({ name: m.name, only: m.only_for_lob ? onlyFor(m.only_for_lob) : null })),
      })),
      ...(expertLinks
        ? {
            expert_links: expertLinks.map((r) => ({
              name: r.name,
              link: r.state === "open" ? "works" : r.state === "lapsed" ? "expired" : r.state === "stopped" ? "stopped" : "none yet",
              until_or_since: r.at,
              questions_waiting: r.waiting,
              on_rfps: r.rfps,
              needs_new_link: r.needs_link,
              // D-341: a date only. The link itself is never in a view: Copy link has no Ask way, by design.
              last_opened: r.last_opened,
              their_page: `/people/${r.person_id}/expert-page`,
            })),
          }
        : {}),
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
