import { CircleAlert } from "lucide-react";
import { IntakeList } from "@/components/intake/intake-list";
import { MailboxActions } from "@/components/intake/mailbox-actions";
import { NewIntakeDialog } from "@/components/intake/new-intake-dialog";
import { getDb } from "@/lib/domain/db";
import { intake_events } from "@/lib/domain/schema";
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
  const toClassify = rows.filter((r) => r.state === "received").length;
  const failed = rows.filter((r) => r.failed).length;
  const mailbox = configuredMailboxSource().status();

  return (
    <div data-bleed className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-end gap-x-4 gap-y-2 px-6 pt-5 pb-3">
        <div>
          <h1 className="text-lg font-semibold">Intake</h1>
          <p className="text-[13px] text-muted-foreground">
            {rows.length} {rows.length === 1 ? "item" : "items"} · {toClassify} to classify · {rows.filter((r) => r.mine).length} waiting on a person
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <MailboxActions source={{ ready: mailbox.ready, detail: mailbox.detail, env: mailbox.env }} importEmails={importEmailFiles} checkMailbox={checkMailbox} />
          <NewIntakeDialog />
        </div>
      </div>
      {failed > 0 && (
        <p role="status" className="mx-6 mb-3 flex items-start gap-2 rounded-sm bg-surface-subtle px-3 py-2 text-[13px]">
          <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <span>
            <b className="font-medium">Classification unavailable, review manually.</b> The model provider refused {failed === 1 ? "one item" : `${failed} items`}; routing doesn&rsquo;t need it.
          </span>
        </p>
      )}
      {rows.length === 0 ? (
        <p className="px-6 py-8 text-[13px] text-muted-foreground">Nothing in the queue. Record what arrived with New intake.</p>
      ) : (
        <IntakeList rows={rows} />
      )}
    </div>
  );
}
