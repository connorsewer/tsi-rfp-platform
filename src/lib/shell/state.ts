import { splits } from "@/lib/log/timed";
import type { RfpView } from "@/lib/domain/enums";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { label } from "@/lib/rfp/labels";
import { rfpShortName } from "@/lib/rfp/short-name";
import type { Db } from "@/lib/domain/db";
import { content_items, jobs, rfp_opportunities } from "@/lib/domain/schema";
import { type Act, type Viewer } from "@/lib/today/acts";
import { inboxCountHeld } from "@/lib/library/inbox";
import { railActs, railCounts, type Defer, type RailCounts } from "./counts";
import { railRfps, type RailRfp } from "./rail-rfps";
import { isDemoMode } from "./demo";
import { QUIET_KINDS } from "@/lib/chain/queue";
import { FRESH, onboardingFor } from "@/lib/tour/onboarding";
import type { Me, Role } from "@/lib/auth/accounts";
import { askOn } from "@/lib/ask/flag";
import { appMoves, rfpNames, todayMoves } from "@/lib/ask/next-move";
import { waitingConversations } from "@/lib/ask/waiting";
import { conversationsFor } from "@/lib/ask/store";
import { overviewMoves } from "@/lib/rfp/overview";
import { askEnded, askRunning } from "./away";
import { hiddenRfp } from "./missing";
import type { AskEnded, AskRunning } from "./away-words";

/**
 * What the shell shows around a page: rail counts, the names behind the ids in
 * the path, and running jobs. The root layout renders it once; after a client navigation the
 * shell asks /api/shell for the new path, because a root layout doesn't re-render then.
 */
export interface ShellState {
  path: string;
  counts: RailCounts;
  rfpId: string | null;
  rfpName: string | null;
  /** The RFP's whole name, for a pane wide enough to show it (Ask's empty state at full size). */
  rfpFullName: string | null;
  itemId: string | null;
  itemTitle: string | null;
  jobs: string[];
  demo: boolean;
  /** D-131. The person's place in getting started, for the tour card. */
  onboarding: {
    role: Role;
    chaptersDone: string[];
  };
  /** Ask UI, Needs you: the conversation where something in Ask waits on this person (`askWaiting`), for the dot and the button to open. Null while Ask is off. */
  askWaiting: string | null;
  /** The person's turn still running, for the Ask button's working dot and the tab title's dot while Ask isn't in front. Null while Ask is off. */
  askRunning: AskRunning | null;
  /** How the turn the browser watched running came out (`watch`), matched by its id. Null until it ends, and while Ask is off. */
  askEnded: AskEnded | null;
  /** D-193: Ask's empty-state suggestions for this page, where it has its own (the RFP's Overview, and Today's from the person's acts). Null elsewhere, and while Ask is off. */
  askMoves: string[] | null;
  /** The rail's "Your RFPs", sorted by what needs the person (rail-rfps.ts). */
  railRfps: RailRfp[];
  /** Whether those are every live RFP (a super admin's) rather than the person's own: the group's name says which. */
  railRfpsAll: boolean;
  /** The rail's "Conversations", the person's last few, pinned first. Empty while Ask is off. */
  railConversations: RailConversation[];
  /** D-516: Lite or Full, this person's own choice, so the breadcrumb names an RFP's place as its bar does. */
  rfpViewChoice: RfpView;
  /** The Today count, "Your RFPs" or the Inbox count are the ones held from before the last act (`railActs`, `inboxCountHeld` with `defer`): the shell reads its state once more. */
  railHeld: boolean;
}

/** A conversation row in the rail: its name, and whether something in it waits on the person (`askWaiting`'s rule). */
export interface RailConversation {
  id: string;
  title: string;
  waiting: boolean;
}

export const RAIL_CONVERSATIONS = 4;

function railConversations(db: Db, actor_id: string, waitingIds: string[]): RailConversation[] {
  const waiting = new Set(waitingIds);
  return conversationsFor(db, { actor_id }, RAIL_CONVERSATIONS, { pinnedFirst: true }).map((c) => ({
    id: c.conversation_id,
    // Ask's own list says the same of a conversation with no name yet (conversations.tsx).
    title: c.title ?? "A conversation",
    waiting: waiting.has(c.conversation_id),
  }));
}

