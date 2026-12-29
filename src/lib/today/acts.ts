import { expertQuestionText } from "@/lib/governance/expert-text";
import { shownHref } from "@/lib/shell/team-features";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { latestLiveReceipts, type Receipt } from "@/lib/export/receipts";
import { untimed, type Part } from "@/lib/log/timed";
import { currentTierAssignment } from "@/lib/decide/tier";
import { onPackage } from "@/lib/domain/package-files";
import { count } from "@/lib/format/count";
import { monthDay, timeOfDay, weekdayMonthDay } from "@/lib/format/date";
import { dayInZone, daysLeft, instantMs, startOfDayIn, teamZone } from "@/lib/time/zone";
import { and, asc, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { openRequestViews, REQUEST_STAGE } from "@/lib/agent/requests";
import { bandFor } from "@/lib/draft/confidence";
import type { DRAFTING_KIND } from "@/lib/extract/jobs";
import type { StepKind } from "@/lib/chain/steps";
import type { Db } from "@/lib/domain/db";
import {
  content_items,
  bid_decisions,
  extracted_fields,
  intake_events,
  jobs,
  library_views,
  package_items,
  people,
  project_milestones,
  requirement_gates,
  requirements,
  response_items,
  review_requests,
  rfp_opportunities,
  sme_questions,
  submission_authorizations,
  triage_decision_packages,
  workflow_events,
} from "@/lib/domain/schema";
import { keptAtRevision } from "@/lib/domain/revisions";
import type { Role } from "@/lib/auth/accounts";
import { isViewerId, type Viewer } from "./viewer";
import { TEAM_QUEUE } from "@/lib/shell/actor";
import { expertReminders, remindersFor, type ExpertReminder } from "@/lib/review/reminders";
import { departmentReminders, openItems } from "@/lib/people/department-asks";
import { hiddenPractice } from "@/lib/tour/practice-scope";
import { actorName } from "@/lib/shell/people";
import { rfpShortName } from "@/lib/rfp/short-name";
import { label } from "@/lib/rfp/labels";
import { countVerdicts, encode, encodeFlag } from "@/lib/tsi/governance-map";
import { addendaToCheck } from "@/lib/ingest/addendum-impact";
import { pursueWaitsOnTriage, stageStatus, triageAttested } from "@/lib/ingest/stage-checks";
import { buyerQa } from "@/lib/rfp/buyer-questions";
import { openSuggestions } from "@/lib/rfp/buyer-suggestions";
import { documentsToRenew, EXPIRING_DAYS } from "@/lib/library/artifact-match";
import { directoryGaps, leaversWithWork } from "@/lib/people/directory";
import { rechecksDue } from "@/lib/library/review-cadence";
import { sourceChanges } from "@/lib/library/source-changes";
import { rfpsWithFinal } from "@/lib/library/final-pairs";
import { inboxCount } from "@/lib/library/inbox";
import { addBy, LIBRARY_SEEDED_ON, sentDay, skippedBids } from "@/lib/library/sent-bids";
import { sentBefore } from "@/lib/library/sent-before";
import { VERDICT_WORDS, verdictsToConfirm } from "@/lib/library/expert-verdicts";
import { policy } from "@/config/policy";
import { GATE_BATCH_PREFIX } from "@/lib/extract/gates";
import { CRITICAL_FIELDS, dateToConfirm, fieldLabel } from "./fields";
import { formatDeadlineTime, isPast } from "@/lib/rfp/dates";
import { intakeDueAt, stepLateWords } from "@/lib/rfp/deadline-state";
import { checkedVersions } from "@/lib/governance/run";
import { trackedOnlyRfpIds } from "@/lib/rfp/crm-tracked";
import { AWAITING_STATES, BEFORE_DECISION, CLOSED_STATES, isAwaiting, span } from "@/lib/rfp/lifecycle";
import { pastDeadline } from "@/lib/rfp/past-deadline";
import { crmSays, crmSentence, type CrmSays } from "@/lib/rfp/crm-says";
import { freshnessChecks } from "@/lib/freshness/checks";
import { openMatchSuggestions } from "@/lib/crm/match";
import { crmCreateBlocked, rfpsToAddToCrm } from "@/lib/crm/create";
import { crm } from "@/lib/crm/zoho";
import { emailOn } from "@/lib/email/setting";
import { documentStatuses } from "@/lib/review/expert-document-view";
import { askedByGate, verdictState } from "@/lib/review/gate-verdicts";
import { stalledTasks } from "@/lib/shell/background-health";
import { backupsNotRunning } from "@/lib/backup/backup";
import { ACCOUNT_LOCK, lockedAccounts } from "@/lib/auth/accounts";
import { retentionNotice } from "@/lib/retention/notice";
import { whoCan } from "@/lib/shell/who-can-words";
import { pursued } from "@/lib/rfp/pursued";
import { firstName as lineFirstName, lineNames, lineSub, listsOpenWork, openWorkMany, type OpenLine } from "@/lib/rfp/open-work-lines";
import { stopsOnlyTheSend } from "@/lib/rfp/open-work";
import { questionStates } from "@/lib/review/question-done";
import { ROUTE_ANSWER_LABEL, ROUTE_ANSWER_SAYS, routeStatus } from "@/lib/intake/route-link";
import { firstName } from "@/lib/text/first-name";
import { answerInDocument, openAnswer, sectionInDocument } from "@/lib/write/document-link";
import { outlineSections, sectionName, sectionStates } from "@/lib/write/sections";
import { threadsForYou } from "@/lib/comments/comments";
import { STATUS_WORDS, unseenAnswers } from "@/lib/feedback/notes";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { readParams } from "@/lib/library/views";
import { reviewCount, topReviewLine } from "@/lib/library/progress";
import { isApprovedStatus } from "@/lib/review/approved";
import { DAY_MS } from "@/lib/time/day";
import { rowNamer, rowNamesFor } from "@/lib/extract/row-name";

/**
 * WO-UI-06. Every act waiting for a person, derived from current rows on each
 * request (docs/ui/pages/today.md "Where acts come from"). No new table, no
 * writes: this module only reads.
 * Contract used by the rail count (src/lib/shell/counts.ts) and the Today page.
 */

export const ACT_KINDS = [
  "assign_owner", "confirm_fields", "decide_gates", "record_decision", "assign_tier", "approve_plan", "review_section", "review_answers",
  "section_returned", "draft_assigned", "comment_for_you", "recheck_override", "approve_dispatch", "attest_package", "open_line", "addendum_review", "send_buyer_questions", "pre_bid_meeting", "buyer_answers_posted", "classify_intake", "routed_intake", "start_final_qa",
  "sign_off_final_qa", "authorize_submission", "record_receipt", "add_final", "confirm_sent", "library_review", "recheck_library", "source_changed", "expert_verdicts", "renew_documents", "directory_gaps", "check_freshness", "waiting_sme", "waiting_buyer",
  "agent_request", "crm_match", "crm_create", "background_stalled", "sign_in_locked", "feedback_answered", "remind_expert",
  "remind_department", "waiting_department", "record_outcome",
] as const;
export type ActKind = (typeof ACT_KINDS)[number];

/** D-259: a reminder of the buyer's date lives on Today only: never "Waiting on you" nor where an RFP lands. */
export const isReminder = (a: Pick<Act, "reminder">): boolean => !!a.reminder;

/**
 * "Your move" (D-289, D-299 follow-up): an act that is the person's and not waiting on someone else. One test for Overview's
 * lead, the RFP header's chip and the rail's Your RFPs, so they never disagree. `mine` is Today's (the RFP's owner, lead or a
 * writer on it, or an act that is the person's own), so a writer who isn't on an RFP sees its team acts in Today's Needs me
 * but never as their move.
 */
export const isMyMove = (a: Pick<Act, "mine" | "group">): boolean => !!a.mine && a.group !== "waiting";

export type ActGroup = "overdue" | "due_today" | "this_week" | "later" | "anytime" | "waiting";

export const ACT_GROUPS: ReadonlyArray<{ key: ActGroup; label: string }> = [
  { key: "overdue", label: "Late" },
  { key: "due_today", label: "Due today" },
  { key: "this_week", label: "This week" },
  { key: "later", label: "After this week" },
  { key: "anytime", label: "Anytime" },
  { key: "waiting", label: "Waiting on others" },
];

/** The vault's priority order, used after the due date inside a group. Printed on the Today page. */
export const PRIORITIES = [
  "deadline_risk",
  "overdue_decision",
  "package_blocker",
  "critical_gate",
  "authorization",
  "milestone_delay",
  "content",
  "informational",
] as const;
export type Priority = (typeof PRIORITIES)[number];

export const PRIORITY_LABEL: Record<Priority, string> = {
  deadline_risk: "deadline risk",
  overdue_decision: "late decision with active work",
  package_blocker: "package blocker",
  critical_gate: "critical gate",
  authorization: "authorization or receipt",
  milestone_delay: "milestone delay",
  content: "content",
  informational: "informational",
};

/**
 * Which form the Today detail pane renders. `stage_form` is the act's own form from its
 * stage page, rendered in place; `link` opens the act in its stage.
 */
export type ActFormKind = "remind_expert" | "remind_department" | "past_deadline" | "freshness" | "assign_owner" | "confirm_fields" | "attest_package" | "classify_intake" | "decide_gates" | "stage_form" | "library_review" | "review_answers" | "directory_gaps" | "agent_request" | "crm_match" | "unlock_account" | "link" | "readonly";

export interface Act {
  /** Stable across requests: kind plus the object id. */
  id: string;
  kind: ActKind;
  title: string;
  objectLabel: string;
  /** Who asks, when the title is an agent's own words: "agent.<name> asks". */
  asks?: string;
  rfpId: string | null;
  rfpName: string | null;
  dueAt: string | null;
  /** Shown instead of a date when the due is a condition ("Before export"). */
  dueLabel: string | null;
  group: ActGroup;
  evidenceSummary: string;
  href: string;
  formKind: ActFormKind;
  /** Verdict counts for the queue row, when the act has them. `suggested` marks system suggestions. */
  counts?: { blocked?: number; contradicts?: number; unverified?: number; supports?: number; suggested?: boolean };
  /** Where the act lives, for "Open <stage>" ("Triage › Fields"). */
  stage: string;
  priority: Priority;
  /** The due column as printed: "Today", "Late 7 days", "Fri, Sep 25", "Before export", "No deadline". */
  dueText: string;
  /** Bold in the queue: due today or late. */
  dueNow: boolean;
  /** D-332: its due moment has gone by, so the row carries the one late mark (`LateMark`) with `dueText`. */
  late: boolean;
  /** D-481 step 3: the open-work lines this row carries, by key (an `open_line` row only). Each line is on one row at most. */
  lines?: readonly string[];
  /** Waiting items: who the act waits on, and their status in words. */
  waitingOn?: { name: string; status: string };
  /** Set when a running job owns the data behind this act ("Extraction running, 40%"). */
  running?: string | null;
  /**
   * Today's "Mine": the person leads or owns the RFP, the act is theirs alone (their
   * questions, an agent's ask for them, their library entries), or it is the keeper's upkeep and they
   * are a keeper.
   */
  mine?: boolean;
  /**
   * D-259: a reminder of the buyer's date, not an act: nothing is recorded from it. The detail shows this
   * date in place of the submission's, and it never stands on "Waiting on you" nor decides where an RFP lands.
   */
  reminder?: { what: string; at: string; zone: string | null };
}

export interface DoneAct {
  id: string;
  title: string;
  objectLabel: string;
  rfpId: string | null;
  at: string;
  href: string | null;
  reason: string | null;
}

/** Drafting is over once final QA starts. */
const PAST_DRAFTING = new Set<string>(span("final_qa", "awaiting_outcome"));
/** Before the bid decision: where the Triage checks are asked (D-151; a pursue waits on them only with D-520's switch turned back). */
const TRIAGE_STATES = new Set<string>(BEFORE_DECISION);

const hasAuthorization = (db: Db, rfp_id: string) =>
  !!db
    .select({ id: submission_authorizations.submission_authorization_id })
    .from(submission_authorizations)
    .where(and(eq(submission_authorizations.rfp_id, rfp_id), eq(submission_authorizations.status, "authorized")))
    .get();
/** D-259: how many days ahead Today reminds of the questions deadline and a pre-bid meeting, and how long it looks for posted answers. */
const QUESTIONS_NOTICE = 5;
const PRE_BID_NOTICE = 7;
const ANSWERS_LOOK = 3;

// Every day here is TSI's (D-053), so the queue reads the same whatever zone the server runs in.
const startOfDay = (d: Date): Date => startOfDayIn(d, teamZone());
const shortDate = monthDay;
const weekdayDate = weekdayMonthDay;

function groupFor(dueAt: string | null, now: Date): ActGroup {
  if (!dueAt) return "anytime";
  const days = daysLeft(dueAt, now, teamZone());
  if (days === null) return "anytime";
  // Late work is its own group, above today's; on the day itself once its moment has gone by (D-332), as its words say.
  if (days < 0 || (days === 0 && isPast(dueAt, now))) return "overdue";
  if (days === 0) return "due_today";
  if (days <= 7) return "this_week";
  return "later";
}

/** A day after a stored due time, as an instant; null when there is none to read. */
function oneDayPast(due: string | null, zone: string | null): string | null {
  const at = instantMs(due, zone);
  return Number.isNaN(at) ? null : new Date(at + DAY_MS).toISOString();
}

/** D-148: a "same RFP?" question is due a day after it was asked, or at the bid's deadline if sooner. */
function matchDue(asked: string, ...deadlines: Array<string | null>): string {
  const times = [new Date(asked).getTime() + DAY_MS, ...deadlines.map((d) => instantMs(d))].filter(Number.isFinite);
  return new Date(Math.min(...times)).toISOString();
}

function dueTextFor(dueAt: string | null, dueLabel: string | null, now: Date): { dueText: string; dueNow: boolean; late: boolean } {
  if (dueLabel) return { dueText: dueLabel, dueNow: false, late: false };
  if (!dueAt) return { dueText: "No deadline", dueNow: false, late: false };
  const days = daysLeft(dueAt, now, teamZone());
  if (days === null) return { dueText: weekdayDate(dueAt), dueNow: false, late: false };
  // D-332, D-355: late in the app's one way ("Late 7 days"), read by the one helper RFPs' Next action reads too.
  const late = stepLateWords(dueAt, now);
  if (late) return { dueText: late, dueNow: true, late: true };
  if (days === 0) return { dueText: "Today", dueNow: true, late: false };
  if (days === 1) return { dueText: "Tomorrow", dueNow: false, late: false };
  return { dueText: weekdayDate(dueAt), dueNow: false, late: false };
}

/** An RFP's deadline in Today's own due words ("Today", "Late 7 days", "Fri, Oct 16"), so the rail and Today never disagree. Null with no deadline. */
export const dueWords = (dueAt: string | null, now: Date): string | null => (dueAt ? dueTextFor(dueAt, null, now).dueText : null);
/** Both at once, for the rail: the words and whether the deadline has gone by. */
export const dueOf = (dueAt: string | null, now: Date): { due: string | null; late: boolean } => {
  if (!dueAt) return { due: null, late: false };
  const t = dueTextFor(dueAt, null, now);
  return { due: t.dueText, late: t.late };
};

/** The nearest submission deadline among some RFPs, or null. */
function earliestDeadline(db: Db, rfpIds: string[]): string | null {
  if (!rfpIds.length) return null;
  const dates = db
    .select({ d: rfp_opportunities.submission_deadline })
    .from(rfp_opportunities)
    .where(inArray(rfp_opportunities.rfp_id, rfpIds))
    .all()
    .map((r) => r.d)
    .filter((d): d is string => !!d)
    .sort();
  return dates[0] ?? null;
}

/** "Danielle (Dani) Smathers" reads as "Dani Smathers". */
function spokenName(name: string): string {
  const m = /^(\S+)\s+\(([^)]+)\)\s+(.+)$/.exec(name.trim());
  return m ? `${m[2]} ${m[3]}` : name;
}

/** "Confirmation needed: MFA coverage" reads as "MFA coverage" after the person's name. */
function subjectTail(subject: string): string {
  const i = subject.indexOf(": ");
  return i > 0 && i < 40 ? subject.slice(i + 2) : subject;
}

