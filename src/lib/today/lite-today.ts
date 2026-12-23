import type { Db } from "@/lib/domain/db";
import { chainStatus } from "@/lib/chain/status";
import { rfpShortName } from "@/lib/rfp/short-name";
import { locateLiteTab } from "@/lib/rfp/stages";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { startCount } from "@/lib/rfp/tab-counts";
import { readInstant } from "@/lib/time/zone";
import { practiceIds } from "@/lib/tour/practice-scope";
import { peopleViewer, teamViewer } from "./viewer";
import { isMyMove, isReminder, openRfps, type Act } from "./acts";
import { todayQueue } from "./queue";

/**
 * Signet Lite Today (overnight plan item 7). The open RFPs a person writes or owns, soonest due first, each with its
 * one next step: the act the RFP waits on them for, as the RFP bar's "Your next step" names it (D-289), or what Signet
 * is doing on it now. A view over the same acts as Full Today; nothing here decides work of its own.
 */
export interface LiteTodayRow {
  rfp_id: string;
  name: string;
  /** The submission deadline, or null when none is set. */
  due_at: string | null;
  /** "1 day left", "Late 3 days". */
  left: string | null;
  /** The Lite tab the next step is on: "Draft", "Sign-off". */
  stage: string | null;
  /** One sentence, leading with the step. */
  step: string;
  href: string;
  button: string;
  /** The person's own step waits here, so this row's button is the page's one primary. */
  mine: boolean;
  /** What Start lists for a person on this RFP, the number on its Start tab (`startCount`, P2b). */
  start: number;
}

export interface LiteToday {
  /** "write" when the person writes any of these RFPs, "own" when they only own or lead them, "team" with sign-in off (every open RFP). */
  role: "write" | "own" | "team";
  rows: LiteTodayRow[];
  /** An agent's cards no row shows, then the person's own acts on no RFP of theirs, most urgent first. */
  asked: Array<{ id: string; title: string; detail: string; href: string; button: string }>;
  needs: number;
}

const ASKED_ROWS = 5;
const CARD_ROWS = 3;

const BUTTON: Record<string, string> = { Start: "Open the RFP", Draft: "Open the draft", "Sign-off": "Open sign-off", Send: "Open Send", "Go or no-go": "Open the decision" };

function tabOf(rfp_id: string, href: string): string | null {
  const [path, search = ""] = href.split("?");
  const rest = path.replace(`/rfps/${rfp_id}`, "").split("/").filter(Boolean);
  return locateLiteTab(rest, search).tab?.label ?? null;
}

/** `person_ids` null: sign-in is off, so Today is the team's, as Full Today's team queue is (D-089), and every open RFP is listed. */
const due = (r: { submission_deadline: string | null; submission_timezone: string | null }) => readInstant(r.submission_deadline, r.submission_timezone)?.getTime() ?? Number.POSITIVE_INFINITY;

export function liteToday(db: Db, person_ids: string[] | null, acts: Act[], now: Date = new Date()): LiteToday {
  const team = person_ids === null;
  const mineIds = new Set(person_ids ?? []);
  // Keeper false on purpose: Lite lists a super admin's own RFPs and acts, not the library's upkeep.
  const viewer = team ? teamViewer() : peopleViewer(person_ids);
  const practice = practiceIds(db);
  // The same open RFPs as Full Today: no CRM pipeline bids nobody has worked, and the person's own practice RFP kept (D-132), as one they own.
  const rfps = openRfps(db, viewer)
    .rfps.map((r) => ({ r, writes: r.proposal_writer_ids.some((id) => mineIds.has(id)), owns: practice.has(r.rfp_id) || [r.opportunity_owner_id, r.rfp_lead_id].some((id) => !!id && mineIds.has(id)) }))
    .filter((x) => team || x.writes || x.owns)
    // D-053: deadlines are stored with and without zones, so they are compared as instants, never as strings. None last.
    .sort((a, b) => due(a.r) - due(b.r));
  const isCard = (a: Act) => a.kind === "agent_request";
  const steps = new Set<string>();
  const rows = rfps.map(({ r }): LiteTodayRow => {
    const start = startCount(db, r.rfp_id).total;
    const status = chainStatus(db, r.rfp_id, viewer, now, acts);
    const due = deadlineState(r.submission_deadline, r.submission_timezone, now);
    const left = due ? due.words : null;
    if (status.waiting) {
      const stage = tabOf(r.rfp_id, status.waiting.href);
      const card = acts.find((a) => isCard(a) && a.id === status.waiting?.id);
      steps.add(status.waiting.id);
      return { rfp_id: r.rfp_id, name: rfpShortName(r), due_at: r.submission_deadline, left, stage, step: card?.asks ? `${card.asks}: ${card.title}` : status.waiting.title, href: status.waiting.href, button: card ? "Open" : ((stage && BUTTON[stage]) ?? "Open the RFP"), mine: true, start };
    }
    const busy = status.drafting ?? (status.running ? status.running.message : null);
    return { rfp_id: r.rfp_id, name: rfpShortName(r), due_at: r.submission_deadline, left, stage: null, step: busy ?? "Nothing waits on you here now.", href: `/rfps/${r.rfp_id}`, button: "Open the RFP", mine: false, start };
  });
  const theirs = new Set(rfps.map((x) => x.r.rfp_id));
  // D-079: only this person's press moves an agent's card and it has no due date, so it comes first, for their own RFPs too.
  const open = acts.filter((a) => isMyMove(a) && !isReminder(a) && (!a.rfpId || !theirs.has(a.rfpId) || (isCard(a) && !steps.has(a.id))));
  const others = open.filter((a) => !isCard(a));
  const asked = [...open.filter(isCard).slice(0, Math.max(CARD_ROWS, ASKED_ROWS - others.length)), ...others]
    .slice(0, ASKED_ROWS)
    .map((a) => ({ id: a.id, title: a.title, detail: [a.asks, a.rfpName, a.dueText].filter(Boolean).join(" · "), href: a.href, button: "Open" }));
  const needs = todayQueue(acts, [], "needs", null).counts.needs;
  return { role: team ? "team" : rfps.some((x) => x.writes) ? "write" : "own", rows, asked, needs };
}
