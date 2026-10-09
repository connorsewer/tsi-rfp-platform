import {
  MessageSquareShare,
  MessagesSquare,
  BadgeCheck,
  CalendarCheck,
  CalendarX2,
  RefreshCw,
  CalendarClock,
  Bot,
  ClipboardCheck,
  ClipboardList,
  FileCheck,
  FileSearch,
  FileText,
  FolderOpen,
  History,
  Inbox,
  LibraryBig,
  ListChecks,
  MessageCircleQuestion,
  OctagonX,
  PenLine,
  Receipt,
  Scale,
  Stamp,
  UserRound,
  UsersRound,
  Link2,
  TimerOff,
  LockKeyhole,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import { Avatar } from "@/components/tsi/avatar";
import type { ActKind } from "@/lib/today/acts";
import { Recorder } from "@/components/shell/signed-in";

/** One Lucide icon per act kind (DESIGN.md Iconography). Waiting items show the person instead. */
export const ACT_ICON: Record<ActKind, LucideIcon> = {
  assign_owner: UserRound,
  confirm_fields: ListChecks,
  decide_gates: Scale,
  record_decision: Scale,
  assign_tier: CalendarCheck,
  approve_plan: CalendarCheck,
  review_section: FileCheck,
  review_answers: FileText,
  section_returned: Undo2,
  draft_assigned: PenLine,
  recheck_override: OctagonX,
  approve_dispatch: MessageCircleQuestion,
  attest_package: FolderOpen,
  stage_checks: ListChecks,
  addendum_review: FileSearch,
  send_buyer_questions: MessageSquareShare,
  classify_intake: Inbox,
  routed_intake: Inbox,
  start_final_qa: ClipboardList,
  sign_off_final_qa: ClipboardCheck,
  authorize_submission: Stamp,
  record_receipt: Receipt,
  confirm_sent: CalendarX2,
  check_freshness: RefreshCw,
  library_review: LibraryBig,
  recheck_library: LibraryBig,
  source_changed: History,
  expert_verdicts: BadgeCheck,
  renew_documents: CalendarClock,
  directory_gaps: UsersRound,
  waiting_sme: UserRound,
  waiting_buyer: MessagesSquare,
  agent_request: Bot,
  crm_match: Link2,
  crm_create: Link2,
  background_stalled: TimerOff,
  sign_in_locked: LockKeyhole,
};

/**
 * The footer every Today act shares (DESIGN.md "Always-human act"): the actor is
 * named before the act, and the act's buttons sit on the right.
 */
export function ActBar({ actor, note, children }: { actor: string; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    // Audit SH-04: the bar runs edge to edge, its row keeps the form's measure so Record sits under the form.
    <div className="shrink-0 border-t border-border bg-surface px-6 py-2.5 @max-xl:px-4 @max-xl:[&_kbd]:hidden">
      <div className="flex max-w-3xl flex-wrap items-center gap-2">
      <div className="flex min-w-0 items-center gap-2 text-table text-muted-foreground">
        <Avatar name={actor} size="xs" decorative />
        <span className="min-w-0">
          {note ?? (
            <>
              Records as <span className="text-foreground"><Recorder fallback={actor} /></span>
            </>
          )}
        </span>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>
      </div>
    </div>
  );
}

/** Scroll region above the action bar. */
export function DetailScroll({ children }: { children: React.ReactNode }) {
  // One measure for the head, the explanation and the form, so their right edges line up (design audit UI, Today).
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6 @max-xl:px-4">
      <div className="max-w-3xl">{children}</div>
    </div>
  );
}
