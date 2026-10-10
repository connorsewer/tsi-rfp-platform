"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CleanupStatus } from "@/lib/library/cleanup-run";
import { countGrouped } from "@/lib/format/count";
import { fmt, shortDate } from "./labels";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

// LI-10: a 24 px hit area around a one-line link (WCAG 2.5.8) without changing how it looks.
const LINK = cn(LINK_ALONE, "relative after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-[''] disabled:opacity-60");

/**
 * D-070 (audit A-08). The end of the health line (beauty pass P7): what the AI passes have read at
 * the current words and what changed since, with a capped Run that shows its estimate first. It
 * renders into the line's flex row; the last-run note and the confirm take their own rows.
 */
/** Design C1: a viewer sees the counts and the last run; `run` is passed only to someone whose press works. */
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
      {/* A separate dot, like the health line's own, so a wrapped line ends with it rather than starting with it. */}
      <span aria-hidden>·</span>
      <span className="inline-flex flex-wrap items-baseline gap-x-1.5">
        <span>AI cleanup{facts.length ? `: ${facts.join(" · ")}` : ""}</span>
        {running ? (
          <span role="status" className="text-activity">
            Running: {s.job?.message || "starting"}
          </span>
        ) : (
          work &&
          run &&
          !confirming && (
            <button type="button" onClick={() => setConfirming(true)} className={LINK}>
              Run cleanup
            </button>
          )
        )}
      </span>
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
