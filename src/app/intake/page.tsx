import { CircleAlert, Inbox } from "lucide-react";
import { IntakeList } from "@/components/intake/intake-list";
import { MailboxActions } from "@/components/intake/mailbox-actions";
import { DecideOldest } from "@/components/intake/decide-oldest";
import { label } from "@/components/rfp/labels";
import { NewIntakeDialog } from "@/components/intake/new-intake-dialog";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageHeader } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { estimatedClassifyCostUsd } from "@/lib/intake/classify-cost";
import { intakeList } from "@/lib/intake/intake-view";
import { configuredMailboxSource } from "@/lib/intake/mailbox/sources";
import { seedIntakeQueue } from "@/lib/intake/seed";
import { checkMailbox, importEmailFiles } from "./actions";
import { isDemoMode } from "@/lib/shell/demo";
import { me } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Intake · Signet" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/intake.md (WO-UI-28). Everything that arrived, how the system read it, and
 * who routed it. The classifier suggests; a person records every outcome.
 */
export default async function IntakePage() {
  await showViewerTimes();
  const db = getDb();
  // On the laptop demo the queue seeds itself once, so it never opens on a blank page. Idempotent.
  // Never on a hosted copy: sample mail must not land among TSI's real intake.
  if (isDemoMode() && db.select().from(intake_events).limit(1).all().length === 0) seedIntakeQueue(db);
  const rows = intakeList(db);
  const open = rows.filter((r) => r.open);
  const unread = open.filter((r) => r.classification === "unclassified" && !r.failed).length;
  // The oldest one still waiting; the queue is newest first, so compare the dates.
  const oldest = open.reduce<(typeof open)[number] | null>((a, r) => (!a || r.received < a.received ? r : a), null);
  // One source for every row: said once in the count line, and the Source column drops.
  const channels = new Set(rows.map((r) => r.channel));
  // Only the shared mailbox is said in the count line; any other single channel keeps its column.
  const sharedSource = rows.length > 0 && channels.size === 1 && channels.has("shared_mailbox") ? label("shared_mailbox") : null;
  const failed = open.filter((r) => r.failed).length;
  const mailbox = configuredMailboxSource().status();
  const perItemUsd = unread + failed > 0 ? await estimatedClassifyCostUsd(db) : null;
  // A viewer can't record or import intake, so neither is offered.
  const canWrite = (await me()).role !== "viewer";

  return (
    <div data-bleed className="@container flex h-full min-h-0 flex-col">
      <PageHeader
        className="shrink-0 px-4 pt-5 pb-3 @xl:px-6"
        title="Intake"
        meta={
          <>
            {open.length === 0
              ? "Nothing waiting on a person"
              : sharedSource
                ? `${open.length} from the ${sharedSource.replace(/^./, (c) => c.toLowerCase())}`
                : `${open.length} waiting on a person`}
            {unread > 0 ? ` · ${unread} not read yet` : ""}
          </>
        }
        actions={
          canWrite && (
            <>
              <MailboxActions source={{ ready: mailbox.ready, detail: mailbox.detail, env: mailbox.env }} importEmails={importEmailFiles} checkMailbox={checkMailbox}
                unread={unread + failed}
                perItemUsd={perItemUsd}
              />
              <NewIntakeDialog />
            </>
          )
        }
        primary={canWrite && <DecideOldest oldestId={oldest?.id ?? null} waiting={open.length} />}
      />
      {failed > 0 && (
        <p role="status" className="mx-4 mb-3 flex max-w-measure @xl:mx-6 items-start gap-2 text-table text-pretty">
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span>
            The classifier couldn&rsquo;t read {failed === 1 ? "one item" : `${failed} items`}. Route {failed === 1 ? "it" : "them"} by hand; nothing waits on it. Each item&rsquo;s page has the details.
          </span>
        </p>
      )}
      {rows.length === 0 ? (
        <EmptyState icon={Inbox} hue="teal" variant="panel" className="px-4 @xl:px-6" title="Nothing in the queue" body="Mail to the shared RFP mailbox lands here as it arrives." />
      ) : (
        <IntakeList rows={rows} sharedSource={sharedSource} />
      )}
    </div>
  );
}
