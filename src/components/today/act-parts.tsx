import {
  BadgeCheck,
  CalendarCheck,
  CalendarClock,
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
};

export function Avatar({ name, size = "md", className }: { name: string; size?: "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid shrink-0 place-items-center rounded-full bg-gray-200 font-semibold text-gray-800",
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
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-surface px-6 py-2.5">
      <div className="flex min-w-0 items-center gap-2 text-[13px] text-muted-foreground">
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
  );
}

/** Scroll region above the action bar. */
export function DetailScroll({ children }: { children: React.ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-[18px] pb-6">{children}</div>;
}
