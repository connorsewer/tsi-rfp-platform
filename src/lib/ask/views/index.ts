import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { matchRoute, turnMemo, type Memo, type View } from "../view";
import { activityPageView } from "./activity";
import { agentsView } from "./agents";
import { answersView, toApproveView } from "./answers";
import { changesView } from "./changes";
import { crmView } from "./crm";
import { debriefView } from "./debrief";
import { decisionPageView } from "./decision";
import { documentView } from "./document";
import { expertQuestionsView } from "./expert-questions";
import { exportView } from "./export";
import { fieldsPageView } from "./fields";
import { goNoGoView } from "./go-no-go";
import { finalQaView } from "./final-qa";
import { insightsView } from "./insights";
import { intakeView } from "./intake";
import { intakeItemView } from "./intake-item";
import { libraryView } from "./library";
import { libraryChangesView } from "./library-changes";
import { libraryCompareView } from "./library-compare";
import { libraryEntryView } from "./library-entry";
import { libraryFactsView } from "./library-facts";
import { libraryInboxView } from "./library-inbox";
import { libraryOwnersView } from "./library-owners";
import { libraryReviewView } from "./library-review";
import { librarySearchView } from "./library-search";
import { libraryUsedView } from "./library-used";
import { orgActivityView } from "./org-activity";
import { packageView } from "./package";
import { peopleView } from "./people";
import { planView } from "./plan";
import { policyPageView } from "./policy";
import { proposalView } from "./proposal";
import { qaView } from "./qa";
import { registryView } from "./registry";
import { requirementsPageView } from "./requirements";
import { rfpView } from "./rfp";
import { rfpsView } from "./rfps";
import { settingsView } from "./settings";
import { submissionView } from "./submission";
import { systemView } from "./system";
import { todayView } from "./today";
import { wordChangesView } from "./word-changes";

/**
 * WO-ask step 0b item 6. Every page's view, by route. `views.test.ts` holds every page under
 * src/app to this list, or to its reason for having none.
 */
export const VIEWS: readonly View[] = [
  activityPageView,
  agentsView,
  answersView,
  changesView,
  crmView,
  debriefView,
  decisionPageView,
  documentView,
  expertQuestionsView,
  exportView,
  fieldsPageView,
  finalQaView,
  goNoGoView,
  insightsView,
  intakeItemView,
  intakeView,
  libraryChangesView,
  libraryCompareView,
  libraryEntryView,
  libraryFactsView,
  libraryInboxView,
  libraryOwnersView,
  libraryReviewView,
  librarySearchView,
  libraryUsedView,
  libraryView,
  orgActivityView,
  packageView,
  peopleView,
  planView,
  policyPageView,
  proposalView,
  qaView,
  registryView,
  requirementsPageView,
  rfpsView,
  rfpView,
  settingsView,
  submissionView,
  systemView,
  toApproveView,
  todayView,
  wordChangesView,
];

export type ViewRead = { ok: true; route: string; title: string; path: string; data: unknown };

/**
 * What the page at `path` shows this person, through its view. Only the app's own pages: a path,
 * never a URL. A turn passes its own `memo`, so its reads work out once what they share.
 */
export async function readView(db: Db, principal: Principal, path: string, views: readonly View[] = VIEWS, memo: Memo = turnMemo()): Promise<ViewRead | ActionRefusal> {
  if (!path.startsWith("/") || path.startsWith("//")) return refusal("page_path");
  const url = new URL(path, "http://app.local");
  const pathname = url.pathname.replace(/\/$/, "") || "/";
  const hit = viewAt(pathname, views);
  if (!hit) return refusal("page_unread", { path: pathname });
  const data = await hit.view.read({ db, principal, params: hit.params, search: url.searchParams, memo });
  if (data === null || data === undefined) return refusal("page_missing", { path: pathname });
  return { ok: true, route: hit.view.route, title: hit.view.title, path: pathname, data };
}

/** The view a page is, as Next routes it: a fixed segment wins over a dynamic one, so /content/inbox isn't an entry called "inbox". */
export function viewAt(pathname: string, views: readonly View[] = VIEWS): { view: View; params: Record<string, string> } | null {
  const matched = views
    .map((view) => ({ view, params: matchRoute(view.route, pathname) }))
    .filter((m): m is { view: View; params: Record<string, string> } => !!m.params)
    .sort((a, b) => dynamicSegments(a.view.route).localeCompare(dynamicSegments(b.view.route)));
  return matched[0] ?? null;
}

/** A route's segments as 0 (fixed) or 1 (dynamic), so the more fixed route sorts first. */
const dynamicSegments = (route: string) =>
  route
    .split("/")
    .filter(Boolean)
    .map((s) => (s.startsWith("[") ? "1" : "0"))
    .join("");
