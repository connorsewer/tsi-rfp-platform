"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CleanupStatus } from "@/lib/library/cleanup-run";
import { countGrouped } from "@/lib/format/count";
import { cn } from "@/lib/utils";
import { fmt, shortDate } from "./labels";

// LI-10: a 24 px hit area around a one-line link (WCAG 2.5.8) without changing how it looks.
const LINK = "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] rounded-xs text-link underline-offset-2 hover:underline focus-visible:focus-ring disabled:opacity-60";

/**
 * D-070 (audit A-08). The end of the health line (beauty pass P7): what the AI passes have read at
 * the current words and what changed since, with a capped Run that shows its estimate first. It
 * renders into the line's flex row; the last-run note and the confirm take their own rows.
 */
export function CleanupLine({ status: s, run }: { status: CleanupStatus; run: () => Promise<{ ok: boolean; message: string }> }) {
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
  // LI-06: the line shows only when there is something to run, a run going, or a failure to see.
  const facts = [
    s.changed ? `${fmt(s.changed)} changed since tagged` : null,
    s.untagged ? `${fmt(s.untagged)} never tagged` : null,
    s.reread ? `${countGrouped(s.reread, "date flag")} to read again` : null,
  ].filter(Boolean);
  const work = waiting + s.reread > 0;
  if (!work && !running && s.job?.status !== "failed") return null;

  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-table text-muted-foreground">
        {/* The dot rides with the words, so a wrapped line never starts with it alone. */}
        <span>
          <span aria-hidden className="mr-1.5">·</span>AI cleanup{facts.length ? `: ${facts.join(" · ")}` : ""}</span>
        {running ? (
          <span role="status" className="text-activity">
            Running: {s.job?.message || "starting"}
          </span>
        ) : (
          work &&
          !confirming && (
            <button type="button" onClick={() => setConfirming(true)} className={LINK}>
              Run cleanup
            </button>
          )
        )}
      </p>
      {!running && s.job && !confirming && (
        <p className={cn("basis-full text-meta", s.job.status === "failed" ? "text-gov-contradicts" : "text-muted-foreground")}>
          Last run {shortDate(s.job.at)}: {s.job.message}
        </p>
      )}
      {confirming && !running && (
        <div className="mt-1 flex basis-full flex-wrap items-center gap-x-3 gap-y-2 rounded-sm border border-border bg-surface px-3 py-2 text-table text-foreground">
          <p className="min-w-0 flex-1 text-pretty">
            {s.next.entries ? `Tags ${countGrouped(s.next.entries, "entry", "entries")}${waiting > s.next.entries ? ` of ${fmt(waiting)}` : ""}, ${s.next.usd === null ? "at an unpriced model" : `about $${Math.max(s.next.usd, 0.01).toFixed(2)}`} of OpenAI, capped at $1. ` : ""}
            Jev also checks for duplicates{s.reread ? " and reads the flagged dates again" : ""}. Nothing changes trust status.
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