const FRESHNESS_WORDS = { deadline_disagrees: "deadline differs from the CRM", summary_before_files: "decision summary predates files" } as const;
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** G-07a L2: the lock's opening line, with the wrong passwords that kept coming after it. */
export function lockedTries(tries: number): string {
  const after = tries - ACCOUNT_LOCK.tries;
  const lead = "Ten wrong passwords in 15 minutes locked this account.";
  if (after <= 0) return lead;
  return `${lead} Since then, ${after} more ${after === 1 ? "has" : "have"} come in.`;
}

const KIND_ORDER = new Map(ACT_KINDS.map((k, i) => [k, i] as const));
const GROUP_ORDER = new Map(ACT_GROUPS.map((g, i) => [g.key, i] as const));
const PRIORITY_ORDER = new Map(PRIORITIES.map((p, i) => [p, i] as const));

/** The printed rule: group, then due ascending (no date last), then priority, then kind, then title. */
export function compareActs(a: Act, b: Act): number {
  const g = (GROUP_ORDER.get(a.group) ?? 0) - (GROUP_ORDER.get(b.group) ?? 0);
  if (g) return g;
  const ta = a.dueAt ? instantMs(a.dueAt) : Number.POSITIVE_INFINITY;
  const tb = b.dueAt ? instantMs(b.dueAt) : Number.POSITIVE_INFINITY;
  if (ta !== tb) return ta < tb ? -1 : 1;
  const p = (PRIORITY_ORDER.get(a.priority) ?? 0) - (PRIORITY_ORDER.get(b.priority) ?? 0);
  if (p) return p;
  const k = (KIND_ORDER.get(a.kind) ?? 0) - (KIND_ORDER.get(b.kind) ?? 0);
  if (k) return k;
  // D-304: the folded "N more experts" row follows the reminders it sits with.
  const more = Number(a.id === "remind_expert:more") - Number(b.id === "remind_expert:more");
  if (more) return more;
  return a.title.localeCompare(b.title);
}

type Draft = Omit<Act, "group" | "dueText" | "dueNow" | "late"> & { group?: ActGroup };

/** What each role can complete. A viewer only sees what waits on others; settling a past deadline is a super admin's. */
const VIEWER_ACTS = new Set<ActKind>(["waiting_sme", "waiting_buyer", "feedback_answered", "waiting_department"]);
const SUPER_ADMIN_ACTS = new Set<ActKind>(["confirm_sent"]);
const roleCanDo = (kind: ActKind, role: Role | undefined): boolean =>
  !role || role === "super_admin" ? true : role === "viewer" ? VIEWER_ACTS.has(kind) : !SUPER_ADMIN_ACTS.has(kind);

export type { Viewer } from "./viewer";

/** The open RFPs a viewer's acts come from, and the practice RFPs left out of every act. */
export interface OpenRfps {
  rfps: Array<typeof rfp_opportunities.$inferSelect>;
  hidden: Set<string>;
}

/** Full Today and Lite Today both list RFPs from here, so the two never disagree on which RFPs are open. */
export function openRfps(db: Db, viewer: Viewer): OpenRfps {
  // CRM-imported bids with no work here are pipeline, not a to-do list (crm-tracked.ts).
  const tracked = trackedOnlyRfpIds(db);
  // D-132: someone's practice RFP is on their Today only.
  const hidden = hiddenPractice(db, viewer.ids);
  const rfps = db.select().from(rfp_opportunities).all().filter((r) => !CLOSED_STATES.has(r.lifecycle_state) && !tracked.has(r.rfp_id) && !hidden.has(r.rfp_id));
  return { rfps, hidden };
}

const isMeFor = (viewer: Viewer) => (id: string | null | undefined) => !!id && isViewerId(viewer, id);

/** The person's open acts: every open RFP's, and the team-wide ones. Today and the rail read these. */
export function openActs(db: Db, viewer: Viewer, now: Date = new Date(), part: Part = untimed): Act[] {
  const open = part("rfps", () => openRfps(db, viewer));
  const drafts = [...rfpDrafts(db, viewer, open.rfps, now, part), ...part("team", () => teamDrafts(db, viewer, open.rfps, now))];
  return part("finish", () => finishActs(db, viewer, open, drafts, now));
}

/**
 * D-469: one RFP's acts, exactly as `openActs` has them, without working out every other open RFP's.
 * Of the team-wide acts it reads only the parts that can name an RFP (teamDrafts with whole false), because
 * some belong to an RFP and the Remind rows take the place of acts across RFPs.
 */
export function rfpActs(db: Db, viewer: Viewer, rfp_id: string, now: Date = new Date()): Act[] {
  const open = openRfps(db, viewer);
  const one = open.rfps.filter((r) => r.rfp_id === rfp_id);
  const team = teamDrafts(db, viewer, open.rfps, now, false).filter((d) => d.rfpId === rfp_id);
  return finishActs(db, viewer, open, [...rfpDrafts(db, viewer, one, now), ...team], now).filter((a) => a.rfpId === rfp_id);
}

/** The acts that belong to each of these RFPs: their stages, asks and comments. */
/** What a kept act on one viewer's Today carries, so a line it covers never shows on Today beside it. */
interface Kept {
  isPursued: boolean;
  isMe: (id: string | null | undefined) => boolean;
  /** Final QA's act (start or sign-off) is on Today. */
  qaAct: boolean;
  /** Every answer the not-checked line names has its own recheck row. */
  rechecked: boolean;
}

/**
 * D-481 step 3 (plan rev 26, Code 18 Nov): the lines a kept act carries. A writer's questions are their draft_assigned
 * (not drafted) and review_answers or review_section (drafted, waiting for approval); gates are decide_gates until a
 * pursue is recorded; Final QA's line is start_final_qa or sign_off_final_qa while one shows; answers not checked are
 * the recheck rows when those name every one.
 */
function carried(l: OpenLine, k: Kept): boolean {
  if (l.check === "questions_approved") return typeof l.person === "string" && k.isMe(l.person);
  if (l.check === "open_gates") return !k.isPursued;
  if (l.check === "final_qa") return k.qaAct;
  return l.check === "answers_checked" && k.rechecked;
}

type AnswerVersion = Pick<typeof response_items.$inferSelect, "response_item_id" | "requirement_id" | "status" | "governance_flags" | "owner_approved_by">;

/** One RFP's answer versions and approvals, newest approval first. The words stay unread: a long RFP has megabytes of them, and this runs after every press. */
export const answerRecord = (db: Db, rfp_id: string) =>
  keptAtRevision(db, "answer_record", rfp_id, "", () => {
    const versions: AnswerVersion[] = db
      .select({
        response_item_id: response_items.response_item_id,
        requirement_id: response_items.requirement_id,
        status: response_items.status,
        governance_flags: response_items.governance_flags,
        owner_approved_by: response_items.owner_approved_by,
      })
      .from(response_items)
      .where(eq(response_items.rfp_id, rfp_id))
      .orderBy(asc(response_items.version))
      .all();
    const approvals = db
      .select({ related_object_id: workflow_events.related_object_id, metadata: workflow_events.metadata, reason: workflow_events.reason, actor_id: workflow_events.actor_id })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "response_item.approved")))
      .orderBy(desc(workflow_events.sequence))
      .all();
    return {
      versionById: new Map(versions.map((v) => [v.response_item_id, v] as const)),
      latestAnswer: new Map(versions.map((v) => [v.requirement_id, v] as const)),
      approvals,
    };
  });

