import {
  Award,
  BadgeCheck,
  BellRing,
  Bot,
  Building2,
  CalendarCheck,
  CalendarClock,
  CalendarX2,
  ClipboardCheck,
  ClipboardList,
  FileCheck,
  FileDown,
  FileSearch,
  FileText,
  FolderOpen,
  History,
  Inbox,
  LibraryBig,
  Link2,
  ListChecks,
  LockKeyhole,
  type LucideIcon,
  MessageCircleQuestion,
  MessageSquareReply,
  MessageSquareShare,
  MessageSquareText,
  MessagesSquare,
  OctagonX,
  PenLine,
  Receipt,
  RefreshCw,
  Scale,
  Stamp,
  TimerOff,
  Undo2,
  UserRound,
  UsersRound,
} from "lucide-react";
import { ActStack, RecordsAs } from "@/components/tsi/human-act";
import type { ActKind } from "@/lib/today/acts";

/** One Lucide icon per act kind (DESIGN.md Iconography). Waiting items show the person instead. */
export const ACT_ICON: Record<ActKind, LucideIcon> = {
  assign_owner: UserRound,
  assign_writers: UserRound,
  confirm_fields: ListChecks,
  decide_gates: Scale,
  record_decision: Scale,
  assign_tier: CalendarCheck,
  approve_plan: CalendarCheck,
  review_section: FileCheck,
  review_answers: FileText,
  section_returned: Undo2,
  draft_assigned: PenLine,
  comment_for_you: MessageSquareText,
  recheck_override: OctagonX,
  approve_dispatch: MessageCircleQuestion,
  attest_package: FolderOpen,
  stage_checks: ListChecks,
  addendum_review: FileSearch,
  send_buyer_questions: MessageSquareShare,
  pre_bid_meeting: CalendarClock,
  buyer_answers_posted: FileDown,
  classify_intake: Inbox,
  routed_intake: Inbox,
  start_final_qa: ClipboardList,
  sign_off_final_qa: ClipboardCheck,
  authorize_submission: Stamp,
  record_receipt: Receipt,
  confirm_sent: CalendarX2,
  record_outcome: Award,
  check_freshness: RefreshCw,
  library_review: LibraryBig,
  recheck_library: LibraryBig,
  source_changed: History,
  expert_verdicts: BadgeCheck,
  renew_documents: CalendarClock,
  directory_gaps: UsersRound,
  waiting_sme: UserRound,
  remind_expert: BellRing,
  remind_department: BellRing,
  waiting_department: Building2,
  waiting_buyer: MessagesSquare,
  agent_request: Bot,
  crm_match: Link2,
  crm_create: Link2,
  background_stalled: TimerOff,
  sign_in_locked: LockKeyhole,
  feedback_answered: MessageSquareReply,
};

/**
 * The footer every Today act shares (DESIGN.md "Always-human act"): the same order as a page's
 * ActFooter, left-aligned, who the act records as above the act's button, which comes first in its row
 * with Skip or Cancel after it. `note` replaces the line when the act says it differently
 * ("Each gate records as …"); `after` adds to it.
 */
export function ActBar({ actor, note, after, children }: { actor: string; note?: React.ReactNode; after?: React.ReactNode; children?: React.ReactNode }) {
  return (
    // A band pinned under the scrolling detail, so the act stays in reach; its row keeps the form's measure.
    <div className="shrink-0 border-t border-border bg-surface px-(--gutter) py-2.5 @max-xl:[&_kbd]:hidden">
      <ActStack className="max-w-3xl gap-1.5" records={note ? <p className="text-table text-muted-foreground">{note}</p> : <RecordsAs actorName={actor} note={after} />}>
        {children}
      </ActStack>
    </div>
  );
}

export function DetailScroll({ children }: { children: React.ReactNode }) {
  // One measure for the head, the explanation and the form, so their right edges line up.
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-(--gutter) pt-5 pb-6">
      <div className="max-w-3xl">{children}</div>
    </div>
  );
}
