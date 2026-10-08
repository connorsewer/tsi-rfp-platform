import { sql } from "drizzle-orm";
import type { Role } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { onboardingFor, type OnboardingState } from "./onboarding";
import { TOUR_START } from "./steps";

/**
 * D-133. Getting started, per person: a handful of real acts that tick themselves off from what
 * the person has done (their own workflow events), then the list goes away. Nothing here records
 * anything; the acts do. A viewer can't act, so a viewer has no list.
 */
export interface ChecklistItem {
  key: string;
  label: string;
  done: boolean;
  href: string;
}

export function gettingStarted(db: Db, who: { actorId: string; role: Role }, state: OnboardingState, opts: { signIn: boolean; practiceHref: string | null }): ChecklistItem[] | null {
  if (who.role === "viewer") return null;
  const did = (types: string[]) =>
    !!db.get(sql`select 1 from workflow_events where actor_id = ${who.actorId} and actor_type = 'user' and event_type in (${sql.join(types.map((t) => sql`${t}`), sql`, `)}) limit 1`);
  const acted = !!db.get(sql`select 1 from workflow_events where actor_id = ${who.actorId} and actor_type = 'user' limit 1`);
  const practised = !!db.get(sql`select 1 from practice_rfps where actor_id = ${who.actorId} limit 1`);
  const practice = opts.practiceHref ?? `${TOUR_START}&chapter=practice`;
  const items: ChecklistItem[] = [
    { key: "tour", label: "Take the two-minute tour", done: state.chaptersDone.includes("basics") || state.chaptersDone.includes("flow"), href: `${TOUR_START}&chapter=basics` },
    { key: "practice", label: "Practice on a sample RFP", done: practised, href: practice },
    { key: "act", label: "Clear an item on Today", done: acted, href: "/today" },
    { key: "approve", label: "Approve an answer", done: did(["response_item.approved"]), href: practised ? practice : "/today" },
    { key: "ask", label: "Ask an expert a question", done: did(["sme_question.dispatch_approved"]), href: practised ? practice : "/today" },
  ];
  // Only a super admin brings people in, and only once each person signs in.
  if (who.role === "super_admin" && opts.signIn) items.push({ key: "invite", label: "Invite a teammate", done: did(["account.invited"]), href: "/settings" });
  return items;
}

/** "3 of 5" for the People list. */
export function checklistProgress(items: ChecklistItem[] | null): { done: number; of: number } | null {
  return items ? { done: items.filter((i) => i.done).length, of: items.length } : null;
}

/**
 * People's "Getting started" column: each signed-in person's progress, by person id. Invited
 * people who haven't set a password yet have none.
 */
export function onboardingProgress(db: Db): Map<string, { done: number; of: number; left: string[] }> {
  const rows = db.all<{ person_id: string; actor_id: string; role: Role }>(sql`select person_id, actor_id, role from accounts where password_hash is not null and turned_off_at is null`);
  const out = new Map<string, { done: number; of: number; left: string[] }>();
  for (const r of rows) {
    const items = gettingStarted(db, { actorId: r.actor_id, role: r.role }, onboardingFor(db, r.actor_id), { signIn: true, practiceHref: null });
    if (items) out.set(r.person_id, { done: items.filter((i) => i.done).length, of: items.length, left: items.filter((i) => !i.done).map((i) => i.label.toLowerCase()) });
  }
  return out;
}