function rfpDrafts(db: Db, viewer: Viewer, rfps: OpenRfps["rfps"], now: Date, part: Part = untimed): Draft[] {
  const isMe = isMeFor(viewer);
  const drafts: Draft[] = [];
  const today = startOfDay(now).getTime();
  const rfpIds = rfps.map((r) => r.rfp_id);
  const roster = new Map(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name] as const));

  const milestones = rfpIds.length
    ? db.select().from(project_milestones).where(inArray(project_milestones.rfp_id, rfpIds)).orderBy(asc(project_milestones.planned_at)).all()
    : [];
  const openMilestones = milestones.filter((m) => m.status !== "complete");
  const nextMilestone = (rfpId: string) => openMilestones.find((m) => m.rfp_id === rfpId && instantMs(m.planned_at) >= today) ?? null;

  const liveJobs = rfpIds.length
    ? db.select().from(jobs).where(and(inArray(jobs.rfp_id, rfpIds), inArray(jobs.status, ["queued", "running"]))).all()
    : [];
  const jobFor = (rfpId: string, kind: StepKind | typeof DRAFTING_KIND) => {
    const j = liveJobs.find((x) => x.rfp_id === rfpId && x.kind === kind);
    if (!j) return null;
    return `${j.progress_message ?? `${label(kind)} running`}${j.progress ? `, ${Math.round(j.progress * 100)}%` : ""}`;
  };


  const crm = crmSays(db, rfps);
  // Zoom-out step 5: the finals already in, and the bids whose final someone skipped, read once for all of them.
  const finals = { in: rfpsWithFinal(db, rfpIds), skipped: skippedBids(db) };
  const receipts = latestLiveReceipts(db, rfpIds);
  // D-481 step 3: open work for the RFPs whose pages list it, read once for all of them.
  const openFor = part("open_work", () => openWorkMany(db, rfps.filter((r) => listsOpenWork(r.lifecycle_state)).map((r) => r.rfp_id), { viewer: new Set(viewer.ids), now }));
  const lineNameMap = openFor.size ? lineNames(db) : new Map<string, string>();

  for (const rfp of rfps) {
    const short = rfpShortName(rfp);
    const base = { rfpId: rfp.rfp_id, rfpName: rfp.rfp_name };
    const root = `/rfps/${rfp.rfp_id}`;
    const next = nextMilestone(rfp.rfp_id);
    const blockerDue = next?.planned_at ?? rfp.submission_deadline ?? null;
    const said = crm.get(rfp.rfp_id);

    // Sent and waiting to hear: the prep acts are moot. Only the receipt is still asked for, and the
    // result when the CRM already has one (D-497: the CRM never records it here by itself).
    if (AWAITING_STATES.has(rfp.lifecycle_state)) {
      const receipt = receiptAct(receipts, rfp, base, short, root);
      if (receipt) drafts.push(receipt);
      const final = finalAct(receipts, rfp, base, short, root, finals);
      if (final) drafts.push(final);
      if (said && (said.word === "won" || said.word === "lost")) drafts.push(crmOutcomeAct(rfp, base, short, root, said));
      continue;
    }

    // confirm_sent (D-088): the deadline passed with the RFP still open. One question replaces
    // the rest of its acts, so nothing about a bid that's over lingers.
    if (pastDeadline(rfp, now)) {
      drafts.push(confirmSentAct(rfp, base, short, root, said, true));
      continue;
    }

    // D-497 (B17): before the deadline, the CRM says the bid went out or was passed. The same question
    // asks a person, and the RFP's other acts stay: the CRM's word alone never takes work off a list.
    if (said) drafts.push(confirmSentAct(rfp, base, short, root, said, false));

    // assign_owner: past package acquisition (the package act comes first), nobody accountable.
    if (!rfp.opportunity_owner_id && rfp.lifecycle_state !== "package_acquisition") {
      const when = next ? (instantMs(next.planned_at) < startOfDayIn(now, teamZone(), 1).getTime() ? "today" : shortDate(next.planned_at)) : null;
      drafts.push({
        ...base,
        id: `assign_owner:${rfp.rfp_id}`,
        kind: "assign_owner",
        title: "Assign a deal owner and lead",
        objectLabel: next ? `${short} · ${lowerFirst(next.title)} milestone is due ${when}` : `${short} · no owner yet`,
        dueAt: next?.planned_at ?? null,
        dueLabel: null,
        evidenceSummary: next
          ? `Nobody owns ${short} yet. The ${lowerFirst(next.title)} milestone is planned for ${shortDate(next.planned_at)} and needs a person accountable for the pursuit and a lead who runs the response.`
          : `Nobody owns ${short} yet. Name the person accountable for the pursuit and the lead who runs the response.`,
        // The link opens the Assign dialog it names.
        href: `${root}?assign=1`,
        stage: "RFP",
        formKind: "assign_owner",
        priority: "deadline_risk",
      });
    }

    // confirm_fields: the latest row per field that extraction couldn't settle.
    const fields = db.select().from(extracted_fields).where(eq(extracted_fields.rfp_id, rfp.rfp_id)).orderBy(asc(extracted_fields.created_at)).all();
    const latest = new Map(fields.map((f) => [f.field_name, f] as const));
    const open = [...latest.values()].filter((f) => f.status === "missing" || f.status === "ambiguous" || f.status === "conflicting" || dateToConfirm(f, rfp));
    if (open.length > 0) {
      const missing = open.filter((f) => f.status === "missing").length;
      const ambiguous = open.filter((f) => f.status === "ambiguous").length;
      const conflicting = open.filter((f) => f.status === "conflicting").length;
      const found = open.filter((f) => f.status === "found").length;
      const critical = open.filter((f) => CRITICAL_FIELDS.has(f.field_name));
      const read = readSummary(db, rfp.rfp_id);
      const parts = [missing && `${missing} missing`, ambiguous && `${ambiguous} ambiguous`, conflicting && `${conflicting} conflicting`, found && `${count(found, "date")} found to confirm`].filter(Boolean);
      drafts.push({
        ...base,
        id: `confirm_fields:${rfp.rfp_id}`,
        kind: "confirm_fields",
        title: missing === open.length ? `Fill ${count(open.length, "missing field")}` : `Confirm ${count(open.length, "field")}`,
        objectLabel: missing === open.length ? `${short} · not stated in the package text` : `${short} · ${parts.join(", ")}`,
        dueAt: next?.planned_at ?? null,
        dueLabel: null,
        evidenceSummary:
          `${read} ${missing === open.length ? `These ${count(open.length, "field")} were not stated there.` : `${parts.join(", ")} after reading it.`}` +
          (critical.length ? ` ${critical.map((f, i) => (i ? lowerFirst(fieldLabel(f.field_name)) : fieldLabel(f.field_name))).join(" and ")} ${critical.length === 1 ? "is a date" : "are dates"} the plan depends on.` : "") +
          (found ? " Dates found in the package are filled in for you to check; Today reminds you of a date once someone confirms it." : "") +
          " Leave a field empty to keep it open.",
        href: `${root}/extraction`,
        stage: "Triage › Fields",
        formKind: "confirm_fields",
        counts: { unverified: missing + ambiguous, contradicts: conflicting },
        priority: critical.length ? "deadline_risk" : "milestone_delay",
        running: jobFor(rfp.rfp_id, "extraction"),
      });
    }

    // decide_gates. A recorded pursue settles the gates as an act; any still open wait on the
    // Submit checklist as conditions to confirm, with no due date of their own.
    const gates = db.select().from(requirement_gates).where(and(eq(requirement_gates.rfp_id, rfp.rfp_id), eq(requirement_gates.final_disposition, "unresolved"))).all();
    if (gates.length > 0 && !pursued(db, rfp.rfp_id)) {
      const byClass = new Map<string, number>();
      for (const g of gates) byClass.set(g.system_classification, (byClass.get(g.system_classification) ?? 0) + 1);
      const suggestion = [...byClass.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([c, n]) => `${n} ${lowerFirst(encode("gate_classification", c).label)}`)
        .join(", ");
      const gateMilestone = openMilestones.find((m) => m.rfp_id === rfp.rfp_id && /gate/i.test(`${m.title} ${m.milestone_type}`)) ?? null;
      drafts.push({
        ...base,
        id: `decide_gates:${rfp.rfp_id}`,
        kind: "decide_gates",
        title: `Decide ${count(gates.length, "gate")}`,
        objectLabel: `${short} · suggested ${suggestion}`,
        dueAt: gateMilestone?.planned_at ?? null,
        dueLabel: null,
        evidenceSummary: `${count(gates.length, "gate")} can make TSI not eligible if ${gates.length === 1 ? "it is" : "they are"} not met. Signet suggests ${suggestion}. None counts as decided until a person records a decision with a reason.`,
        href: `${root}/requirements`,
        stage: "Triage › Requirements",
        formKind: "decide_gates",
        counts: { unverified: gates.length, suggested: true },
        priority: "critical_gate",
        running: jobFor(rfp.rfp_id, "extraction"),
      });
    }

    // D-271: an expert asked about a gate says TSI can't meet it as written. The gate stays open, and it comes back
    // to the person who sent it to decide, before or after pursue.
    const cannot = [...askedByGate(db, rfp.rfp_id).entries()]
      .map(([gate_id, asked]) => ({ gate_id, said: asked.filter((a) => a.verdict === "cannot") }))
      .filter((g) => g.said.length);
    if (cannot.length) {
      const open = db.select().from(requirement_gates).where(and(inArray(requirement_gates.gate_id, cannot.map((g) => g.gate_id)), eq(requirement_gates.final_disposition, "unresolved"), isNull(requirement_gates.decided_by))).all();
      const rows = new Map(open.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(inArray(requirements.requirement_id, open.map((g) => g.requirement_id))).all().map((r) => [r.id, r] as const) : []);
      const said = open
        .map((g) => ({ gate: g, row: rows.get(g.requirement_id), who: cannot.find((c) => c.gate_id === g.gate_id)!.said }))
        .filter((x) => x.row)
        .sort((a, b) => a.row!.ordinal - b.row!.ordinal);
      if (said.length) {
        const first = said[0];
        const named = rowNamer(db, rfp.rfp_id);
        const label = (x: (typeof said)[number]) => named(x.gate.requirement_id);
        const names = [...new Set(said.flatMap((x) => x.who.map((w) => w.name)))];
        const senders = new Set(said.flatMap((x) => x.who.map((w) => db.select({ by: sme_questions.dispatch_approved_by }).from(sme_questions).where(eq(sme_questions.sme_question_id, w.sme_question_id)).get()?.by ?? null)));
        drafts.push({
          ...base,
          id: `gate_cannot:${rfp.rfp_id}`,
          kind: "decide_gates",
          title: said.length === 1 ? `${first.who[0].name}${first.who.length > 1 ? ` and ${count(first.who.length - 1, "other")}` : ""} cannot meet ${label(first)} as written` : `Experts cannot meet ${count(said.length, "gate")} as written`,
          objectLabel: `${short} · ${said.map(label).join(", ")}`,
          dueAt: blockerDue,
          dueLabel: null,
          evidenceSummary: `${names.join(", ")} said TSI cannot meet ${said.length === 1 ? "it" : "them"} as written. ${said.length === 1 ? "The gate stays open" : "The gates stay open"} until a person records a decision; read what they said on Requirements.`,
          href: `${root}/requirements?req=${encodeURIComponent(first.gate.requirement_id)}`,
          stage: "Triage › Requirements",
          formKind: "link",
          priority: "critical_gate",
          mine: [...senders].some((by) => !!by && isMe(by)),
        });
      }
    }

    // D-455: an expert said a gate is not theirs, and nobody said TSI meets it since. It never passes on its own; it
    // comes back to the person who sent it, with who the expert named, to send it on or decide it.
    const redirected = [...askedByGate(db, rfp.rfp_id).entries()].filter(([, a]) => verdictState(a) === "redirected").map(([gate_id, a]) => ({ gate_id, said: a.filter((x) => x.verdict === "not_ours") }));
    if (redirected.length) {
      const open = db.select().from(requirement_gates).where(and(inArray(requirement_gates.gate_id, redirected.map((g) => g.gate_id)), eq(requirement_gates.final_disposition, "unresolved"), isNull(requirement_gates.decided_by))).all();
      const rows = new Map(open.length ? db.select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal }).from(requirements).where(inArray(requirements.requirement_id, open.map((g) => g.requirement_id))).all().map((r) => [r.id, r] as const) : []);
      const said = open
        .map((g) => ({ gate: g, row: rows.get(g.requirement_id), who: redirected.find((c) => c.gate_id === g.gate_id)!.said }))
        .filter((x) => x.row)
        .sort((a, b) => a.row!.ordinal - b.row!.ordinal);
      if (said.length) {
        const first = said[0];
        const named = rowNamer(db, rfp.rfp_id);
        const label = (x: (typeof said)[number]) => named(x.gate.requirement_id);
        const last = first.who.at(-1)!;
        const senders = new Set(said.flatMap((x) => x.who.map((w) => db.select({ by: sme_questions.dispatch_approved_by }).from(sme_questions).where(eq(sme_questions.sme_question_id, w.sme_question_id)).get()?.by ?? null)));
        drafts.push({
          ...base,
          id: `gate_not_ours:${rfp.rfp_id}`,
          kind: "decide_gates",
          title: said.length === 1 ? `${last.name} says ${label(first)} is not theirs` : `Experts say ${count(said.length, "gate")} are not theirs`,
          objectLabel: `${short} · ${said.map(label).join(", ")}`,
          dueAt: blockerDue,
          dueLabel: null,
          evidenceSummary: said.length === 1 ? `They said: ${last.note ?? "nobody named"}. Send the gate to that person, or record a decision.` : `${said.map((x) => `${label(x)}: ${x.who.at(-1)!.name} said ${x.who.at(-1)!.note ?? "nobody named"}`).join(". ")}. Send each gate on, or record a decision.`,
          href: `${root}/requirements?filter=gates&req=${encodeURIComponent(first.gate.requirement_id)}`,
          stage: "Triage › Requirements",
          formKind: "link",
          priority: "critical_gate",
          mine: [...senders].some((by) => !!by && isMe(by)),
        });
      }
    }

    const pkg = db.select().from(triage_decision_packages).where(eq(triage_decision_packages.rfp_id, rfp.rfp_id)).orderBy(desc(triage_decision_packages.version)).get();
    const decision = db.select().from(bid_decisions).where(eq(bid_decisions.rfp_id, rfp.rfp_id)).orderBy(desc(bid_decisions.decided_at), sql`rowid desc`).get();
    // Connor 10-21: a pursue decision nobody on the RFP owns is a super admin's; a writer sees it once the RFP is theirs.
    const onIt = isMe(rfp.opportunity_owner_id) || isMe(rfp.rfp_lead_id) || rfp.proposal_writer_ids.some(isMe);
    if (pkg && !decision && (viewer.role !== "writer" || onIt)) {
      drafts.push({
        ...base,
        id: `record_decision:${rfp.rfp_id}`,
        kind: "record_decision",
        title: "Record the pursue decision",
        objectLabel: `${short} · ${rfp.work_started_before_decision ? "work started before the decision" : "decision package ready"}`,
        // A blocker with no date of its own is due by the next milestone, else the deadline.
        dueAt: pkg.decision_due_at ?? blockerDue,
        dueLabel: null,
        evidenceSummary:
          `The decision package is ready. Signet suggests ${label(pkg.recommended_decision).toLowerCase()} (${bandFor(pkg.recommendation_confidence)} confidence, ${pkg.recommendation_confidence.toFixed(2)}). Final decision: not yet recorded.` +
          (rfp.work_started_before_decision ? " Work has already started ahead of it." : ""),
        href: `${root}/decision`,
        stage: "Triage › Decision",
        formKind: "stage_form",
        priority: "overdue_decision",
      });
    }
    // assign_tier and approve_plan are one act, "Confirm tier and plan", on Plan & assign.
    // assign_tier is the pursued RFP with no tier recorded; approve_plan the one with a tier and a plan to approve.
    const tier = currentTierAssignment(db, rfp.rfp_id);
    const rfpMilestones = milestones.filter((m) => m.rfp_id === rfp.rfp_id);
    const drafting = jobFor(rfp.rfp_id, "plan");
    const planLine = (first: (typeof rfpMilestones)[number] | undefined) =>
      drafting ? "The plan is being drafted for it." : first ? `The plan has ${count(rfpMilestones.length, "milestone")}, starting with ${lowerFirst(first.title)} on ${shortDate(first.planned_at)}.` : "The plan is not drafted yet.";
    if (decision && (decision.decision === "pursue" || decision.decision === "conditional_pursue") && !tier && rfp.lifecycle_state === "pursue_approved") {
      drafts.push({
        ...base,
        id: `assign_tier:${rfp.rfp_id}`,
        kind: "assign_tier",
        title: "Confirm tier and plan",
        objectLabel: `${short} · ${label(decision.decision).toLowerCase()} recorded`,
        dueAt: blockerDue,
        dueLabel: null,
        evidenceSummary: `The pursue decision is recorded (${label(decision.decision).toLowerCase()}, ${actorName(decision.decision_owner_id, roster)}).${pkg ? ` Signet suggests the ${label(pkg.recommended_support_tier).toLowerCase()} tier.` : ""} ${planLine(rfpMilestones[0])} The tier and the plan are confirmed together.`,
        href: `${root}/plan#confirm-h`,
        stage: "Plan & assign",
        formKind: "stage_form",
        priority: "overdue_decision",
        running: drafting,
      });
    }

    // approve_plan: a tier is recorded and the plan waits for a person, drafted or not (D-545).
    if (rfp.lifecycle_state === "tier_assigned") {
      const first = rfpMilestones[0];
      drafts.push({
        ...base,
        id: `approve_plan:${rfp.rfp_id}`,
        kind: "approve_plan",
        title: "Confirm tier and plan",
        objectLabel: `${short} · ${rfp.support_tier ? `${label(rfp.support_tier).toLowerCase()} tier` : count(rfpMilestones.length, "milestone")}`,
        dueAt: first?.planned_at ?? blockerDue,
        dueLabel: null,
        evidenceSummary: `${planLine(first)} It is not the plan of record until a person confirms it.`,
        href: `${root}/plan#confirm-h`,
        stage: "Plan & assign",
        formKind: "stage_form",
        priority: "milestone_delay",
        running: drafting,
      });
    }

    // review_answers and recheck_override read the latest version per requirement.
    const { versionById, latestAnswer, approvals } = answerRecord(db, rfp.rfp_id);
    const waitingApproval = (v: AnswerVersion | undefined): v is AnswerVersion =>
      !!v && (v.status === "drafted" || v.status === "needs_domain_review" || v.status === "owner_review");

    // Writer view W1: a section marked ready is one review, read in document order from its first answer.
    const states = sectionStates(db, rfp.rfp_id);
    const outline = states.size ? outlineSections(db, rfp.rfp_id) : [];
    const inReadySection = new Set<string>();
    for (const section of outline) {
      const state = states.get(section.section_id);
      if (!state) continue;
      const name = sectionName(section);
      const title = section.label ? `${section.label} ${section.title}` : section.title;
      if (state.state === "ready") {
        for (const id of section.question_ids) inReadySection.add(id);
        const waiting = section.question_ids.map((id) => latestAnswer.get(id)).filter(waitingApproval);
        if (!waiting.length) continue;
        const totals = countVerdicts(waiting.flatMap((v) => v.governance_flags));
        const by = firstName(actorName(state.by, roster));
        drafts.push({
          ...base,
          id: `review_section:${rfp.rfp_id}:${section.section_id}`,
          kind: "review_section",
          title: `Review ${title}`,
          objectLabel: `${short} · ${count(waiting.length, "answer")}, marked ready by ${by}`,
          dueAt: blockerDue,
          dueLabel: null,
          evidenceSummary: `${by} marked ${name} ready for review. ${count(waiting.length, "answer")} ${waiting.length === 1 ? "waits" : "wait"} for approval, from the first in document order.`,
          href: `${root}/review/approve?requirement=${encodeURIComponent(waiting[0].requirement_id)}`,
          stage: "Review › To approve",
          formKind: "link",
          counts: { blocked: totals.blocked, contradicts: totals.contradicts, unverified: totals.unverified },
          priority: "milestone_delay",
        });
      } else if (state.marked_by && state.by !== state.marked_by) {
        // Reopened by someone else: it came back to the writer who marked it, until they mark it ready again.
        const by = firstName(actorName(state.by, roster));
        drafts.push({
          ...base,
          id: `section_returned:${rfp.rfp_id}:${section.section_id}`,
          kind: "section_returned",
          title: `${by} reopened ${title}`,
          objectLabel: `${short} · ${state.reason ?? "no reason given"}`,
          dueAt: blockerDue,
          dueLabel: null,
          evidenceSummary: `${by} sent ${name} back${state.reason ? `: “${state.reason}”` : ""}. Mark it ready again when it is done.`,
          href: sectionInDocument(rfp.rfp_id, section.section_id),
          stage: "Draft › Document",
          formKind: "link",
          priority: "milestone_delay",
          mine: isMe(state.marked_by),
        });
      }
    }

    const inReview = [...latestAnswer.values()].filter((v) => waitingApproval(v) && !inReadySection.has(v.requirement_id));
    if (inReview.length > 0) {
      const flagged = inReview.filter((v) => v.governance_flags.some((f) => f.verdict !== "green")).length;
      // An edit leaves a version with no flags and no checks: it is not clean until Run checks reads it (D-050).
      const checked = checkedVersions(db, inReview.map((v) => v.response_item_id));
      const unchecked = inReview.filter((v) => !checked.has(v.response_item_id) && !v.governance_flags.some((f) => f.verdict !== "green")).length;
      const clean = inReview.length - flagged - unchecked;
      const tally = `${clean} with no flags, ${flagged} flagged${unchecked ? `, ${unchecked} not checked yet` : ""}`;
      const totals = countVerdicts(inReview.flatMap((v) => v.governance_flags));
      const draftMilestone = openMilestones.find((m) => m.rfp_id === rfp.rfp_id && /draft/i.test(`${m.title} ${m.milestone_type}`)) ?? null;
      drafts.push({
        ...base,
        id: `review_answers:${rfp.rfp_id}`,
        kind: "review_answers",
        title: `Review ${count(inReview.length, "answer")}`,
        objectLabel: `${short} · ${tally}`,
        dueAt: draftMilestone?.planned_at ?? null,
        dueLabel: null,
        evidenceSummary: `${count(inReview.length, "answer")} ${inReview.length === 1 ? "is" : "are"} drafted and waiting for a person: ${tally}. Nothing is approved until someone approves it by name.`,
        href: `${root}/drafting?filter=review`,
        stage: "Draft › Answers",
        formKind: "review_answers",
        counts: { blocked: totals.blocked, contradicts: totals.contradicts, unverified: totals.unverified },
        priority: "milestone_delay",
      });
    }

    // D-481 step 3: assign_writers (D-302) is open work's no-writer line now, an open_line act below.

    // draft_assigned: questions this actor owns that have no draft yet, until final QA starts.
    // D-481 step 3: the viewer's questions that `questionStates` calls not drafted, the part of their open-work line this act carries.
    if (!PAST_DRAFTING.has(rfp.lifecycle_state)) {
      const notDrafted = new Set(questionStates(db, rfp.rfp_id).filter((q) => !q.drafted && q.owner !== null && isViewerId(viewer, q.owner)).map((q) => q.requirement_id));
      const mine = notDrafted.size
        ? db
            .select({ id: requirements.requirement_id, label: requirements.source_label, ordinal: requirements.ordinal })
            .from(requirements)
            .where(and(eq(requirements.rfp_id, rfp.rfp_id), eq(requirements.kind, "question")))
            .orderBy(asc(requirements.ordinal))
            .all()
            .filter((q) => notDrafted.has(q.id))
        : [];
      if (mine.length > 0) {
        const named = rowNamer(db, rfp.rfp_id);
        const labels = mine.map((q) => named(q.id));
        const shown = labels.length > 4 ? `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more` : labels.join(", ");
        const draftMilestone = openMilestones.find((m) => m.rfp_id === rfp.rfp_id && /draft/i.test(`${m.title} ${m.milestone_type}`)) ?? null;
        drafts.push({
          ...base,
          id: `draft_assigned:${rfp.rfp_id}`,
          kind: "draft_assigned",
          title: `Draft ${count(mine.length, "question")} assigned to you`,
          objectLabel: `${short} · ${shown}`,
          dueAt: draftMilestone?.planned_at ?? null,
          dueLabel: null,
          evidenceSummary: `You own ${count(mine.length, "question")} on ${short} with no draft yet: ${shown}. The Document opens at the first.`,
          href: openAnswer(rfp.rfp_id, mine[0].id),
          stage: "Draft › Document",
          formKind: "link",
          priority: "milestone_delay",
          running: jobFor(rfp.rfp_id, "drafting"),
        });
      }
    }

    const seenReq = new Set<string>();
    // D-481 step 3 (Code, 18 Nov): the answers a recheck row names; open work's not-checked line for them is that row's.
    const rechecked = new Set<string>();
    let named: ReturnType<typeof rowNamer> | null = null;
    for (const ev of approvals) {
      const overridden = (ev.metadata.overridden_flags as unknown[] | undefined) ?? [];
      const item = ev.related_object_id ? versionById.get(ev.related_object_id) : undefined;
      if (!item || seenReq.has(item.requirement_id)) continue;
      seenReq.add(item.requirement_id);
      if (overridden.length === 0) continue;
      const current = latestAnswer.get(item.requirement_id);
      if (!current || current.response_item_id !== item.response_item_id || !isApprovedStatus(item.status)) continue;
      // The event is the record of the override; the flags list says what's still on the answer now.
      const hard = item.governance_flags.filter((f) => f.verdict === "blocked" || f.verdict === "red");
      // D-585: the row's name as open work names it, so the two match.
      named ??= rowNamer(db, rfp.rfp_id);
      const ref = named(item.requirement_id);
      const counts = hard.length ? countVerdicts(hard) : null;
      const what = hard.length ? hard.map((f) => flagPhrase(f)).join(", ") : overridden.map(String).join(", ");
      const over = hard.length ? hard.map((f) => lowerFirst(encodeFlag(f).label)).join(" and ") : count(overridden.length, "flag");
      const reason = (ev.metadata.override_reason as string | undefined) ?? ev.reason;
      rechecked.add(ref);
      drafts.push({
        ...base,
        id: `recheck_override:${item.response_item_id}`,
        kind: "recheck_override",
        title: `Recheck ${ref}, approved over flags`,
        objectLabel: `${short} · ${what}`,
        dueAt: rfp.submission_deadline,
        dueLabel: "Before export",
        evidenceSummary:
          `${actorName(item.owner_approved_by ?? ev.actor_id, roster)} approved ${ref} over ${over}: ${what}.` +
          (reason ? ` Reason given: "${reason}"` : "") +
          (hard.length ? "" : " The checks have not run on this version yet.") +
          " Recheck the answer before it goes into an export.",
        href: `${root}/drafting?requirement=${item.requirement_id}`,
        stage: "Draft › Answers",
        formKind: "link",
        ...(counts ? { counts: { blocked: counts.blocked, contradicts: counts.contradicts } } : {}),
        priority: "package_blocker",
      });
    }

    // attest_package (D-151: the Triage checks). Before the bid decision only. A pursue waits on them only with
    // D-520's switch turned back; by default they are a question to check, below the blockers.
    if (TRIAGE_STATES.has(rfp.lifecycle_state) && !triageAttested(db, rfp.rfp_id)) {
      const triage = stageStatus(db, rfp.rfp_id, "triage");
      const how = triage.methods.map((m) => label(m).toLowerCase()).join(" and ");
      // With no files there is nothing to confirm yet, so the act asks for the files.
      const noFiles = !db.select({ id: package_items.package_item_id }).from(package_items).where(onPackage(rfp.rfp_id)).limit(1).get();
      const waits = pursueWaitsOnTriage(db, rfp.rfp_id);
      const what = triage.portal ? "portal and downloadable files" : "downloadable files";
      const after = waits ? " A pursue decision waits on it." : "";
      drafts.push({
        ...base,
        id: `attest_package:${rfp.rfp_id}`,
        kind: "attest_package",
        title: noFiles ? "Add the RFP's files" : waits ? "Confirm the Triage checks" : `Check the ${what}`,
        objectLabel: `${short} · ${what}`,
        // A question has no due date of its own; a blocker takes the next milestone's.
        dueAt: noFiles || waits ? blockerDue : null,
        dueLabel: null,
        evidenceSummary: noFiles
          ? "No files are in yet. Add the RFP's files, or convert the Intake item that carries them; the Triage checks come after."
          : triage.portal
            ? `Record what the portal held when the files were pulled: its name and link, and that every downloadable file is here.${after}`
            : `The files say this is submitted by ${how}, so there are no portal checks. Record that every file the buyer sent is here.${after}`,
        href: `${root}/package`,
        stage: "Triage › Files and checks",
        formKind: "attest_package",
        priority: noFiles || waits ? "package_blocker" : "content",
      });
    }

    // addendum_review (D-032): a file added after the questions were read, not yet checked against them.
    const addenda = isAwaiting(rfp.lifecycle_state) ? [] : addendaToCheck(db, rfp.rfp_id);
    if (addenda.length) {
      const mentioned = new Set(addenda.flatMap((a) => a.mentions.map((m) => m.label)));
      const drafted = addenda.reduce((n, a) => n + a.drafted, 0);
      const moves = addenda.flatMap((a) => a.dates);
      const names = addenda.map((a) => a.name);
      const what = [
        mentioned.size ? `names ${count(mentioned.size, "question")}` : "",
        moves.length ? `moves the ${moves.map((d) => (d.field === "submission_deadline" ? "submission deadline" : "questions deadline")).join(" and ")}` : "",
      ].filter(Boolean);
      drafts.push({
        ...base,
        id: `addendum_review:${rfp.rfp_id}`,
        kind: "addendum_review",
        title: addenda.length === 1 ? `Check what ${names[0]} changes` : `Check what ${addenda.length} new files change`,
        objectLabel: `${short} · ${what.length ? what.join(", ") : "arrived after the questions were read"}`,
        dueAt: rfp.submission_deadline,
        dueLabel: null,
        evidenceSummary:
          `${names.join(", ")} arrived after the questions were read.` +
          (what.length ? ` ${addenda.length === 1 ? "It" : "Together they"} ${what.join(" and ")}.` : "") +
          (drafted ? ` ${count(drafted, "answer")} already drafted may need another look.` : "") +
          " Read it on Files, apply what holds and mark it checked.",
        href: `${root}/package`,
        stage: "Triage › Files and checks",
        formKind: "link",
        priority: moves.length ? "deadline_risk" : "package_blocker",
      });
    }

    // send_buyer_questions, waiting_buyer (D-102): questions written for the buyer and not sent,
    // due by the questions deadline; the sent ones wait on the buyer until an answer is recorded.
    const buyer = buyerQa(db, rfp.rfp_id);
    const due = buyer.questions_deadline;
    const dueMs = instantMs(due, rfp.submission_timezone);
    const passed = !!due && dueMs < now.getTime();
    // D-120: suggested questions count here too while the buyer still takes questions.
    const suggested = passed ? 0 : openSuggestions(db, rfp.rfp_id).length;
    if (buyer.drafts.length || suggested) {
      const n = buyer.drafts.length;
      drafts.push({
        ...base,
        id: `send_buyer_questions:${rfp.rfp_id}`,
        kind: "send_buyer_questions",
        title: n
          ? passed
            ? `Send or drop ${count(n, "question")} for the buyer`
            : `Send ${count(n, "question")} to the buyer`
          : `Review ${count(suggested, "suggested question")} for the buyer`,
        objectLabel: `${short} · ${due ? `${passed ? "questions deadline passed" : "questions due"} ${monthDay(due)}` : "no questions deadline stated"}`,
        // Once the questions deadline has passed it is no longer a deadline to rank by: the line stays, as
        // Anytime, under the work with real dates (Nikki, Nov 9: an unsent question led Oakland as late for weeks).
        dueAt: passed ? null : due,
        dueLabel: null,
        evidenceSummary:
          (n ? `${count(n, "question")} for the buyer ${n === 1 ? "is" : "are"} written and not sent. ` : "") +
          (suggested ? `${count(suggested, "question")} ${suggested === 1 ? "was" : "were"} suggested from what the RFP leaves unclear: add the ones worth asking. ` : "") +
          (passed ? "The questions deadline has passed: send them if the buyer still takes questions, or drop them. " : "") +
          "Copy them on Plan & assign › Buyer Q&A, send them the way the RFP asks, and mark them sent. Nothing sends from this app.",
        href: `${root}/qa`,
        stage: "Plan & assign › Buyer Q&A",
        formKind: "link",
        priority: due && !passed && dueMs - now.getTime() < 3 * DAY_MS ? "deadline_risk" : "content",
      });
    }
    // D-259: with nothing written for the buyer, the questions deadline is still worth a reminder in its last days.
    const asked = buyer.drafts.length + buyer.sent.length + buyer.answered.length;
    if (!suggested && !asked && due && !passed && dueMs - now.getTime() <= QUESTIONS_NOTICE * DAY_MS) {
      drafts.push({
        ...base,
        id: `send_buyer_questions:${rfp.rfp_id}`,
        kind: "send_buyer_questions",
        title: "Questions to the buyer close soon",
        objectLabel: `${short} · questions due ${monthDay(due)}`,
        reminder: { what: "Questions due", at: due, zone: rfp.submission_timezone },
        dueAt: due,
        dueLabel: null,
        evidenceSummary:
          "Nothing is written for the buyer yet. If anything in the RFP is unclear, write it on Plan & assign › Buyer Q&A and send it the way the RFP asks before then. If not, let the date pass. Nothing sends from this app.",
        href: `${root}/qa`,
        stage: "Plan & assign › Buyer Q&A",
        formKind: "link",
        priority: dueMs - now.getTime() < 3 * DAY_MS ? "deadline_risk" : "content",
      });
    }
    // pre_bid_meeting (D-259): a reminder in the week before the buyer's meeting, until it starts.
    const preBid = rfp.pre_bid_datetime;
    const toMeeting = preBid ? new Date(preBid).getTime() - now.getTime() : NaN;
    if (preBid && toMeeting > 0 && toMeeting <= PRE_BID_NOTICE * DAY_MS) {
      drafts.push({
        ...base,
        id: `pre_bid_meeting:${rfp.rfp_id}`,
        kind: "pre_bid_meeting",
        title: "Pre-bid meeting",
        reminder: { what: "Meeting", at: preBid, zone: rfp.submission_timezone },
        objectLabel: `${short} · ${formatDeadlineTime(preBid, rfp.submission_timezone)}`,
        dueAt: preBid,
        dueLabel: null,
        evidenceSummary: "The buyer holds a pre-bid meeting. Register or attend the way the RFP says; some buyers only take questions from bidders who came. Nothing here signs anyone up.",
        href: `${root}/plan`,
        stage: "Plan & assign",
        formKind: "link",
        priority: toMeeting < 2 * DAY_MS ? "deadline_risk" : "content",
      });
    }
    // D-259: the date the buyer said its answers would be posted. Waiting on them until then; past it, a person looks.
    const posted = rfp.q_and_a_release_datetime;
    const postedAt = posted ? new Date(posted).getTime() : NaN;
    const postedPassed = Number.isFinite(postedAt) && postedAt <= now.getTime();
    if (buyer.sent.length) {
      const oldest = buyer.sent.reduce((a, b) => ((a.sent_at ?? "") <= (b.sent_at ?? "") ? a : b));
      const n = count(buyer.sent.length, "question");
      drafts.push({
        ...base,
        id: `waiting_buyer:${rfp.rfp_id}`,
        kind: "waiting_buyer",
        title: postedPassed ? `Check for the buyer's answers to ${n}` : `Buyer's answers to ${n}`,
        objectLabel: `${short} · sent${oldest.sent_at ? ` ${monthDay(oldest.sent_at)}` : ""}`,
        dueAt: posted,
        dueLabel: null,
        evidenceSummary: postedPassed
          ? `The buyer said its answers would be posted ${weekdayDate(posted!)}, and none is recorded for the ${n} TSI sent. Look in the portal or your email, then record them on Plan & assign › Buyer Q&A.`
          : `${n} went to the buyer and no answer is recorded yet. When the answers come, in an addendum or an email, record them on Plan & assign › Buyer Q&A.`,
        href: `${root}/qa`,
        stage: "Plan & assign › Buyer Q&A",
        formKind: "link",
        ...(postedPassed
          ? { priority: "milestone_delay" as const }
          : { priority: "informational" as const, group: "waiting" as const, waitingOn: { name: rfp.issuer_name || "The buyer", status: posted ? `Answers due ${monthDay(posted)}` : "Awaiting answers" } }),
      });
    } else if (Number.isFinite(postedAt) && now.getTime() >= postedAt - DAY_MS && now.getTime() <= postedAt + ANSWERS_LOOK * DAY_MS) {
      // Answers to every bidder's questions can change what TSI writes, even when TSI asked nothing. A file that came in since is the answer.
      const since = new Date(postedAt - DAY_MS).toISOString();
      const arrived = !!db
        .select({ id: package_items.package_item_id })
        .from(package_items)
        .where(and(onPackage(rfp.rfp_id), gte(package_items.downloaded_or_captured_at, since)))
        .get();
      if (!arrived) {
        drafts.push({
          ...base,
          id: `buyer_answers_posted:${rfp.rfp_id}`,
          kind: "buyer_answers_posted",
          title: postedPassed ? "Look for the buyer's posted answers" : `Buyer's answers are posted ${weekdayDate(posted!)}`,
          objectLabel: `${short} · answers posted ${monthDay(posted!)}`,
          reminder: { what: "Answers posted", at: posted!, zone: rfp.submission_timezone },
          dueAt: posted,
          dueLabel: null,
          evidenceSummary: "The buyer posts its answers to bidders' questions then, usually as an addendum. Download it from the portal and add it on Files and checks, so the addendum check reads what changed.",
          href: `${root}/package`,
          stage: "Triage › Files and checks",
          formKind: "link",
          priority: postedPassed ? "milestone_delay" : "content",
        });
      }
    }

    // D-481 step 3 (plan rev 26, Design 18 Nov): open work's lines reach Today once each. A kept act carries some; the
    // viewer's own line is its own row; a line someone else holds is a Waiting row for the deal owner and the lead; and
    // every line nobody holds is one row per RFP that opens the list. Which RFPs read open work is the pages' choice
    // (`listsOpenWork`); inside it every act below reads facts on record, never the lifecycle state. Checks are records,
    // not gates (Connor, 18 Nov): an open line never hides an act, it is a warning beside it.
    const ow = openFor.get(rfp.rfp_id);
    const lines = ow?.lines ?? [];
    const qa = ow ? ow.work.facts.qa : null;
    const leadsIt = isViewerId(viewer, TEAM_QUEUE) || isMe(rfp.opportunity_owner_id) || isMe(rfp.rfp_lead_id);
    const notChecked = ow?.work.items.find((i) => i.check === "answers_checked")?.refs ?? [];
    const kept: Kept = {
      isPursued: lines.length > 0 && pursued(db, rfp.rfp_id),
      isMe,
      qaAct: qa?.state === "ready" || qa?.state === "in_qa",
      rechecked: notChecked.length > 0 && notChecked.every((r) => rechecked.has(r)),
    };
    const qStates = lines.some((l) => l.check === "questions_approved" && typeof l.person === "string") ? questionStates(db, rfp.rfp_id) : [];
    const lineRow = (l: OpenLine, title: string, extra: Partial<Draft>): Draft => ({
      ...base,
      id: `open_line:${rfp.rfp_id}:${l.key}`,
      kind: "open_line",
      title,
      objectLabel: `${short} · ${l.group === "before_final_qa" ? "usually done before final QA" : "before the send"}`,
      dueAt: rfp.submission_deadline,
      dueLabel: null,
      evidenceSummary: lineSub(l),
      href: l.place?.href ?? root,
      stage: l.place?.words.replace(/^Go to /, "") ?? "Overview",
      formKind: "link",
      priority: stopsOnlyTheSend(l) ? "package_blocker" : "milestone_delay",
      lines: [l.key],
      ...extra,
    });
    const team: OpenLine[] = [];
    for (const l of lines) {
      if (carried(l, kept)) continue;
      if (typeof l.person !== "string") {
        team.push(l);
        continue;
      }
      if (isMe(l.person)) {
        drafts.push(lineRow(l, l.words, { mine: true }));
        continue;
      }
      if (!leadsIt) continue;
      const name = lineFirstName(l.person, lineNameMap);
      let words = l.words;
      if (l.check === "questions_approved") {
        // Code (18 Nov): their drafted questions are review_answers on this Today already, so the row counts the rest.
        const k = qStates.filter((q) => q.owner === l.person && !q.drafted).length;
        if (k === 0) continue;
        words = `Waiting on ${name}: ${count(k, "question")} with no draft.`;
      }
      drafts.push(lineRow(l, words, { mine: false, group: "waiting", waitingOn: { name, status: words } }));
    }
    // D-302: the lines nobody holds are the team's, one row that opens the list; a writer sees it once the RFP is theirs.
    if (team.length && (leadsIt || viewer.role !== "writer" || rfp.proposal_writer_ids.some(isMe))) {
      drafts.push({
        ...base,
        id: `open_line:${rfp.rfp_id}:team`,
        kind: "open_line",
        title: `${count(team.length, "thing")} to do before the send`,
        objectLabel: `${short} · nobody is set for ${team.length === 1 ? "it" : "these"} yet`,
        dueAt: rfp.submission_deadline,
        dueLabel: null,
        evidenceSummary: team.map((l) => l.words).join(" "),
        href: `${root}/overview#ov-open`,
        stage: "Overview",
        formKind: "link",
        priority: team.some(stopsOnlyTheSend) ? "package_blocker" : "milestone_delay",
        lines: team.map((l) => l.key),
      });
    }
    // What is still open beside Final QA's act: a warning, never a reason to hide it.
    const besideQa = lines.filter((l) => l.check !== "final_qa");
    const stillOpen = besideQa.length ? ` Still open on ${short}: ${count(besideQa.length, "thing")}. The record keeps ${besideQa.length === 1 ? "it" : "them"}, and the list on the Overview has ${besideQa.length === 1 ? "it" : "them"}.` : "";
    // D-151: authorizing is the step the Submit checks hold back.
    const authorizable = (rfp.lifecycle_state === "final_qa" && qa?.state === "signed_off") || rfp.lifecycle_state === "submission_ready";
    if (qa?.state === "ready") {
      drafts.push({
        ...base,
        id: `start_final_qa:${rfp.rfp_id}`,
        kind: "start_final_qa",
        title: "Start final QA",
        objectLabel: `${short} · all ${count(qa.questions, "question")} approved`,
        dueAt: rfp.submission_deadline,
        dueLabel: null,
        evidenceSummary: `Every one of the ${count(qa.questions, "question")} on ${short} has an approved answer. Final QA is a person reading the whole package before anyone authorizes it.${stillOpen}`,
        href: `${root}/review/final-qa`,
        stage: "Review › Final QA",
        formKind: "stage_form",
        priority: "authorization",
      });
    }
    if (qa?.state === "in_qa") {
      drafts.push({
        ...base,
        id: `sign_off_final_qa:${rfp.rfp_id}`,
        kind: "sign_off_final_qa",
        title: "Sign off final QA",
        objectLabel: `${short} · ${qa.started_by ? `started by ${isMe(qa.started_by) ? "you" : actorName(qa.started_by, roster)}` : "in final QA"}`,
        dueAt: rfp.submission_deadline,
        dueLabel: null,
        evidenceSummary: `${short} is in final QA${qa.started_by ? `, started by ${isMe(qa.started_by) ? "you" : actorName(qa.started_by, roster)}${qa.started_at ? ` on ${shortDate(qa.started_at)}` : ""}` : ""}. The sign-off records who read it and what was still open.${stillOpen}`,
        href: `${root}/review/final-qa`,
        stage: "Review › Final QA",
        formKind: "stage_form",
        priority: "authorization",
      });
    }

    // authorize_submission, record_receipt. Open Submit checks show beside it, never in its place (D-545).
    if (authorizable) {
      if (!hasAuthorization(db, rfp.rfp_id)) {
        drafts.push({
          ...base,
          id: `authorize_submission:${rfp.rfp_id}`,
          kind: "authorize_submission",
          title: "Authorize submission",
          objectLabel: `${short} · ${label(rfp.lifecycle_state).toLowerCase()}`,
          dueAt: rfp.submission_deadline,
          dueLabel: null,
          evidenceSummary: `${short} is at ${label(rfp.lifecycle_state).toLowerCase()}. The authorization records a named person. Nothing is sent from this app.${stillOpen}`,
          href: `${root}/submission`,
          stage: "Submit › Checklist",
          formKind: "stage_form",
          priority: "authorization",
        });
      }
    }
    const receipt = receiptAct(receipts, rfp, base, short, root);
    if (receipt) drafts.push(receipt);
    const final = finalAct(receipts, rfp, base, short, root, finals);
    if (final) drafts.push(final);

    // approve_dispatch, waiting_sme
    const questions = db.select().from(sme_questions).where(eq(sme_questions.rfp_id, rfp.rfp_id)).all();
    // D-142: the questions whose link went out by email, and whether approving would email one.
    const emailed = questions.length
      ? new Set(
          db
            .select({ id: review_requests.sme_question_id })
            .from(workflow_events)
            .innerJoin(review_requests, eq(review_requests.review_id, workflow_events.correlation_id))
            .where(and(eq(workflow_events.rfp_id, rfp.rfp_id), eq(workflow_events.event_type, "email.sent")))
            .all()
            .map((r) => r.id),
        )
      : new Set<string | null>();
    const mailing = questions.length > 0 && emailOn(db);
    for (const q of questions) {
      const who = q.sme_person_id ? spokenName(roster.get(q.sme_person_id) ?? "the expert") : "the expert";
      // Rows drafted before ids were stripped at draft time can still carry them.
      const subject = expertQuestionText(q.subject);
      const req = q.requirement_id ? db.select({ source_label: requirements.source_label }).from(requirements).where(eq(requirements.requirement_id, q.requirement_id)).get() : null;
      const reqPart = req?.source_label ? ` · ${req.source_label}` : "";
      if (q.status === "pending_dispatch_approval") {
        drafts.push({
          ...base,
          id: `approve_dispatch:${q.sme_question_id}`,
          kind: "approve_dispatch",
          title: `Approve expert question to ${who}`,
          objectLabel: `${short}${reqPart} · ${subject}`,
          // The clock starts when it is approved, so a draft isn't late for a date it never had.
          dueAt: null,
          dueLabel: null,
          evidenceSummary: `The question to ${who} is drafted: "${subject}". Approving records the go-ahead with your name.${mailing ? ` The app then emails ${who} the question and a link to answer.` : " Nothing is sent from this app."}`,
          href: `${root}/review?q=${q.sme_question_id}`,
          stage: "Review › Expert questions",
          formKind: "stage_form",
          priority: "authorization",
        });
      } else if ((q.status === "awaiting_response" || q.status === "overdue") && !q.expert_document_id) {
        const byYou = isMe(q.dispatch_approved_by);
        const approver = byYou ? "you" : actorName(q.dispatch_approved_by, roster);
        drafts.push({
          ...base,
          id: `waiting_sme:${q.sme_question_id}`,
          kind: "waiting_sme",
          title: `${who}: ${subjectTail(subject)}`,
          objectLabel: `${short}${reqPart} · ${approver} approved dispatch, ${emailed.has(q.sme_question_id) ? "emailed" : "nothing was sent"}`,
          dueAt: q.due_at,
          dueLabel: null,
          evidenceSummary:
            `${byYou ? "You" : approver} approved dispatch${q.dispatch_approved_at ? ` on ${shortDate(q.dispatch_approved_at)}` : ""}. ${emailed.has(q.sme_question_id) ? "The app emailed it" : "Nothing was sent from this app"}: the question waits on ${who}` +
            (q.due_at ? `, due ${shortDate(q.due_at)}.` : "."),
          href: `${root}/review?q=${q.sme_question_id}`,
          stage: "Review › Expert questions",
          formKind: "stage_form",
          priority: "informational",
          group: "waiting",
          waitingOn: { name: who, status: q.status === "overdue" ? "Late" : "Awaiting response" },
        });
      }
    }
    drafts.push(...documentActs(db, rfp.rfp_id, { base, short, root, roster }));
  }

  // comment_for_you. D-204: a comment for this person, one act per thread, due with the answer: the
  // RFP's open draft milestone, else its deadline. Their reply or a resolve closes it.
  const working = new Map(rfps.filter((r) => !AWAITING_STATES.has(r.lifecycle_state)).map((r) => [r.rfp_id, r] as const));
  const asked = threadsForYou(db, viewer.ids, { rfp_ids: [...working.keys()] });
  if (asked.length) {
    const reqLabels = rowNamesFor(db, asked.map((t) => t.requirement_id));
    for (const t of asked) {
      const rfp = working.get(t.rfp_id)!;
      const short = rfpShortName(rfp);
      const ref = reqLabels.get(t.requirement_id) ?? "an answer";
      const draftMilestone = openMilestones.find((m) => m.rfp_id === rfp.rfp_id && /draft/i.test(`${m.title} ${m.milestone_type}`)) ?? null;
      const words = t.body.length > 160 ? `${t.body.slice(0, 159).trimEnd()}…` : t.body;
      drafts.push({
        rfpId: rfp.rfp_id,
        rfpName: rfp.rfp_name,
        id: `comment_for_you:${t.thread_id}`,
        kind: "comment_for_you",
        title: `${firstName(t.asked_by)} asked you about ${ref}`,
        objectLabel: `${short} · ${ref}`,
        dueAt: draftMilestone?.planned_at ?? rfp.submission_deadline ?? null,
        dueLabel: null,
        evidenceSummary: `${t.asked_by} commented on ${ref} for you: "${words}" Reply on the Document, or resolve it once it is decided.`,
        href: answerInDocument(rfp.rfp_id, t.requirement_id),
        stage: "Draft › Document",
        formKind: "link",
        priority: "content",
        mine: true,
      });
    }
  }

  return drafts;
}

