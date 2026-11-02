import { CircleAlert, Inbox } from "lucide-react";
import { IntakeList } from "@/components/intake/intake-list";
import { IntakeHeader } from "@/components/intake/intake-header";
import { label } from "@/components/rfp/labels";
import { EmptyState } from "@/components/tsi/empty-state";
import { LateMark } from "@/components/tsi/deadline-chip";
import { intakeDueAt, stepLateWords } from "@/lib/rfp/deadline-state";
import { getDb } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
import { estimatedClassifyCostUsd } from "@/lib/intake/classify-cost";
import { intakeList } from "@/lib/intake/intake-view";
import { configuredMailboxSource } from "@/lib/intake/mailbox/sources";
import { seedIntakeQueue } from "@/lib/intake/seed";
import { checkMailbox, importEmailFiles } from "./actions";
import { isDemoMode } from "@/lib/shell/demo";
import { me, shownMe } from "@/lib/shell/me";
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
  const role = (await me()).role;
  const canWrite = role !== "viewer";
  // The same due rule Today's intake act reads; the unrouted queue is a writer's only once routed to them (Connor 10-21).
  const oldestLate = oldest ? stepLateWords(intakeDueAt(oldest.received), new Date()) : null;
  // As Today shows it: a super admin seeing the app as a writer gets no intake act, so the mark is not theirs either.
  const shownRole = (await shownMe()).role;
  const queueIsMine = shownRole !== "viewer" && shownRole !== "writer";

  return (
    <div data-bleed className="@container flex h-full min-h-0 flex-col">
      <IntakeHeader
        className="shrink-0 px-(--gutter) pt-5 pb-3"
        meta={
          <>
            {open.length === 0
              ? "Nothing waiting on a person"
              : sharedSource
                ? `${open.length} from the ${sharedSource.replace(/^./, (c) => c.toLowerCase())}`
                : `${open.length} waiting on a person`}
            {unread > 0 ? ` · ${unread} not read by Signet yet` : ""}
            {/* D-355: the queue's lateness, said once, as Today's "Decide N intake items" row says it (blue where it is theirs). */}
            {oldestLate && (
              <>
                {" · the oldest is "}
                <LateMark size="sm" words={oldestLate} mine={queueIsMine} className="align-middle" />
              </>
            )}
          </>
        }
        canWrite={canWrite}
        oldestId={oldest?.id ?? null}
        waiting={open.length}
        mailbox={{ source: { ready: mailbox.ready, detail: mailbox.detail, env: mailbox.env }, importEmails: importEmailFiles, checkMailbox, unread: unread + failed, perItemUsd }}
      />
      {failed > 0 && (
        <p role="status" className="mx-(--gutter) mb-3 flex max-w-measure items-start gap-2 text-table text-pretty">
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span>
            The classifier could not read {failed === 1 ? "one item" : `${failed} items`}. Route {failed === 1 ? "it" : "them"} by hand; nothing waits on it. Each item&rsquo;s page has the details.
          </span>
        </p>
      )}
      {rows.length === 0 ? (
        <EmptyState icon={Inbox} hue="teal" variant="panel" className="px-(--gutter)" title="Nothing in the queue" body="Emails to the shared RFP mailbox show here when they arrive." />
      ) : (
        <IntakeList rows={rows} sharedSource={sharedSource} />
      )}
    </div>
  );
}