/** `defer` is for the root layout only (`railActs`); Today's own page reads its acts fresh, so its rail does too. */
/** A side menu read at least this long logs its parts. */
const SLOW_SHELL_MS = 250;

export function shellState(db: Db, path: string, viewer: Viewer, acts?: Act[], me?: Pick<Me, "actorId" | "role">, watch?: string | null, rfpViewChoice: RfpView = "full", defer?: Defer): ShellState {
  const asking = !!me && askOn();
  const t = splits();
  const started = me ? t.part("onboarding", () => onboardingFor(db, me.actorId)) : FRESH;
  const rfpId = /^\/rfps\/([^/?#]+)/.exec(path)?.[1] ?? null;
  const itemId = /^\/content\/([0-9a-f-]{36})/.exec(path)?.[1] ?? null;
  // D-132: a practice RFP this person can't see names nothing here, as its page answers 404.
  const rfp = rfpId && !hiddenRfp(db, rfpId, me?.actorId ?? null) ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get() : undefined;
  const item = itemId ? db.select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, itemId)).get() : undefined;
  // D-067: on an RFP page the stage bar says what that RFP's jobs are doing; the tray keeps the rest.
  const running = t.part("jobs", () =>
    db
      .select()
      .from(jobs)
      .where(and(inArray(jobs.status, ["queued", "running"]), notInArray(jobs.kind, [...QUIET_KINDS])))
      .all()
      .filter((j) => !rfpId || j.rfp_id !== rfpId),
  );
  const now = new Date();
  // One Today computation serves the count and the RFP rows: the request's own, or the rail's memo.
  const onToday = /^\/today(?:[?#]|$)/.test(path);
  const rail = acts ? { acts, held: false } : t.part("acts", () => railActs(db, viewer, now, onToday ? undefined : defer));
  const mine = rail.acts;
  const inbox = t.part("inbox", () => inboxCountHeld(db, now, path.startsWith("/content") ? undefined : defer));
  const waiting = asking ? t.part("waiting", () => waitingConversations(db, me.actorId)) : [];
  const askMoves = t.part("moves", () =>
    !asking
      ? null
      : onToday
        ? // Today's suggestions come from the acts the rail already read, so Today's list isn't worked out twice.
          todayMoves(mine, rfpNames(db, mine, me.actorId), appMoves(me.role === "viewer"))
        : rfpId && /^\/rfps\/[^/?#]+\/overview(?:[?#]|$)/.test(path) && !hiddenRfp(db, rfpId, me.actorId)
          ? overviewMoves(db, rfpId)
          : null,
  );
  const state: ShellState = {
    path,
    counts: railCounts(db, viewer, now, mine, t.part, inbox.n),
    rfpId,
    rfpName: rfp ? rfpShortName(rfp) : null,
    rfpFullName: rfp?.rfp_name ?? null,
    itemId,
    itemTitle: item ? (item.title.length > 60 ? `${item.title.slice(0, 58).trimEnd()}…` : item.title) : null,
    jobs: running.map((j) => j.progress_message ?? `${label(j.kind)} running`),
    demo: isDemoMode(),
    onboarding: { role: me?.role ?? "viewer", chaptersDone: started.chaptersDone },
    askWaiting: waiting[0] ?? null,
    askRunning: asking ? t.part("running", () => askRunning(db, me.actorId)) : null,
    askEnded: asking && watch ? askEnded(db, me.actorId, watch) : null,
    askMoves,
    railRfps: t.part("rfps", () => railRfps(db, viewer, mine, now)),
    railRfpsAll: viewer.keeper,
    railConversations: asking ? t.part("conversations", () => railConversations(db, me.actorId, waiting)) : [],
    rfpViewChoice,
    railHeld: rail.held || inbox.held,
  };
  // Which part of the side menu's read is slow, on one line.
  t.log("shell", "state parts", { path }, SLOW_SHELL_MS);
  return state;
}