/** A team act that never names an RFP, so one RFP's page never reads it (D-469). */
type TeamDraft = Draft & { rfpId: null };

/**
 * The acts read once for the whole team: intake, the library, upkeep, the CRM and agent asks. Some name an RFP.
 * For one RFP's page (`whole` false) only the parts that can name an RFP are read; the rest are TeamDrafts.
 */
function teamDrafts(db: Db, viewer: Viewer, rfps: OpenRfps["rfps"], now: Date, whole = true): Draft[] {
  const isMe = isMeFor(viewer);
  const drafts: Draft[] = whole ? intakeAndLibraryDrafts(db, viewer, now) : [];

  // source_changed (D-029): open answers whose cited library text changed, in one act.
  const changed = sourceChangedAct(db, viewer);
  if (changed) drafts.push(changed);

  if (whole) drafts.push(...upkeepDrafts(db, viewer, now));

  // check_freshness (D-088): what other records say is out of date here, for the app's keeper.
  const fresh = viewer.keeper ? freshnessChecks(db) : [];
  if (fresh.length) {
    const rfpCount = new Set(fresh.map((f) => f.rfp_id)).size;
    drafts.push({
      id: "check_freshness:app",
      kind: "check_freshness",
      title: `Check ${count(fresh.length, "thing")} that may be out of date`,
      objectLabel: `${rfpCount === 1 ? fresh[0].rfp_name : `${rfpCount} RFPs`} · ${[...new Set(fresh.map((f) => FRESHNESS_WORDS[f.kind]))].join(", ")}`,
      rfpId: rfpCount === 1 ? fresh[0].rfp_id : null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      group: "anytime",
      evidenceSummary: "Another record disagrees with what the app shows, or a summary was written before newer files came in. Nothing is changed for you; open each one and fix it where it lives.",
      href: fresh[0].href,
      stage: "RFP",
      formKind: "freshness",
      priority: "informational",
    });
  }

  // crm_match (D-148): a CRM record that looks like an RFP started here waits for a person to say.
  for (const m of openMatchSuggestions(db)) {
    const rfp = rfps.find((r) => r.rfp_id === m.rfp_id);
    if (!rfp) continue;
    drafts.push({
      id: `crm_match:${m.zoho_record_id}`,
      kind: "crm_match",
      title: "Say whether a CRM record is this RFP",
      objectLabel: `${rfpShortName(rfp)} · CRM: ${m.crm_name}`,
      rfpId: rfp.rfp_id,
      rfpName: rfp.rfp_name,
      // Until it's answered the RFP shows twice and its CRM dates can't sync, so it's due the day
      // after the sync asked, or the bid's own deadline if that comes first.
      dueAt: matchDue(m.suggested_at, rfp.submission_deadline, m.crm_due),
      dueLabel: null,
      evidenceSummary: "Someone added this bid to the CRM under another name. Until a person says whether it is the same RFP, the CRM sync holds it back rather than adding a second copy.",
      // The RFP page asks the same question, in a line under its header.
      href: `/rfps/${rfp.rfp_id}#crm-match`,
      stage: "RFP",
      formKind: "crm_match",
      priority: "package_blocker",
    });
  }

  // crm_create (D-180): an RFP converted from Intake that isn't in the CRM yet, for whoever converted it and its lead.
  if (crm().configured() && !crmCreateBlocked(db)) {
    for (const { rfp, converted_by, converted_at } of rfpsToAddToCrm(db)) {
      if (!isMe(converted_by) && !isMe(rfp.rfp_lead_id)) continue;
      drafts.push({
        id: `crm_create:${rfp.rfp_id}`,
        kind: "crm_create",
        title: "Add this RFP to the CRM",
        objectLabel: rfpShortName(rfp),
        rfpId: rfp.rfp_id,
        rfpName: rfp.rfp_name,
        dueAt: converted_at ? new Date(new Date(converted_at).getTime() + DAY_MS).toISOString() : null,
        dueLabel: null,
        evidenceSummary: "It came in through Intake, so the CRM has no record of it. You see the record before anything is sent, and the CRM sync keeps it current after.",
        href: `/rfps/${rfp.rfp_id}#crm-add`,
        stage: "RFP",
        formKind: "link",
        priority: "milestone_delay",
        mine: true,
      });
    }
  }

  // agent_request (D-079): each ask an agent filed for this person, for an act only a person may do.
  for (const r of openRequestViews(db).filter((x) => isMe(x.on_behalf_of))) {
    drafts.push({
      id: `agent_request:${r.request_id}`,
      kind: "agent_request",
      title: r.summary,
      objectLabel: `agent.${r.agent_name} asks · ${r.kind_label}`,
      asks: `agent.${r.agent_name} asks`,
      rfpId: r.rfp_id,
      rfpName: r.rfp_name,
      dueAt: null,
      dueLabel: null,
      // The agent's own reason is its words, so Today quotes it under the act, never as "Why this is here".
      evidenceSummary: `agent.${r.agent_name} asks you to do this. Only a person can.`,
      href: r.kind === "approve_answers" || r.act?.pressable ? `/today?act=agent_request:${r.request_id}` : r.href,
      stage: REQUEST_STAGE[r.kind],
      formKind: "agent_request",
      priority: r.kind === "approve_answers" || r.kind === "authorize_submission" ? "authorization" : "content",
    });
  }

  if (whole) drafts.push(...feedbackDrafts(db, viewer));
  return drafts;
}

