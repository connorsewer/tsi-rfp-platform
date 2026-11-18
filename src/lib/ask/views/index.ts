import { eq } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { closedRefusal, refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { rfpIs } from "@/lib/rfp/state-words";
import { hiddenRfp } from "@/lib/shell/missing";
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
import { expertPageView } from "./expert-page";
import { departmentView } from "./department";
import { exhibitsPageView } from "./exhibits";
import { exportView } from "./export";
import { fieldsPageView } from "./fields";
import { goNoGoView } from "./go-no-go";
import { finalQaView } from "./final-qa";
import { insightsView } from "./insights";
import { intakeView } from "./intake";
import { intakeItemView } from "./intake-item";
import { libraryView } from "./library";
import { matrixView } from "./matrix";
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
import { overviewView } from "./overview";
import { startView } from "./start";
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
import { feedbackView } from "./feedback";
import { helpView } from "./help";
import { submissionView } from "./submission";
import { systemView } from "./system";
import { todayView } from "./today";
import { wordChangesView } from "./word-changes";

/**
 * Every page's view, by route. `views.test.ts` holds every page under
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
  exhibitsPageView,
  expertQuestionsView,
  expertPageView,
  departmentView,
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
  matrixView,
  orgActivityView,
  overviewView,
  startView,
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
  feedbackView,
  helpView,
  submissionView,
  systemView,
  toApproveView,
  todayView,
  wordChangesView,
];

/**
 * The RFP a page belongs to, beside what the page shows: its name, its state
 * in the stage bar's words, and, closed, the sentence an act on it is refused with (`closedRefusal`),
 * word for word. Here once, so every page of an RFP says it and no view words it its own way.
 */
export type RfpOf = { name: string; state: string; closed: boolean; closed_says?: string };

export type ViewRead = { ok: true; route: string; title: string; path: string; rfp?: RfpOf; data: unknown };

function rfpOf(db: Db, rfp_id: string): RfpOf | null {
  const rfp = db.select({ name: rfp_opportunities.rfp_name, state: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const closed = isClosed(rfp.state);
  return { name: rfp.name, state: rfpIs(rfp.state), closed, ...(closed ? { closed_says: closedRefusal(rfp.state).message } : {}) };
}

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
  // D-132: someone else's practice RFP reads exactly as one that was never there, before its view reads anything, as its page 404s.
  if (hit.params.rfp_id && hiddenRfp(db, hit.params.rfp_id, principal.actor_id)) return refusal("page_missing", { path: pathname });
  const data = await hit.view.read({ db, principal, params: hit.params, search: url.searchParams, memo });
  if (data === null || data === undefined) return refusal("page_missing", { path: pathname });
  // Read after the view, so an RFP the person can't see says nothing about itself.
  const rfp = hit.params.rfp_id ? rfpOf(db, hit.params.rfp_id) : null;
  return { ok: true, route: hit.view.route, title: hit.view.title, path: pathname, ...(rfp ? { rfp } : {}), data };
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
