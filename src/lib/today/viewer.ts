import type { Role } from "@/lib/auth/accounts";
import { actorId, personId, type ActorId, type PersonId } from "@/lib/people/ids";
import { TEAM_QUEUE } from "@/lib/shell/actor";

/**
 * D-089. Whose queue this is: the ids a person goes by (their People row first, then their
 * `first.last` actor id), and whether they keep the library and directory (a super admin). Built only
 * by the constructors below, so no reader ever guesses a queue from a bare id.
 */
export interface Viewer {
  readonly ids: readonly (PersonId | ActorId)[];
  readonly keeper: boolean;
  /** The person's role, signed in. Acts the role can't complete don't show; none when unset. */
  readonly role?: Role;
}

/**
 * A person's own queue. With a People row (signed in, or an agent acting for an account) both ids,
 * and a super admin keeps the library and directory. With no account, only the actor id, keeper false
 * and no role: an agent with no account reads only its own acts.
 */
export function viewerOf(who: { person_id?: string | null; actor_id: string; role?: Role | null }): Viewer {
  const ids = who.person_id ? [personId(who.person_id), actorId(who.actor_id)] : [actorId(who.actor_id)];
  return who.role ? { ids, keeper: who.role === "super_admin", role: who.role } : { ids, keeper: false };
}

/** The whole team's queue (every act, the keeper's upkeep): Today with sign-in off. */
export const teamViewer = (): Viewer => ({ ids: [actorId(TEAM_QUEUE)], keeper: true });

/**
 * Named people's acts and nothing kept: an RFP's people on its overview, a person's RFPs on Lite Today.
 * Keeper is false on purpose, so Lite shows a super admin only the acts that are theirs. No ids reads
 * no one's acts. The ids may be People rows or sign-in actor ids (an RFP's people are stored as either),
 * so this boundary brands them as either kind, never as only one.
 */
export const peopleViewer = (ids: readonly string[]): Viewer => ({ ids: ids as readonly (PersonId | ActorId)[], keeper: false });

/** Whether this stored id (an owner, an assignee, a writer) is one of the viewer's own. */
export const isViewerId = (viewer: Viewer, id: string | null | undefined): boolean => !!id && (viewer.ids as readonly string[]).includes(id);