/** Intake, the library and saved views: the team acts read before source_changed. None names an RFP. */
function intakeAndLibraryDrafts(db: Db, viewer: Viewer, now: Date): TeamDraft[] {
  const isMe = isMeFor(viewer);
  const drafts: TeamDraft[] = [];

  // classify_intake: one act for the whole intake queue, read or not (I-01), until a person decides.
  const received = db.select().from(intake_events).where(isNull(intake_events.review_outcome)).orderBy(asc(intake_events.received_datetime)).all();
  // Connor 10-21: the unrouted queue is Nikki's and the super admins'; a writer sees an item once it is routed to them (routed_intake).
  if (received.length > 0 && viewer.role !== "writer") {
    const oldest = received[0];
    drafts.push({
      id: "classify_intake:queue",
      kind: "classify_intake",
      title: `Decide ${count(received.length, "intake item")}`,
      objectLabel: `Intake · oldest arrived ${shortDate(oldest.received_datetime)}`,
      rfpId: null,
      rfpName: null,
      dueAt: intakeDueAt(oldest.received_datetime),
      dueLabel: null,
      evidenceSummary: `${count(received.length, "item")} arrived and ${received.length === 1 ? "is" : "are"} waiting on a decision. The oldest came in on ${shortDate(oldest.received_datetime)}${oldest.sender_name ? ` from ${oldest.sender_name}` : ""}. Each one needs a person to confirm what it is and what happens next.`,
      // Open Intake opens the item the form starts on.
      href: `/intake/${oldest.intake_event_id}`,
      stage: "Intake",
      formKind: "classify_intake",
      priority: "milestone_delay",
    });
  }

  // routed_intake. D-175: an item routed to this person sits on their Today until they decide it.
  // D-176: it also stays on the router's Today: waiting while the link is out, back to them once
  // the person answers, or when the link lapses unanswered, so a routed item never goes quiet.
  const routedRows = db.select().from(intake_events).where(eq(intake_events.review_outcome, "routed")).orderBy(asc(intake_events.reviewed_at)).all();
  for (const r of routedRows) {
    const route = routeStatus(db, r.intake_event_id, now);
    if (!route) continue;
    const subject = r.subject_line ?? "No subject";
    const base = { id: `routed_intake:${r.intake_event_id}`, kind: "routed_intake" as const, rfpId: null, rfpName: null, dueLabel: null, href: `/intake/${r.intake_event_id}`, stage: "Intake", formKind: "classify_intake" as const };
    const from = r.reviewed_by ? actorName(r.reviewed_by) : null;
    if (isMe(route.person_id) && !isMe(r.reviewed_by)) {
      // Once they've answered through the link, the item is back with the router.
      if (route.answer) continue;
      drafts.push({
        ...base,
        title: "Decide an intake item routed to you",
        objectLabel: `Intake · ${subject}`,
        dueAt: route.link?.due_at ?? (r.reviewed_at ? new Date(new Date(r.reviewed_at).getTime() + 2 * DAY_MS).toISOString() : null),
        evidenceSummary: `${from ?? "Someone"} routed this to you${r.reviewed_at ? ` on ${shortDate(r.reviewed_at)}` : ""}. Decide what happens next: convert it, add it to an existing RFP, keep it for later, or close it.`,
        priority: "milestone_delay",
        mine: true,
      });
      continue;
    }
    if (!isMe(r.reviewed_by) || isMe(route.person_id)) continue;
    const who = firstName(route.person);
    const link = route.link;
    if (route.answer) {
      drafts.push({
        ...base,
        title: `${who} ${ROUTE_ANSWER_SAYS[route.answer.value]}: ${subject}`,
        objectLabel: `Intake · answered ${shortDate(route.answer.at)}`,
        dueAt: route.answer.at,
        evidenceSummary: `${route.person} answered through the link: ${ROUTE_ANSWER_LABEL[route.answer.value].toLowerCase()}.${route.answer.note ? ` "${route.answer.note}"` : ""} Record what happens next.`,
        priority: "overdue_decision",
        mine: true,
      });
    } else if (link?.state === "open" && (!link.due_at || instantMs(link.due_at) > now.getTime())) {
      drafts.push({
        ...base,
        title: `${route.person}: ${subject}`,
        objectLabel: `Intake · routed, ${link.emailed ? "emailed" : "link made"} ${shortDate(link.created_at)}`,
        dueAt: link.due_at,
        evidenceSummary: `Routed to ${route.person}${r.reviewed_at ? ` on ${shortDate(r.reviewed_at)}` : ""}. Their answer through the link comes back here. You can decide it yourself at any time.`,
        priority: "informational",
        group: "waiting",
        waitingOn: { name: route.person, status: "Awaiting answer" },
        mine: true,
      });
    } else {
      // No link yet (routed before links), or it lapsed unanswered: the router's move.
      drafts.push({
        ...base,
        title: link ? `No answer from ${who}: ${subject}` : `Send ${who} the link: ${subject}`,
        objectLabel: `Intake · routed ${r.reviewed_at ? shortDate(r.reviewed_at) : ""}`.trim(),
        dueAt: link?.due_at ?? r.reviewed_at,
        evidenceSummary: link
          ? `${route.person} has not answered${link.state === "expired" ? " and the link has expired" : " by the date asked"}. Send a new link, ask them directly, or decide it yourself.`
          : `Routed to ${route.person}, but no link went to them. Make a link and note to send, or decide it yourself.`,
        priority: "milestone_delay",
        mine: true,
      });
    }
  }

  // library_review: the custodian gets the top-100 target; anyone else, the items they own.
  const libraryAct = libraryReview(db, viewer, now);
  if (libraryAct) drafts.push(libraryAct);

  // X-2: a saved view someone else gave this person, for two weeks after it was given (D-264).
  for (const v of assignedViews(db, viewer, now)) drafts.push(v);

  // The library's keeper gets one act while Library › From RFPs holds suggestions.
  const fromRfps = viewer.keeper ? inboxCount(db, now) : 0;
  if (fromRfps > 0) {
    drafts.push({
      id: "library_review:from_rfps",
      kind: "library_review",
      title: `Review ${count(fromRfps, "library suggestion")} from RFPs`,
      objectLabel: "Library · From RFPs",
      rfpId: null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      group: "anytime",
      evidenceSummary: "Approved answers, expert replies and repeated edits from RFPs, offered to the library. Approve or reject each one; nothing enters the library without a person's approval.",
      href: "/content/inbox",
      stage: "Library › From RFPs",
      formKind: "link",
      priority: "content",
    });
  }

  // recheck_library (D-023): approved answers due for their periodic recheck, in one act.
  const recheck = recheckLibrary(db, viewer, now);
  if (recheck) drafts.push(recheck);
  return drafts;
}

