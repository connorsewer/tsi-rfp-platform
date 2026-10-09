import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { Me } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";

/**
 * WO-ask step 0b item 6. A view is a page's loader, registered so that `readView(path)` returns
 * what the page shows, as compact data, for the person reading. It reads through the same loader
 * the page renders from, under the same role rules, so Ask never sees more than the page would
 * show that person; and every piece of free text from outside TSI comes back wrapped in
 * `outside()`, so reading it marks the conversation. What only draws the page (layout, buttons,
 * hints) stays out.
 */
export interface ViewContext {
  db: Db;
  principal: Principal;
  /** The route's dynamic segments, by name: `{ rfp_id }` for `/rfps/[rfp_id]/plan`. */
  params: Record<string, string>;
  search: URLSearchParams;
  /** The turn's memo: what several reads in one turn would each work out alike, worked out once (`turnMemo`). */
  memo: Memo;
}

/** `memo(key, make)` is `make()`'s value, made the first time a turn asks for `key` and kept for the rest of the turn. */
export type Memo = <T>(key: string, make: () => T) => T;

/** A turn's memo, which its acts clear: `clear()` forgets everything kept. */
export type TurnMemo = Memo & { clear(): void };

/**
 * A memo for one turn. A person acting on a page meanwhile shows on the next turn. A promise is
 * kept as it is, so an async read runs once however many pages wait on it. A read that fails is not
 * kept: the next page that asks tries it again. Ask's acts (step 2) clear it before and after they
 * write, so a read after an act in the same turn sees what the act did.
 */
export function turnMemo(): TurnMemo {
  const kept = new Map<string, unknown>();
  const memo = <T>(key: string, make: () => T): T => {
    if (kept.has(key)) return kept.get(key) as T;
    const made = make();
    kept.set(key, made);
    if (made instanceof Promise) made.catch(() => kept.get(key) === made && kept.delete(key));
    return made;
  };
  return Object.assign(memo, { clear: () => kept.clear() });
}

export interface View {
  /** The page's route pattern, as its folder under src/app names it. */
  route: string;
  /** What the page is called where people see it. */
  title: string;
  /** What the page shows this person, or null where the page would be not found. */
  read(ctx: ViewContext): unknown | Promise<unknown>;
}

export const defineView = (view: View): View => view;

/** The person reading, as the page's own loaders take them. */
export function viewerOf(db: Db, principal: Principal): Me {
  const name = db.select({ name: people.name }).from(people).where(eq(people.person_id, principal.person_id)).get()?.name ?? actorName(principal.actor_id);
  return { personId: principal.person_id, actorId: principal.actor_id, name, email: null, role: principal.role };
}

/** The params of `pathname` under `route` (`/rfps/[rfp_id]/plan`), or null when it doesn't match. */
export function matchRoute(route: string, pathname: string): Record<string, string> | null {
  const want = route.split("/").filter(Boolean);
  const got = pathname.split("/").filter(Boolean);
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const dynamic = /^\[([^\]]+)\]$/.exec(want[i]);
    if (!dynamic) {
      if (want[i] !== got[i]) return null;
      continue;
    }
    try {
      params[dynamic[1]] = decodeURIComponent(got[i]);
    } catch {
      return null;
    }
  }
  return params;
}
