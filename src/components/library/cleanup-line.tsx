"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CleanupStatus } from "@/lib/library/cleanup-run";
import { countGrouped } from "@/lib/format/count";
import { fmt, shortDate } from "./labels";
import { FormError } from "@/components/tsi/form-error";

/** The Add menu sends this to open the cleanup confirm (its estimate shows first). */
export const CLEANUP_EVENT = "library:cleanup-confirm";

/**
 * D-070. The AI cleanup's run, under the count line: a run going, a failure, and the confirm with its estimate
 * and cap. The act itself is the Add menu's "Tag N entries" (L-5).
 */
/** A viewer sees the counts and the last run; `run` is passed only to someone whose press works. */
export function CleanupLine({ status: s, run }: { status: CleanupStatus; run?: () => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const running = s.job?.status === "running";

  // While a run goes on, read the page again now and then so the line moves.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(t);
  }, [running, router]);

  const waiting = s.changed + s.untagged;
  // L-5: the act is the Add menu's "Tag N entries" (it sends CLEANUP_EVENT); this line shows only a run going, its confirm, and the last result.
  useEffect(() => {
    const open = () => setConfirming(true);
    window.addEventListener(CLEANUP_EVENT, open);
    return () => window.removeEventListener(CLEANUP_EVENT, open);
  }, []);
  if (!running && !confirming && s.job?.status !== "failed") return null;

  return (
    <>
      {running && (
        <span role="status" className="basis-full text-activity">
          AI cleanup running: {s.job?.message || "starting"}
        </span>
      )}
      {!running && s.job && !confirming && (
        s.job.status === "failed" ? (
          <FormError quiet className="basis-full text-meta">
            Last run {shortDate(s.job.at)}: {s.job.message}
          </FormError>
        ) : (
          <p className="basis-full text-meta text-muted-foreground">
            Last run {shortDate(s.job.at)}: {s.job.message}
          </p>
        )
      )}
      {confirming && run && !running && (
        <div className="mt-1 flex basis-full flex-wrap items-center gap-x-3 gap-y-2 rounded-sm border border-border bg-surface px-3 py-2 text-table text-foreground">
          <p className="min-w-0 flex-1 text-pretty">
            {s.next.entries ? `Tags ${countGrouped(s.next.entries, "entry", "entries")}${waiting > s.next.entries ? ` of ${fmt(waiting)}` : ""}, ${s.next.usd === null ? "at an unpriced model" : `about $${Math.max(s.next.usd, 0.01).toFixed(2)}`} of OpenAI, capped at $1. ` : ""}
            The fact checker also looks for duplicates{s.reread ? " and reads the flagged dates again" : ""}. Nothing changes trust status.
          </p>
          <Button
            size="sm"
            pending={pending}
            onClick={() =>
              start(async () => {
                const r = await run();
                if (r.ok) toast(r.message);
                else toast.error(r.message);
                setConfirming(false);
                router.refresh();
              })
            }
          >
            Run cleanup
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      )}
    </>
  );
}