/** Expert verdicts, renewals, the directory and the app's upkeep, for the keeper. None names an RFP. */
function upkeepDrafts(db: Db, viewer: Viewer, now: Date): TeamDraft[] {
  const drafts: TeamDraft[] = [];

  // expert_verdicts (D-071): what experts said through review links, waiting for a trust decision.
  const verdicts = expertVerdictsAct(db, viewer);
  if (verdicts) drafts.push(verdicts);

  // renew_documents (D-021): one act for every file that expires soon or has, never one per file.
  const renewAct = renewDocuments(db, viewer, now);
  if (renewAct) drafts.push(renewAct);

  // directory_gaps (D-022): the directory's keeper gets one act for every hole in the SME list.
  const gapsAct = viewer.keeper ? directoryGapsAct(db) : null;
  if (gapsAct) drafts.push(gapsAct);

  // background_stalled (D-162): a timer that keeps failing, for the app's keeper, until a run works.
  const stalled = viewer.keeper ? stalledTasks(db) : [];
  if (stalled.length) {
    const first = stalled[0];
    drafts.push({
      id: "background_stalled:app",
      kind: "background_stalled",
      title: stalled.length === 1 ? `Fix the ${first.noun}, which keeps failing` : `Fix ${count(stalled.length, "background task")} that keep failing`,
      objectLabel: stalled.map((t) => `${t.label} since ${shortDate(t.failing_since ?? t.last_run_at)}`).join(" · "),
      rfpId: null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      group: "anytime",
      evidenceSummary: `${stalled.map((t) => `${t.label}: ${t.reason}`).join(" ")} This clears itself the next time it works.`,
      href: first.href,
      stage: "Settings",
      formKind: "link",
      priority: "package_blocker",
    });
  }

  // Backups that aren't running at all never fail loudly, so the keeper hears it here. A
  // backup that ran and failed is already in the act above, so it isn't said twice.
  const noBackup = viewer.keeper && !stalled.some((t) => t.task === "backup") ? backupsNotRunning(db, process.env, now) : null;
  if (noBackup) {
    drafts.push({
      id: "background_stalled:backups_off",
      kind: "background_stalled",
      title: "Backups are not running",
      objectLabel: noBackup.lastAt ? `Last good backup ${shortDate(noBackup.lastAt)}` : "No backup yet",
      rfpId: null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      group: "anytime",
      evidenceSummary: `${noBackup.reason} The database and every file live on one volume; if it is lost, so is everything since the last copy. This clears itself after the next good backup.`,
      href: "/settings/system#backups",
      stage: "Settings",
      formKind: "link",
      priority: "package_blocker",
    });
  }

  // An account locked by ten wrong passwords, for the super admin, until the lock runs out.
  // It may be someone who forgot, or someone guessing; a super admin can unlock it here.
  for (const l of viewer.keeper ? lockedAccounts(db, now) : []) {
    drafts.push({
      id: `sign_in_locked:${l.personId}`,
      kind: "sign_in_locked",
      title: `Sign-in locked for ${l.name}`,
      objectLabel: `Until ${timeOfDay(l.until)}`,
      rfpId: null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      group: "anytime",
      evidenceSummary: `${lockedTries(l.tries)} If it was them, unlock it here; only ${whoCan("app/settings/people/account-actions.ts unlockAccountAction")} can. If not, someone is guessing, and the lock is holding. This clears itself when the lock runs out.`,
      href: "/settings#sign-in",
      stage: "Settings",
      formKind: "unlock_account",
      priority: "package_blocker",
    });
  }

  // For three days after the nightly purge first runs, the keeper hears what it did.
  const retention = viewer.keeper ? retentionNotice(db, now) : null;
  if (retention) {
    drafts.push({
      id: "background_stalled:retention",
      kind: "background_stalled",
      title: retention.title,
      objectLabel: "Policy › Retention",
      rfpId: null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      group: "anytime",
      evidenceSummary: retention.summary,
      href: "/policy",
      stage: "Policy",
      formKind: "link",
      priority: "informational",
    });
  }
  return drafts;
}

/** The person's own feedback the team answered. It never names an RFP. */
function feedbackDrafts(db: Db, viewer: Viewer): TeamDraft[] {
  const drafts: TeamDraft[] = [];

  // feedback_answered (D-239): the team answered a note the person sent, or said where it stands, since they last looked.
  for (const f of unseenAnswers(db, viewer.ids)) {
    const words = f.body.replace(/\s+/g, " ");
    drafts.push({
      id: `feedback_answered:${f.note_id}`,
      kind: "feedback_answered",
      title: f.status === "question" ? "The team has a question about your feedback" : "The team answered your feedback",
      objectLabel: `Your feedback · ${STATUS_WORDS[f.status]}`,
      rfpId: null,
      rfpName: null,
      dueAt: null,
      dueLabel: null,
      evidenceSummary: `You wrote: "${words.length > 160 ? `${words.slice(0, 159).trimEnd()}…` : words}" Open My feedback to read the answer.`,
      href: "/feedback",
      stage: "My feedback",
      formKind: "link",
      priority: "informational",
      mine: true,
    });
  }
  return drafts;
}

/** Remind rows in place of the waits they cover, then whose each act is, what the role can do, and the order. */
function finishActs(db: Db, viewer: Viewer, { rfps, hidden }: OpenRfps, made: Draft[], now: Date): Act[] {
  const isMe = isMeFor(viewer);
  const drafts = [...made];

  // remind_expert (D-304): the asks this person sent that are late or due within a day, one row per expert across
  // RFPs. An ask in a Remind row leaves this person's "Waiting on others" (one place per ask); everyone else still
  // sees it there. A copied reminder rests the row in Waiting on others for a day, where Remind again still works.
  const remind = reminderActs(db, viewer, now);
  if (remind.covered.size) drafts.splice(0, drafts.length, ...drafts.filter((d) => !remind.covered.has(d.id)));
  drafts.push(...remind.acts);
  // D-409: the same for departments: a Remind line per department for the person who sent its late items, and one
  // Waiting on others line per department for the rest.
  drafts.push(...departmentActs(db, viewer, now));

  // "Mine": the RFP's lead, owner or a writer on it, the person's own acts (marked where they're made), or the keeper's upkeep.
  // With sign-in off the viewer is the team queue, which is on every RFP, so its acts there are its own (local and demo runs).
  const team = isViewerId(viewer, TEAM_QUEUE);
  const leads = new Map(rfps.map((r) => [r.rfp_id, team || isMe(r.rfp_lead_id) || isMe(r.opportunity_owner_id) || r.proposal_writer_ids.some(isMe)] as const));
  const personal = new Set<ActKind>(["draft_assigned", "agent_request", "routed_intake"]);
  const teamOn = teamFeaturesOn();
  return drafts
    .filter((d) => (!d.rfpId || !hidden.has(d.rfpId)) && roleCanDo(d.kind, viewer.role) && shownHref(d.href, teamOn) !== null && (teamOn || !TEAM_ACT_KINDS.has(d.kind)))
    .map((d): Act => ({
      ...d,
      mine: d.mine ?? (personal.has(d.kind) || (d.rfpId ? (leads.get(d.rfpId) ?? false) : viewer.keeper || d.id.endsWith(`:${viewer.ids[0]}`))),
      group: d.group ?? groupFor(d.dueAt, now),
      ...dueTextFor(d.dueAt, d.dueLabel, now),
    }))
    .sort(compareActs);
}

const TEAM_ACT_KINDS: ReadonlySet<ActKind> = new Set(["assign_owner"]);

/** At most this many Remind rows; the rest are one row, "N more experts to remind". */
export const REMIND_ROWS = 5;

/** D-304. The Remind rows for this person, and the "Waiting on others" rows they take the place of. */
function reminderActs(db: Db, viewer: Viewer, now: Date): { acts: Draft[]; covered: Set<string> } {
  const all = isViewerId(viewer, TEAM_QUEUE) ? expertReminders(db, now) : remindersFor(db, viewer.ids, now);
  const covered = new Set(all.flatMap((r) => r.asks.map((a) => (a.expert_document_id ? `waiting_sme:doc:${a.expert_document_id}` : `waiting_sme:${a.sme_question_id}`))));
  const row = (r: ExpertReminder): Draft => {
    const rfps = new Set(r.asks.map((a) => a.rfp_id));
    const late = r.asks.filter((a) => a.overdue);
    const one = rfps.size === 1 ? r.asks[0] : null;
    const what = `${r.asks.length} open ${r.asks.length === 1 ? "request" : "requests"}${rfps.size > 1 ? ` on ${rfps.size} RFPs` : ""}`;
    const when = late.length ? `${late.length} late since ${shortDate(late[0].due_at)}` : `due ${dueTextFor(r.asks[0].due_at, null, now).dueText.toLowerCase()}`;
    return {
      id: `remind_expert:${r.person_id}`,
      kind: "remind_expert",
      title: `Remind ${r.name}`,
      objectLabel: `${what} · ${when}`,
      rfpId: one?.rfp_id ?? null,
      rfpName: one?.rfp_name ?? null,
      dueAt: r.asks[0].due_at,
      dueLabel: null,
      evidenceSummary: `${r.asks.length === 1 ? `A request you sent ${r.name} is ${late.length ? "late" : "due within a day"}` : `Of the ${r.asks.length} requests you sent ${r.name}, ${late.length === r.asks.length ? "all are late" : late.length ? `${late.length} ${late.length === 1 ? "is" : "are"} late and ${r.asks.length - late.length === 1 ? "the other is" : "the others are"} due within a day` : "all are due within a day"}`}.`,
      href: `/today?act=remind_expert:${r.person_id}`,
      stage: "Today",
      formKind: "remind_expert",
      priority: "informational",
      mine: true,
      // A row rests at most a day, so its copy was today or yesterday. The words lead the subline rather than
      // sit in a pill, which on a phone squeezed the subline to a word a line.
      ...(r.copied_at
        ? {
            group: "waiting" as const,
            href: `/today?view=waiting&act=remind_expert:${r.person_id}`,
            objectLabel: `${dayInZone(new Date(r.copied_at), teamZone()) === dayInZone(now, teamZone()) ? `You copied the reminder at ${timeOfDay(r.copied_at)}` : "You copied the reminder yesterday"} · ${what}`,
            waitingOn: { name: r.name, status: "" },
          }
        : {}),
    };
  };
  const rested = all.filter((r) => r.copied_at);
  const due = all.filter((r) => !r.copied_at);
  const acts = [...due.slice(0, due.length > REMIND_ROWS ? REMIND_ROWS - 1 : REMIND_ROWS).map(row), ...rested.map(row)];
  if (due.length > REMIND_ROWS) {
    const rest = due.slice(REMIND_ROWS - 1);
    acts.push({
      id: "remind_expert:more",
      kind: "remind_expert",
      title: `${rest.length} more experts to remind`,
      objectLabel: rest.map((r) => r.name).join(", "),
      rfpId: null,
      rfpName: null,
      // The latest of them, so the row sits after the named ones.
      dueAt: rest.flatMap((r) => r.asks.map((a) => a.due_at)).sort().at(-1)!,
      dueLabel: null,
      evidenceSummary: `You sent requests to ${rest.length} more experts that are late or due within a day. Copy a reminder for each expert.`,
      href: "/today?act=remind_expert:more",
      stage: "Today",
      formKind: "remind_expert",
      priority: "informational",
      mine: true,
    });
  }
  return { acts, covered };
}

