import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { accounts, library_views, people } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { hasFilters, parseLibraryParams } from "./facets";
import { cleanParams, type SavedView } from "./view-params";

export { cleanParams, type SavedView };
export const VIEW_NAME_MAX = 80;
export const VIEW_MAX = 200;

/**
 * D-264. Saved Library views with a person on them: Nikki or a super admin sets the filters, saves
 * them under a name and picks who works it. A view holds rules, not entries, so what matches comes in
 * and what is settled drops off by itself. "Assigned to me" is the top of each person's View menu. The
 * entry owner (the subject-area owner) is never touched; Joanna's and Neil's built-in lists stand
 * beside these until views replace them.
 */

/** A stored view's filters, cleaned; a row that won't parse reads as no filters. */
export function readParams(json: string): Record<string, string> {
  try {
    return cleanParams(JSON.parse(json));
  } catch {
    return {};
  }
}

/** Every view nobody archived, by name, with the people on it by name. */
export function listViews(db: Db): SavedView[] {
  const names = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
  const byActor = new Map(
    db
      .select({ actor: accounts.actor_id, person: accounts.person_id })
      .from(accounts)
      .all()
      .flatMap((a) => (names.get(a.person) ? [[a.actor, names.get(a.person)!] as const] : [])),
  );
  return db
    .select()
    .from(library_views)
    .where(isNull(library_views.archived_at))
    .all()
    .map((v) => ({
      id: v.view_id,
      name: v.name,
      params: readParams(v.filters),
      assigneeId: v.assignee_id,
      assigneeName: v.assignee_id ? (names.get(v.assignee_id) ?? null) : null,
      createdBy: v.created_by,
      createdByName: actorName(v.created_by, byActor),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

export interface ViewActor {
  actor_id: string;
  person_id: string;
  role: "super_admin" | "writer" | "viewer";
}

type Done = { ok: true; message: string; id: string } | { ok: false; message: string };
const no = (message: string): Done => ({ ok: false, message });

/** A super admin gives a view to anyone; a writer keeps their own views to themselves or nobody. */
function mayAssign(actor: ViewActor, assigneeId: string | null): string | null {
  if (actor.role === "viewer") return "A viewer cannot change the Library's views.";
  if (actor.role === "writer" && assigneeId && assigneeId !== actor.person_id) return "Only a super admin assigns a view to someone else.";
  return null;
}

function personName(db: Db, id: string): string | null {
  return db.select({ name: people.name }).from(people).where(eq(people.person_id, id)).get()?.name ?? null;
}

/** Who a view can go to: a writer or super admin whose sign-in is on, by name. A viewer reads; an expert has no sign-in. */
export function assignablePeople(db: Db): { id: string; name: string }[] {
  return db
    .select({ id: people.person_id, name: people.name })
    .from(accounts)
    .innerJoin(people, eq(people.person_id, accounts.person_id))
    .where(and(inArray(accounts.role, ["writer", "super_admin"]), isNull(accounts.turned_off_at)))
    .all()
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

function assignableName(db: Db, id: string): string | null {
  return assignablePeople(db).find((p) => p.id === id)?.name ?? null;
}

const NOT_ASSIGNABLE = "A view goes to a writer or super admin who can sign in.";

function activeView(db: Db, id: string) {
  return db
    .select()
    .from(library_views)
    .where(and(eq(library_views.view_id, id), isNull(library_views.archived_at)))
    .get();
}

/** What a view would show, checked before it is saved: a name, at least one filter, a person who exists. */
export function checkView(db: Db, input: { name: string; params: unknown; assignee_id: string | null }, actor: ViewActor, except?: string): string | null {
  const refused = mayAssign(actor, input.assignee_id);
  if (refused) return refused;
  const name = input.name.trim();
  if (!name) return "Give the view a name.";
  if (name.length > VIEW_NAME_MAX) return `Keep the name to ${VIEW_NAME_MAX} characters.`;
  const params = cleanParams(input.params);
  if (!hasFilters(parseLibraryParams(params).filters)) return "Choose at least one filter first: a view with none is All entries.";
  if (input.assignee_id && !assignableName(db, input.assignee_id)) return NOT_ASSIGNABLE;
  const views = listViews(db);
  if (views.some((v) => v.id !== except && v.name.toLowerCase() === name.toLowerCase())) return `There is a view called “${name}” already.`;
  if (!except && views.length >= VIEW_MAX) return `The Library keeps ${VIEW_MAX} views at most. Archive one first.`;
  return null;
}

export function saveView(db: Db, input: { name: string; params: unknown; assignee_id: string | null }, actor: ViewActor): Done {
  const refused = checkView(db, input, actor);
  if (refused) return no(refused);
  const id = randomUUID();
  const at = new Date().toISOString();
  db.insert(library_views)
    .values({ view_id: id, name: input.name.trim(), filters: JSON.stringify(cleanParams(input.params)), assignee_id: input.assignee_id, created_by: actor.actor_id, created_at: at, updated_at: at })
    .run();
  const who = input.assignee_id ? personName(db, input.assignee_id) : null;
  return { ok: true, message: who ? `View saved and assigned to ${who}.` : "View saved.", id };
}

/** Why a view can't go to this person now, or null: the same check the preview card and the press run. */
export function checkAssign(db: Db, input: { view_id: string; assignee_id: string | null }, actor: ViewActor): string | null {
  const view = activeView(db, input.view_id);
  if (!view) return "That view is gone: someone archived it.";
  const refused = mayAssign(actor, input.assignee_id);
  if (refused) return refused;
  if (actor.role === "writer" && view.created_by !== actor.actor_id) return "Only a super admin reassigns someone else's view.";
  if (input.assignee_id && !assignableName(db, input.assignee_id)) return NOT_ASSIGNABLE;
  if (view.assignee_id === input.assignee_id) return input.assignee_id ? "The view is assigned to them already." : "Nobody is assigned the view already.";
  return null;
}

/** Gives a view to a person, or to nobody. A writer may only move their own views, and only to themselves or nobody. */
export function assignView(db: Db, input: { view_id: string; assignee_id: string | null }, actor: ViewActor): Done {
  const refused = checkAssign(db, input, actor);
  if (refused) return no(refused);
  const view = activeView(db, input.view_id)!;
  db.update(library_views).set({ assignee_id: input.assignee_id, updated_at: new Date().toISOString() }).where(eq(library_views.view_id, view.view_id)).run();
  const who = input.assignee_id ? personName(db, input.assignee_id) : null;
  return { ok: true, message: who ? `“${view.name}” is assigned to ${who}.` : `Nobody is assigned “${view.name}” now.`, id: view.view_id };
}

/** Why this person can't archive the view now, or null: the same check the preview card and the press run. */
export function checkArchive(db: Db, input: { view_id: string }, actor: ViewActor): string | null {
  const view = activeView(db, input.view_id);
  if (!view) return "That view is gone: someone archived it.";
  if (actor.role === "viewer") return "A viewer cannot change the Library's views.";
  if (actor.role === "writer" && view.created_by !== actor.actor_id) return "Only a super admin archives someone else's view.";
  return null;
}

/** Takes a view out of the View menu. It is kept, archived, so the record of who worked what stays. */
export function archiveView(db: Db, input: { view_id: string }, actor: ViewActor): Done {
  const refused = checkArchive(db, input, actor);
  if (refused) return no(refused);
  const view = activeView(db, input.view_id)!;
  const at = new Date().toISOString();
  db.update(library_views).set({ archived_at: at, archived_by: actor.actor_id, updated_at: at }).where(eq(library_views.view_id, view.view_id)).run();
  return { ok: true, message: `“${view.name}” is archived.`, id: view.view_id };
}
