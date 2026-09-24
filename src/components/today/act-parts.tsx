import {
  BadgeCheck,
  CalendarCheck,
  CalendarClock,
  Bot,
  ClipboardCheck,
  ClipboardList,
  FileSearch,
  FileText,
  FolderOpen,
  History,
  Inbox,
  Layers,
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
  type LucideIcon,
} from "lucide-react";
import { initials } from "@/lib/shell/people";
import type { ActKind } from "@/lib/today/acts";
import { cn } from "@/lib/utils";

/** One Lucide icon per act kind (DESIGN.md Iconography). Waiting items show the person instead. */
export const ACT_ICON: Record<ActKind, LucideIcon> = {
  assign_owner: UserRound,
  confirm_fields: ListChecks,
  decide_gates: Scale,
  record_decision: Scale,
  assign_tier: Layers,
  approve_plan: CalendarCheck,
  review_answers: FileText,
  draft_assigned: PenLine,
  recheck_override: OctagonX,
  approve_dispatch: MessageCircleQuestion,
  attest_package: FolderOpen,
  addendum_review: FileSearch,
  classify_intake: Inbox,
  start_final_qa: ClipboardList,
  sign_off_final_qa: ClipboardCheck,
  authorize_submission: Stamp,
  record_receipt: Receipt,
  library_review: LibraryBig,
  recheck_library: LibraryBig,
  source_changed: History,
  expert_verdicts: BadgeCheck,
  renew_documents: CalendarClock,
  directory_gaps: UsersRound,
  waiting_sme: UserRound,
  agent_request: Bot,
};

export function Avatar({ name, size = "md", className }: { name: string; size?: "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-full bg-avatar font-semibold text-avatar-foreground",
        size === "sm" ? "size-[18px] text-[9px]" : "size-[22px] text-[10px]",
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

/**
 * The footer every Today act shares (DESIGN.md "Always-human act"): the actor is
 * named before the act, and the act's buttons sit on the right.
 */
export function ActBar({ actor, note, children }: { actor: string; note?: React.ReactNode; children?: React.ReactNode }) {
  return (
    // Audit SH-04: the bar runs edge to edge, its row keeps the form's measure so Record sits under the form.
    <div className="shrink-0 border-t border-border bg-surface px-6 py-2.5 max-sm:px-4 max-sm:[&_kbd]:hidden">
      <div className="flex max-w-3xl flex-wrap items-center gap-2">
      <div className="flex min-w-0 items-center gap-2 text-table text-muted-foreground">
        <Avatar name={actor} size="sm" />
        <span className="min-w-0">
          {note ?? (
            <>
              Records as <span className="text-foreground">{actor}</span>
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
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-6 max-sm:px-4">
      <div className="max-w-3xl">{children}</div>
    </div>
  );
}