/**
 * D-409. "Remind Finance": the open items this person sent a department that are late or due within a day, one line per
 * department (D-304's owner rule and its one-day rest). Every other open item is in one "Finance" line under Waiting on
 * others, which everyone who can see its RFPs sees; an item in a person's Remind line is not also in their Waiting line.
 */
function departmentActs(db: Db, viewer: Viewer, now: Date): Draft[] {
  const team = isViewerId(viewer, TEAM_QUEUE);
  const hiddenFor = team ? null : viewer.ids[viewer.ids.length - 1];
  // The team queue (sign-in off) holds every sender's line, so it keeps one line per department, the earliest due.
  const mine = departmentReminders(db, { viewer: hiddenFor, now }).filter((r, k, all) => (team ? all.findIndex((x) => x.department_id === r.department_id) === k : isViewerId(viewer, r.remind)));
  const covered = new Set(mine.flatMap((r) => r.items.map((i) => i.department_ask_id)));
  const out: Draft[] = mine.map((r) => {
    const late = r.items.filter((i) => i.late);
    // The count is what the reminder covers: every open item with the department, as the pane and Copy reminder list them.
    const all = openItems(db, { viewer: hiddenFor, department_id: r.department_id, now }).length;
    const what = all === 1 ? "1 item" : `${all} items`;
    const when = late.length ? `${late.length} late since ${shortDate(late[0].due_at!)}` : `reply ${dueTextFor(r.items[0].due_at, null, now).dueText.toLowerCase()}`;
    const one = new Set(r.items.map((i) => i.rfp_id)).size === 1 ? r.items[0] : null;
    return {
      id: `remind_department:${r.department_id}`,
      kind: "remind_department",
      title: `Remind ${r.name}`,
      objectLabel: `${what} · ${when}`,
      rfpId: one?.rfp_id ?? null,
      rfpName: one?.rfp_name ?? null,
      dueAt: r.items[0].due_at,
      dueLabel: null,
      evidenceSummary: `${r.items.length === 1 ? `An item you sent ${r.name} is ${late.length ? "late" : "due within a day"}` : `Of the ${r.items.length} items you sent ${r.name}, ${late.length === r.items.length ? "all are late" : late.length ? `${late.length} ${late.length === 1 ? "is" : "are"} late` : "all are due within a day"}`}.`,
      href: `/today?act=remind_department:${r.department_id}`,
      stage: r.name,
      formKind: "remind_department",
      priority: "informational",
      mine: true,
      ...(r.copied_at
        ? {
            group: "waiting" as const,
            href: `/today?view=waiting&act=remind_department:${r.department_id}`,
            objectLabel: `${dayInZone(new Date(r.copied_at), teamZone()) === dayInZone(now, teamZone()) ? `You copied the reminder at ${timeOfDay(r.copied_at)}` : "You copied the reminder yesterday"} · ${what}`,
            waitingOn: { name: r.name, status: "" },
          }
        : {}),
    };
  });
  const rest = Map.groupBy(openItems(db, { viewer: hiddenFor, now }).filter((i) => !covered.has(i.department_ask_id)), (i) => i.department_id);
  for (const [department_id, items] of rest) {
    const sorted = items.toSorted((a, b) => (a.due_at ?? "").localeCompare(b.due_at ?? ""));
    const late = sorted.filter((i) => i.late).length;
    const one = new Set(sorted.map((i) => i.rfp_id)).size === 1 ? sorted[0] : null;
    out.push({
      id: `waiting_department:${department_id}`,
      kind: "waiting_department",
      title: sorted[0].department,
      objectLabel: `${sorted.length === 1 ? "1 item" : `${sorted.length} items`}${late ? ` · ${late} late` : ""}`,
      rfpId: one?.rfp_id ?? null,
      rfpName: one?.rfp_name ?? null,
      dueAt: sorted[0].due_at,
      dueLabel: null,
      evidenceSummary: `${sorted.length === 1 ? "One gate waits" : `${sorted.length} gates wait`} for ${sorted[0].department} to answer.`,
      href: `/people/departments/${department_id}`,
      stage: sorted[0].department,
      // Nothing is done here: the line says who it waits on, and its link opens the department's page.
      formKind: "readonly",
      priority: "informational",
      group: "waiting",
      waitingOn: { name: sorted[0].department, status: late ? "Late" : "Awaiting answer" },
    });
  }
  return out;
}

/**
 * confirm_sent: "Did this go out?" (D-088) once the deadline passed, or before it when the CRM says the bid went out
 * or was passed (D-497). One question, one form, on Today and on Submit.
 */
function confirmSentAct(rfp: typeof rfp_opportunities.$inferSelect, base: { rfpId: string; rfpName: string }, short: string, root: string, said: CrmSays | undefined, late: boolean): Draft {
  const at = label(rfp.lifecycle_state).toLowerCase();
  const crm = said ? `${crmSentence(said.word)}. ` : "";
  return {
    ...base,
    id: `confirm_sent:${rfp.rfp_id}`,
    kind: "confirm_sent",
    title: late || !said ? "Did this go out?" : said.word === "passed" ? "The CRM says TSI passed" : "The CRM says this went out",
    objectLabel: late || !said ? `${short} · due ${shortDate(rfp.submission_deadline!)}` : `${short} · CRM: ${said.said}`,
    dueAt: rfp.submission_deadline,
    dueLabel: null,
    evidenceSummary: late
      ? `It was due ${shortDate(rfp.submission_deadline!)}, and Signet still has this RFP at ${at}. ${crm}Record what happened, and its fields, gates and answers stop asking for work.`
      : `${crm}Signet still has this RFP at ${at}, and does not change it until a person says what happened. If the CRM is wrong, keep working and fix the CRM.`,
    href: `${root}/submission`,
    stage: "Submit",
    formKind: "past_deadline",
    priority: "deadline_risk",
  };
}

/** record_outcome (D-497, B17): sent, and the CRM already has the result. A person records it on Debrief. */
function crmOutcomeAct(rfp: typeof rfp_opportunities.$inferSelect, base: { rfpId: string; rfpName: string }, short: string, root: string, said: CrmSays): Draft {
  return {
    ...base,
    id: `record_outcome:${rfp.rfp_id}`,
    kind: "record_outcome",
    title: `The CRM says this was ${said.word}`,
    objectLabel: `${short} · CRM: ${said.said}`,
    dueAt: null,
    dueLabel: null,
    evidenceSummary: `${crmSentence(said.word)}. Signet records a result only when a person does, so record it on Debrief if it is right.`,
    href: `${root}/submission/debrief#d-outcome`,
    stage: "Debrief",
    formKind: "stage_form",
    priority: "informational",
  };
}

/** record_receipt: marked submitted, and no receipt on the record yet. */
function receiptAct(receipts: ReadonlyMap<string, Receipt>, rfp: typeof rfp_opportunities.$inferSelect, base: { rfpId: string; rfpName: string }, short: string, root: string): Draft | null {
  if (rfp.lifecycle_state !== "submitted" && rfp.submission_state !== "submitted_unconfirmed") return null;
  if (receipts.get(rfp.rfp_id)) return null;
  return {
    ...base,
    id: `record_receipt:${rfp.rfp_id}`,
    kind: "record_receipt",
    title: "Record the receipt",
    objectLabel: `${short} · submitted, no receipt yet`,
    dueAt: oneDayPast(rfp.submission_deadline, rfp.submission_timezone),
    dueLabel: null,
    evidenceSummary: `${short} is marked submitted, but no receipt is on the record. Capture the confirmation from wherever it was submitted.`,
    href: `${root}/submission`,
    stage: "Submit › Checklist",
    formKind: "stage_form",
    priority: "authorization",
  };
}

/**
 * add_final (zoom-out step 5): the receipt is on the record and the final the team submitted is not, so the Library
 * would learn only the words in Signet, not the last edits made in Word. It leaves when the final is added or skipped.
 */
function finalAct(receipts: ReadonlyMap<string, Receipt>, rfp: typeof rfp_opportunities.$inferSelect, base: { rfpId: string; rfpName: string }, short: string, root: string, finals: { in: Set<string>; skipped: Set<string> }): Draft | null {
  if (finals.in.has(rfp.rfp_id) || finals.skipped.has(rfp.rfp_id)) return null;
  const receipt = receipts.get(rfp.rfp_id);
  // A bid sent before the Library was seeded is in it already: the same floor as Sent bids to add.
  const sent_on = receipt && sentDay(receipt.submitted_at);
  if (!sent_on || sent_on < LIBRARY_SEEDED_ON) return null;
  const due = addBy(sent_on);
  return {
    ...base,
    id: `add_final:${rfp.rfp_id}`,
    kind: "add_final",
    title: "Add the final you submitted",
    objectLabel: `${short} · receipt recorded, no final yet`,
    dueAt: due.due_at,
    dueLabel: null,
    evidenceSummary: `${short} was submitted ${shortDate(sent_on)}. Add the file that went out by ${shortDate(due.day)}, so the Library learns what changed in Word. Skip it if it does not belong in the Library.`,
    href: `${root}/submission#s-final`,
    stage: "Submit › Checklist",
    formKind: "stage_form",
    priority: "informational",
  };
}

/** What extraction read, from the last `extraction.requirements_recorded` event (D-012 trim). */
function readSummary(db: Db, rfpId: string): string {
  const ev = db
    .select({ metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfpId), eq(workflow_events.event_type, "extraction.requirements_recorded")))
    .orderBy(desc(workflow_events.sequence))
    .get();
  const read = ev?.metadata.read as string | undefined;
  if (read) return `Extraction read ${read}.`;
  const trimmed = (ev?.metadata.trimmed as string[] | undefined) ?? [];
  if (trimmed.length) return `Extraction read the package up to its 180,000-character budget and trimmed ${trimmed.join(", ")}.`;
  return "Extraction read the package text.";
}

/** "HITRUST certified" for a D3 block; the quoted number for a number check ("4,900 employees"). */
function flagPhrase(f: { kind: string; claim_text: string; detail: string }): string {
  if (f.kind === "number_check") {
    const quoted = /"([^"]+)"/.exec(f.detail);
    if (quoted) return quoted[1];
  }
  const text = f.claim_text.replace(/^[^\]]*\]\s*/, "");
  return text.length > 40 ? `${text.slice(0, 38).trimEnd()}…` : text;
}

/** How long a newly given Library view stays on its person's Today. Counting a view's entries on every load is too slow, so the row is time-boxed instead. */
const ASSIGNED_VIEW_DAYS = 14;

/**
 * X-2. A Library view someone else assigned this person (D-264): one row per view, opening Entries with the
 * view's filters on. It shows for two weeks after the view was given or changed; the View menu keeps it after.
 */
function assignedViews(db: Db, viewer: Viewer, now: Date): TeamDraft[] {
  if (!viewer.ids.length) return [];
  const since = new Date(now.getTime() - ASSIGNED_VIEW_DAYS * DAY_MS).toISOString();
  return db
    .select()
    .from(library_views)
    .where(and(inArray(library_views.assignee_id, viewer.ids), isNull(library_views.archived_at), gte(library_views.updated_at, since)))
    .all()
    .filter((v) => !isViewerId(viewer, v.created_by))
    .map((v): TeamDraft => {
      const params = readParams(v.filters);
      const by = actorName(v.created_by);
      return {
        id: `library_review:view:${v.view_id}`,
        kind: "library_review",
        title: `Work your list “${v.name}”`,
        objectLabel: `Library · ${by} assigned it to you`,
        rfpId: null,
        rfpName: null,
        dueAt: null,
        // Not a weekly batch and not due: Today reads "No deadline".
        dueLabel: null,
        group: "anytime",
        evidenceSummary: `${by} saved this view of the Library for you. It opens on Entries with its filters on, and stays in the View menu under Assigned to me.`,
        href: `/content?${new URLSearchParams(params).toString()}`,
        stage: "Library › Entries",
        formKind: "link",
        priority: "content",
      };
    });
}

function libraryReview(db: Db, viewer: Viewer, now: Date): TeamDraft | null {
  const n = (q: ReturnType<typeof sql>) => Number(db.get<{ n: number }>(q)?.n ?? 0);
  // Library upkeep is a standing weekly batch; it never outranks an RFP blocker.
  const target = null;
  // No custodian role exists yet; in the demo the RFP lead holds the library.
  if (viewer.keeper) {
    // The one library review count (review-progress.ts), in its own words: To review shows the same numbers.
    const progress = libraryReviewProgress(db);
    const { size: top, reviewed: done } = progress.top;
    if (top > 0 && done < top) {
      return {
        id: "library_review:top100",
        kind: "library_review",
        title: done === 0 ? "Start the top-100 review" : "Continue the top-100 review",
        objectLabel: `Library · ${topReviewLine(progress)}`,
        rfpId: null,
        rfpName: null,
        dueAt: target,
        dueLabel: "Weekly",
        group: "anytime",
        evidenceSummary: `${done} of the ${top} most-used library answers ${done === 1 ? "is" : "are"} reviewed. Drafts cite these first, so an unreviewed one shows up as an amber flag on every answer that uses it. The whole library has ${reviewCount(progress.toReview, "toReview")}.`,
        href: "/content/review?v=used",
        stage: "Library › To review",
        formKind: "library_review",
        priority: "content",
      };
    }
  }
  const owners = sql.join(viewer.ids.map((id) => sql`${id}`), sql`, `);
  const mine = n(sql`select count(*) as n from content_items where trust_status = 'review_needed' and owner_id in (${owners})`);
  if (mine === 0) {
    // D-155, D-378 PR 2: an owner's Sent before entries (sent word for word in 2 or more bids this year) are the batch worth confirming.
    // Only the viewer's own unreviewed entries are read, so Today does not pay for the whole Library.
    const owned = db
      .select({ id: content_items.content_item_id })
      .from(content_items)
      .where(and(eq(content_items.trust_status, "imported_unreviewed"), inArray(content_items.owner_id, viewer.ids)))
      .all()
      .map((r) => r.id);
    const sent = owned.length ? sentBefore(db, { ids: owned, now }).size : 0;
    if (sent === 0) return null;
    return {
      id: `library_review:sent:${viewer.ids[0]}`,
      kind: "library_review",
      title: `Confirm ${count(sent, "library item")} TSI already sent`,
      objectLabel: `Library · you own ${sent === 1 ? "it" : "them"}`,
      rfpId: null,
      rfpName: null,
      dueAt: target,
      dueLabel: "Weekly",
      group: "anytime",
      evidenceSummary: `${count(sent, "library item")} you own went out word for word in 2 or more bids this year but ${sent === 1 ? "has not" : "have not"} been confirmed. Each shows the bids it went out in, and one batch confirms them all.`,
      href: `/content/review?v=sent&owner=${encodeURIComponent(viewer.ids[0])}`,
      stage: "Library › To review",
      formKind: "library_review",
      priority: "content",
    };
  }
  return {
    id: `library_review:${viewer.ids[0]}`,
    kind: "library_review",
    title: `Review ${count(mine, "library item")}`,
    objectLabel: `Library · you own ${mine === 1 ? "it" : "them"}`,
    rfpId: null,
    rfpName: null,
    dueAt: target,
    dueLabel: "Weekly",
    group: "anytime",
    evidenceSummary: `${count(mine, "library item")} you own ${mine === 1 ? "is" : "are"} marked for review. Nothing moves to approved until its owner says so.`,
    href: "/content/review",
    stage: "Library › To review",
    formKind: "library_review",
    priority: "content",
  };
}

/**
 * D-023. Approved answers whose recheck is due within the window or past, on their subject
 * area's cadence. The library holder gets every one; anyone else gets the ones they own or
 * cover. It resolves in place with the library review form: approving again restamps the date.
 */
