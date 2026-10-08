import type { Principal } from "@/lib/actions/principal";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { matchRoute, type View } from "../view";
import { answersView, toApproveView } from "./answers";
import { changesView } from "./changes";
import { debriefView } from "./debrief";
import { decisionPageView } from "./decision";
import { documentView } from "./document";
import { exportView } from "./export";
import { intakeItemView } from "./intake-item";
import { libraryEntryView } from "./library-entry";
import { libraryUsedView } from "./library-used";
import { packageView } from "./package";
import { peopleView } from "./people";
import { planView } from "./plan";
import { proposalView } from "./proposal";
import { registryView } from "./registry";
import { submissionView } from "./submission";

/**
 * WO-ask step 0b item 6. Every page's view, by route. `views.test.ts` holds every page under
 * src/app to this list, or to its reason for having none.
 */
export const VIEWS: readonly View[] = [
  answersView,
  changesView,
  debriefView,
  decisionPageView,
  documentView,
  exportView,
  intakeItemView,
  libraryEntryView,
  libraryUsedView,
  packageView,
  peopleView,
  planView,
  proposalView,
  registryView,
  submissionView,
  toApproveView,
];

export type ViewRead = { ok: true; route: string; title: string; path: string; data: unknown };

/** What the page at `path` shows this person, through its view. Only the app's own pages: a path, never a URL. */
export async function readView(db: Db, principal: Principal, path: string, views: readonly View[] = VIEWS): Promise<ViewRead | ActionRefusal> {
  if (!path.startsWith("/") || path.startsWith("//")) return refuse("invalid_input", "Name a page in the app by its path, such as /rfps/…/plan.");
  const url = new URL(path, "http://app.local");
  const pathname = url.pathname.replace(/\/$/, "") || "/";
  for (const view of views) {
    const params = matchRoute(view.route, pathname);
    if (!params) continue;
    const data = await view.read({ db, principal, params, search: url.searchParams });
    if (data === null || data === undefined) return refuse("invalid_input", `There's no such page: ${pathname}.`);
    return { ok: true, route: view.route, title: view.title, path: pathname, data };
  }
  return refuse("invalid_input", `Ask can't read ${pathname} yet.`);
}
