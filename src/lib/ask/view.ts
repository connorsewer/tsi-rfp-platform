import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { Me } from "@/lib/auth/accounts";
import type { Db } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";

/**
 * A view is a page's loader, registered so that `readView(path)` returns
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
 * kept: the next page that asks tries it again. Ask's acts clear it before and after they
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
  /** The lists Ask may show as a table (`ask_show`, lib/ask/blocks.ts), by their key in what `read` returns. */
  lists?: Readonly<Record<string, ViewList>>;
  /**
   * D-190: what it shows depends on the reader's role (a super admin sees more, a viewer
   * less), so a shared conversation that read it opens only to readers at or above the role it
   * was read under (`sharedFor`). Every view whose `read` looks at the role says so (shared.test.ts).
   */
  roleShaped?: true;
}

/**
 * What a cell holds, as the view returns it: words, a count, a day or an instant, a workflow state
 * (drawn as the app's state pill), a record's own id or label, or text from outside TSI, which stays
 * the `outside()` object it is, with its source, so a block that shows it marks the conversation.
 */
export type ColumnType = "text" | "number" | "date" | "state" | "id" | "outside";

export interface ListColumn {
  /** The column's header, as the page names it. */
  label: string;
  type: ColumnType;
  /** Where in the row a nested value is (`["gate", "decided"]`): a fixed path in code, never the model's. */
  at?: readonly string[];
}

/**
 * A list in a view that a block may show (Ask, Drawn): its rows are the
 * array at its key in the view's data, read from the same `readView` result `page_read` returns, and
 * a block shows only these columns. `filters` are the search keys the page itself reads for the
 * list; a block's page may carry no other. A key that names a person (an owner, a person, an actor)
 * is never a filter, so a block can't be pointed at whose rows to show.
 */
export interface ViewList {
  /** What the page calls the list: "Questions". */
  label: string;
  /** One row, as a count says it ("1 question"); the label, lowercased, is the many. */
  one: string;
  columns: Readonly<Record<string, ListColumn>>;
  filters: readonly string[];
  /** Which of the array's items are rows, when it holds others too (Requirements' headings). */
  keep?(row: Readonly<Record<string, unknown>>): boolean;
  /** Where a row opens, as the page links it. Checked as an app link before it is kept. */
  href?(row: Readonly<Record<string, unknown>>, params: Readonly<Record<string, string>>): string | null;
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