function recheckLibrary(db: Db, viewer: Viewer, now: Date): TeamDraft | null {
  const all = rechecksDue(db, now);
  const items = viewer.keeper ? all : all.filter((i) => !!i.owner_id && isViewerId(viewer, i.owner_id));
  if (items.length === 0) return null;
  const flagged = items.filter((i) => i.why).length;
  const overdue = items.filter((i) => i.overdue && !i.why).length;
  const soon = items.length - flagged - overdue;
  const parts = [flagged && `${flagged} flagged`, overdue && `${overdue} late`, soon && `${soon} due within ${policy.library.review_due_window_days.value} days`].filter(Boolean);
  return {
    id: viewer.keeper ? "recheck_library:library" : `recheck_library:${viewer.ids[0]}`,
    kind: "recheck_library",
    title: `Recheck ${count(items.length, "library answer")}`,
    objectLabel: `Library · ${parts.join(", ")}`,
    rfpId: null,
    rfpName: null,
    // A weekly batch, like the top-100 review: a recheck never outranks an RFP deadline.
    dueAt: null,
    dueLabel: "Weekly",
    group: "anytime",
    evidenceSummary: `Approved answers are checked again on a schedule for their subject area, so a price, control or count that changed is not used by mistake.${flagged ? ` ${flagged === 1 ? "One is" : `${flagged} are`} checked early: marked for rework after a bid, or read as out of date.` : ""} Approve again if it is still correct, which sets the next date; return it to review if something changed.`,
    href: "/content?queue=expiring",
    stage: "Library › Entries",
    formKind: "library_review",
    priority: "content",
  };
}

/**
 * D-029. Open answers whose cited library text was changed by a person after they were
 * written or approved. The library holder sees every one; anyone else, the questions they own.
 * Redrafting, or approving again after reading, closes each one.
 */
function shortNameOf(db: Db, rfp_id: string): string | null {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  return rfp ? rfpShortName(rfp) : null;
}

function sourceChangedAct(db: Db, viewer: Viewer): Draft | null {
  const all = sourceChanges(db);
  const items = viewer.keeper ? all : all.filter((c) => !!c.owner_id && isViewerId(viewer, c.owner_id));
  if (items.length === 0) return null;
  const first = items[0];
  const rfps = new Set(items.map((c) => c.rfp_id)).size;
  return {
    id: viewer.keeper ? "source_changed:library" : `source_changed:${viewer.ids[0]}`,
    kind: "source_changed",
    title: items.every((c) => c.kind === "retired")
      ? `Redraft ${count(items.length, "answer")} whose library sources were archived`
      : `Look again at ${count(items.length, "answer")} whose library ${items.some((c) => c.kind === "retired") ? "sources" : "text"} changed`,
    objectLabel: rfps === 1 ? `${shortNameOf(db, first.rfp_id) ?? first.rfp_name} · ${first.title}` : `${rfps} RFPs · ${count(new Set(items.map((c) => c.content_item_id)).size, "library entry", "library entries")}`,
    rfpId: rfps === 1 ? first.rfp_id : null,
    rfpName: rfps === 1 ? first.rfp_name : null,
    // The answers go out with their RFP: the nearest submission among them.
    dueAt: earliestDeadline(db, [...new Set(items.map((c) => c.rfp_id))]),
    dueLabel: null,
    evidenceSummary: items.some((c) => c.kind === "retired")
      ? `Some library entries these answers cite were changed, archived or replaced after they were written. A changed entry closes when the answer is approved again after reading it; an archived one closes when the answer is redrafted from current sources.`
      : `Someone changed library text these answers cite after they were written. Read each one against the new version. Approving it after the change, or redrafting it, closes it.`,
    href: `/rfps/${first.rfp_id}/drafting?requirement=${first.requirement_id}`,
    stage: "Draft",
    formKind: "link",
    priority: "content",
  };
}

/**
 * D-071. A review link never changes trust: the entry's owner records the decision.
 * One act for every verdict still waiting on that decision; it opens the oldest one's trust
 * sheet with the verdict filled in, and recording any decision on the entry closes it.
 */
function expertVerdictsAct(db: Db, viewer: Viewer): TeamDraft | null {
  const all = verdictsToConfirm(db);
  const items = viewer.keeper ? all : all.filter((v) => !!v.owner_id && isViewerId(viewer, v.owner_id));
  if (items.length === 0) return null;
  const first = items[0];
  const people = [...new Set(items.map((v) => v.reviewer))];
  return {
    id: viewer.keeper ? "expert_verdicts:library" : `expert_verdicts:${viewer.ids[0]}`,
    kind: "expert_verdicts",
    title: items.length === 1 ? `Confirm ${first.reviewer}'s review` : `Confirm ${items.length} expert reviews`,
    objectLabel: items.length === 1 ? `Library · ${first.title}` : `Library · from ${people.length <= 2 ? people.join(" and ") : `${people.slice(0, 2).join(", ")} and ${people.length - 2} more`}`,
    rfpId: null,
    rfpName: null,
    dueAt: null,
    dueLabel: null,
    group: "anytime",
    evidenceSummary: `${items.length === 1 ? `${first.reviewer} ${VERDICT_WORDS[first.action]}` : `Experts reviewed ${items.length} library entries`} through a review link. A review link does not change trust by itself: the entry's owner records the decision, with the expert's verdict filled in.`,
    href: `/content/${first.content_item_id}?decide=1`,
    stage: "Library",
    formKind: "link",
    priority: "content",
  };
}

/**
 * D-021. Current library files (not archived, not replaced) whose valid-through date is past
 * or within the Expiring window. The library holder gets all of them in one act; an owner
 * gets only theirs. Loading the renewed file supersedes the old one, which closes the act.
 */
function renewDocuments(db: Db, viewer: Viewer, now: Date): TeamDraft | null {
  const all = documentsToRenew(db, now);
  const docs = viewer.keeper ? all : all.filter((d) => !!d.owner_id && isViewerId(viewer, d.owner_id));
  if (docs.length === 0) return null;
  const expired = docs.filter((d) => d.state === "expired").length;
  const first = docs[0];
  const expiring = docs.length - expired;
  const counts = [expired ? `${count(expired, "file")} ${expired === 1 ? "has" : "have"} expired` : "", expiring ? `${count(expiring, "file")} ${expiring === 1 ? "expires" : "expire"} within ${EXPIRING_DAYS} days` : ""].filter(Boolean).join(" and ");
  return {
    id: viewer.keeper ? "renew_documents:library" : `renew_documents:${viewer.ids[0]}`,
    kind: "renew_documents",
    title: `Renew ${count(docs.length, "document")}`,
    objectLabel: `Library · ${expired ? `${expired} expired` : "expiring"}${expiring && expired ? `, ${expiring} expiring` : ""}`,
    rfpId: null,
    rfpName: null,
    dueAt: `${first.valid_through}T17:00:00.000Z`,
    dueLabel: null,
    evidenceSummary: `${counts[0].toUpperCase()}${counts.slice(1)}. An expired file cannot be attached to an RFP. Ask the issuer for the renewal and load it into the library; the older file is then marked replaced.`,
    href: "/content?queue=expiring",
    stage: "Library › Entries",
    formKind: "link",
    priority: expired ? "package_blocker" : "content",
  };
}

/**
 * D-022. Subject areas with no owner (an owner who left counts), owned areas with no backup,
 * and people who left with questions still in their name: one act, never one per area. A
 * leaver's open work is what can slip a deadline, so it ranks above the naming.
 */
function directoryGapsAct(db: Db): TeamDraft | null {
  const gaps = directoryGaps(db);
  const leavers = leaversWithWork(db);
  if (!gaps.length && !leavers.length) return null;
  const owners = gaps.filter((g) => g.need === "owner").length;
  const backups = gaps.length - owners;
  const total = gaps.length + leavers.length;
  const parts = [
    owners && `${owners} without an owner`,
    backups && `${backups} without a backup`,
    leavers.length && `${count(leavers.length, "person", "people")} left`,
  ].filter(Boolean);
  const leaverLine = leavers.length
    ? ` ${leavers.map((l) => l.name).join(" and ")} left with ${count(leavers.reduce((n, l) => n + l.questions.length, 0), "open question")} still in their name.`
    : "";
  return {
    id: "directory_gaps:sme",
    kind: "directory_gaps",
    title: `Fill ${count(total, "gap")} in the expert directory`,
    objectLabel: `People · ${parts.join(", ")}`,
    rfpId: null,
    rfpName: null,
    dueAt: null,
    dueLabel: null,
    evidenceSummary: `Questions route to a subject area's owner, and to the backup while the owner is away. An area with nobody saved stays unassigned.${leaverLine}`,
    href: "/people",
    stage: "People",
    formKind: "directory_gaps",
    priority: leavers.length ? "milestone_delay" : owners ? "content" : "informational",
  };
}

const DONE_TITLES: Partial<Record<string, string>> = {
  "rfp.created": "Created an RFP",
  "rfp.owner_assigned": "Assigned a deal owner and lead",
  "portal_checklist.attested": "Attested the package",
  "requirement_gate.disposition_recorded": "Decided a gate",
  "bid_decision.recorded": "Recorded the pursue decision",
  "predecision_work.authorized": "Authorized work before the decision",
  "support_tier.assigned": "Assigned a support tier",
  "support_tier.overridden": "Assigned a support tier different from the suggestion",
  "kickoff.waived": "Waived the kickoff",
  "plan.unconfirmed": "Undid Confirm tier and plan",
  "kickoff.answers_recorded": "Recorded kick-off answers",
  "task.owner_assigned": "Assigned a plan task",
  "task.status_changed": "Moved a plan task",
  "response_item.edited": "Edited an answer",
  "response_item.approved": "Approved an answer",
  "response_item.sent_back": "Sent an answer back",
  "section.marked_ready": "Marked a section ready",
  "section.reopened": "Reopened a section",
  "sme_question.dispatch_approved": "Approved an expert question for dispatch",
  "intake_event.reviewed": "Reviewed an intake item",
  "intake_event.converted": "Converted an intake item to an RFP",
  "content.trust_status_changed": "Changed a library item's trust status",
  "content.owner_assigned": "Named a library item's owner",
  "content.rechecked": "Rechecked a library answer",
  "requirement.owner_assigned": "Assigned a question's writer",
  "requirement.expert_set": "Chose an expert",
  "requirement_gate.added": "Made a requirement a gate",
  "requirement_gate.removed": "Removed a requirement as a gate",
  "person.away_set": "Marked someone away or back",
  "domain_owner.named": "Named an owner or backup in the expert directory",
  "package_item.addendum_checked": "Checked what an addendum changes",
  "buyer_question.sent": "Sent questions to the buyer",
  "buyer_question.answered": "Recorded the buyer's answer",
  "final_qa.started": "Started final QA",
  "final_qa.signed_off": "Signed off final QA",
  "submission.authorized": "Authorized the submission",
  "submission.receipt_recorded": "Recorded the submission receipt",
  "outcome.recorded": "Recorded the outcome",
};

/** Acts the actor recorded since midnight, newest first, from the append-only event log. */
export function doneToday(db: Db, actorId: string, now: Date = new Date()): DoneAct[] {
  const since = startOfDay(now).toISOString();
  const until = startOfDayIn(now, teamZone(), 1).toISOString();
  const recorded = db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, actorId), eq(workflow_events.actor_type, "user"), sql`${workflow_events.event_at} >= ${since}`, sql`${workflow_events.event_at} < ${until}`))
    .orderBy(desc(workflow_events.sequence))
    .all();
  const rfps = new Map(db.select().from(rfp_opportunities).all().map((r) => [r.rfp_id, r] as const));
  // An act Undo this turn took back isn't done, and neither is the undo: both leave the list.
  // Nor is an Ask card closed for a fresh one in its place: it was made again, not dismissed.
  const undone = new Set(recorded.flatMap((ev) => (typeof ev.metadata?.reverses === "string" ? [ev.metadata.reverses] : [])));
  const events = recorded.filter((ev) => !undone.has(ev.event_id) && ev.metadata?.undoes_turn === undefined && !(ev.event_type === "proposed_change.rejected" && ev.metadata?.replaced_by !== undefined));
  // One owner assignment over many questions is one act, and so are gate passes recorded
  // together: one line per batch (correlation id).
  const batched = (ev: (typeof events)[number]) =>
    ev.event_type === "requirement.owner_assigned" || ev.event_type === "requirement.expert_set" || (ev.event_type === "requirement_gate.disposition_recorded" && ev.correlation_id.startsWith(GATE_BATCH_PREFIX));
  const batchSize = new Map<string, number>();
  for (const ev of events) if (batched(ev)) batchSize.set(ev.correlation_id, (batchSize.get(ev.correlation_id) ?? 0) + 1);
  const seenBatch = new Set<string>();
  const acts = events.filter((ev) => !batched(ev) || (!seenBatch.has(ev.correlation_id) && seenBatch.add(ev.correlation_id)));
  return acts.map((ev) => {
    const rfp = ev.rfp_id ? rfps.get(ev.rfp_id) : undefined;
    let title = DONE_TITLES[ev.event_type] ?? label(ev.event_type.replace(".", " "));
    if (ev.event_type === "extraction.field_confirmed") {
      const what = lowerFirst(fieldLabel(String(ev.metadata.field_name ?? "a field")));
      title = ev.metadata.not_stated === true ? `Recorded ${what} as not stated in the RFP` : ev.metadata.not_stated_undone === true ? `Took back not stated for ${what}` : `Confirmed ${what}`;
    }
    const batch = batchSize.get(ev.correlation_id) ?? 0;
    if (ev.event_type === "requirement.owner_assigned" && batch > 1) title = `Assigned writers to ${batch} questions`;
    if (ev.event_type === "requirement.expert_set" && batch > 1) title = `Chose the expert for ${batch} requirements`;
    if (ev.event_type === "requirement_gate.disposition_recorded" && batch > 1) title = `Recorded ${batch} gates as pass`;
    if (ev.event_type === "person.away_set") title = `Marked ${ev.metadata.name ?? "someone"} ${ev.new_state ? "away" : "back"}`;
    if (ev.event_type === "domain_owner.named") title = `Named ${ev.metadata.name ?? "someone"} ${ev.metadata.role === "primary" ? "owner" : "backup"} for ${ev.metadata.subject ?? label(String(ev.metadata.domain ?? ""))}`;
    return {
      id: ev.event_id,
      title,
      objectLabel: rfp ? rfpShortName(rfp) : ev.intake_event_id ? "Intake" : ev.event_type.startsWith("content.") ? "Library" : ev.event_type === "person.away_set" || ev.event_type === "domain_owner.named" ? "People" : "",
      rfpId: ev.rfp_id,
      at: ev.event_at,
      href: rfp ? `/rfps/${rfp.rfp_id}/timeline` : null,
      reason: ev.reason,
    };
  });
}

/** The next dated act across RFPs, for the empty state. */
export function nextDueDate(db: Db, now: Date = new Date()): string | null {
  const t = now.toISOString();
  const row = db.get<{ at: string | null }>(sql`
    select min(at) as at from (
      select planned_at as at from project_milestones where status != 'complete' and planned_at >= ${t}
      union all
      select submission_deadline as at from rfp_opportunities where submission_deadline >= ${t}
    )`);
  return row?.at ?? null;
}

/**
 * D-270: a document sent to an expert waits as one line, not one per item on it. When the expert says
 * they're done, the line says so and points the sender at Close review on Requirements.
 */
function documentActs(db: Db, rfp_id: string, at: { base: { rfpId: string; rfpName: string }; short: string; root: string; roster: Map<string, string> }): Draft[] {
  return documentStatuses(db, rfp_id)
    .filter((d) => !d.document.closed_at && (d.open > 0 || d.document.finished_at))
    .map((d) => {
      const who = spokenName(at.roster.get(d.document.person_id) ?? d.person_name);
      const done = !!d.document.finished_at;
      const overdue = !done && !!d.due_at && d.due_at < new Date().toISOString();
      return {
        ...at.base,
        id: `waiting_sme:doc:${d.document.expert_document_id}`,
        kind: "waiting_sme" as const,
        title: done ? `${who} finished ${d.document.title}` : `${who}: ${d.document.title}`,
        objectLabel: `${at.short} · ${d.answered} of ${d.total} answered`,
        dueAt: done ? null : d.due_at,
        dueLabel: null,
        evidenceSummary: done
          ? `${who} said they are done with ${d.document.title}${d.open ? `, with ${d.open} left unanswered` : ""}. Read the answers, then close the review on Requirements.`
          : `${d.document.title} is on ${who}'s link: ${d.answered} of ${d.total} answered${d.due_at ? `, due ${shortDate(d.due_at)}` : ""}.`,
        href: `${at.root}/requirements`,
        stage: "Requirements › Sent to experts",
        formKind: "stage_form" as const,
        priority: "informational" as const,
        group: "waiting" as const,
        waitingOn: { name: who, status: done ? "Finished" : overdue ? "Late" : "Awaiting response" },
      };
    });
}
