import { CircleAlert, Inbox } from "lucide-react";
import { IntakeList } from "@/components/intake/intake-list";
import { MailboxActions } from "@/components/intake/mailbox-actions";
import { NewIntakeDialog } from "@/components/intake/new-intake-dialog";
import { EmptyState } from "@/components/tsi/empty-state";
import { getDb } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { estimatedClassifyCostUsd } from "@/lib/intake/classify-cost";
import { intakeList } from "@/lib/intake/intake-view";
import { configuredMailboxSource } from "@/lib/intake/mailbox/sources";
import { seedIntakeQueue } from "@/lib/intake/seed";
import { checkMailbox, importEmailFiles } from "./actions";
import { isDemoMode } from "@/lib/shell/demo";

export const metadata = { title: "Intake · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/intake.md (WO-UI-28). Everything that arrived, how the system read it, and
 * who routed it. The classifier suggests; a person records every outcome.
 */
export default async function IntakePage() {
  const db = getDb();
  // On the laptop demo the queue seeds itself once, so it never opens on a blank page. Idempotent.
  // Never on a hosted copy: sample mail must not land among TSI's real intake (audit T-09).
  if (isDemoMode() && db.select().from(intake_events).limit(1).all().length === 0) seedIntakeQueue(db);
  const rows = intakeList(db);
  const open = rows.filter((r) => r.open);
  const unread = open.filter((r) => r.classification === "unclassified" && !r.failed).length;
  const failed = open.filter((r) => r.failed).length;
  const mailbox = configuredMailboxSource().status();
  const perItemUsd = unread + failed > 0 ? await estimatedClassifyCostUsd(db) : null;

  return (
    <div data-bleed className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2 px-4 pt-5 pb-3 sm:px-6">
        <div>
          <h1 className="text-title font-semibold">Intake</h1>
          <p className="text-table text-muted-foreground tabular-nums">
            {open.length === 0 ? "Nothing waiting on a person" : `${open.length} waiting on a person`}
            {unread > 0 ? ` · ${unread} not read yet` : ""}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <MailboxActions
            source={{ ready: mailbox.ready, detail: mailbox.detail, env: mailbox.env }}
            importEmails={importEmailFiles}
            checkMailbox={checkMailbox}
            unread={unread + failed}
            perItemUsd={perItemUsd}
          />
          <NewIntakeDialog />
        </div>
      </div>
      {failed > 0 && (
        <p role="status" className="mx-4 mb-3 flex max-w-measure sm:mx-6 items-start gap-2 text-table text-pretty">
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span>
            The classifier couldn&rsquo;t read {failed === 1 ? "one item" : `${failed} items`}. Route {failed === 1 ? "it" : "them"} by hand; nothing waits on it. Each item&rsquo;s page has the details.
          </span>
        </p>
      )}
      {rows.length === 0 ? (
        <EmptyState variant="panel" className="px-4 sm:px-6" icon={<Inbox aria-hidden />} title="Nothing in the queue" body="Mail to the shared RFP mailbox lands here as it arrives. Record anything else with New intake." />
      ) : (
        <IntakeList rows={rows} />
      )}
    </div>
  );
}
