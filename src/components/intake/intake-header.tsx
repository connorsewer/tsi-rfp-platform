"use client";

import { PageHeader } from "@/components/tsi/page-header";
import { DecideOldest } from "./decide-oldest";
import { useMailboxActs } from "./mailbox-actions";
import { NewIntakeDialog } from "./new-intake-dialog";

/**
 * Intake's title row (rule 10): Decide the oldest is the primary, New intake the one secondary, and the
 * mailbox acts (import, check, read the unread) are the More menu's items. A viewer sees the title alone.
 */
export function IntakeHeader({
  meta,
  className,
  canWrite,
  oldestId,
  waiting,
  mailbox,
}: {
  meta: React.ReactNode;
  className?: string;
  canWrite: boolean;
  oldestId: string | null;
  waiting: number;
  mailbox: Parameters<typeof useMailboxActs>[0];
}) {
  const acts = useMailboxActs(mailbox);
  return (
    <>
      <PageHeader
        className={className}
        title="Intake"
        meta={meta}
        primary={canWrite && <DecideOldest oldestId={oldestId} waiting={waiting} />}
        secondary={canWrite && <NewIntakeDialog />}
        more={canWrite && acts.items}
        morePending={acts.busy}
      />
      {canWrite && acts.dialog}
    </>
  );
}
