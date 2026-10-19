"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";
import { toast } from "sonner";
import type { ChainStatus } from "@/lib/chain/status";
import { workingWords } from "@/lib/chain/status-words";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { TextLink, LINK_ALONE } from "@/components/tsi/text-link";

/**
 * D-067. One quiet line in the stage bar: what the AI is working on, a
 * step that stopped, or the act the RFP waits on you for. While a step runs the page
 * re-reads itself; when a step it watched lands, a toast says what came back.
 */
export function ChainLine({
  status,
  act,
}: {
  status: ChainStatus;
  /** Retry and Dismiss for a stopped step; left out for a viewer. */
  act?: { retry: () => Promise<{ ok: boolean; message: string }>; dismiss: () => Promise<{ ok: boolean; message: string }> };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const seen = useRef<Map<string, string> | null>(null);
  const [pending, start] = useTransition();
  // Background steps, drafting runs and answer checks, on one line.
  const working = workingWords(status);
  const live = !!working;
  const press = (run: () => Promise<{ ok: boolean; message: string }>) =>
    start(async () => {
      const r = await run();
      if (!r.ok) toast.error(r.message);
      router.refresh();
    });

  useEffect(() => {
    const before = seen.current;
    seen.current = new Map(status.jobs.map((j) => [j.job_id, j.status] as const));
    if (!before) return;
    for (const j of status.jobs) {
      // A step watched while it ran, or one that started and landed between two reads.
      const landedUnseen = !before.has(j.job_id) && !!j.finishedAt && Date.now() - Date.parse(j.finishedAt) < 15_000;
      if (before.get(j.job_id) !== "running" && !landedUnseen) continue;
      if (j.status === "succeeded") toast(j.message);
      else if (j.status === "failed") toast.error(j.message);
    }
  }, [status.jobs]);

  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => router.refresh(), 4_000);
    return () => clearInterval(id);
  }, [live, router]);

  const failed = status.failed;
  // A stopped step stays until a person retries or dismisses it.
  const fix = failed && (
    <span className="flex shrink-0 items-center gap-2">
      {pathname !== failed.href && (
        <TextLink href={failed.href}>
          Open
        </TextLink>
      )}
      {act && (
        <>
          <button type="button" disabled={pending} className={cn(LINK_ALONE, "disabled:opacity-60")} onClick={() => press(act.retry)}>
            Retry
          </button>
          <button type="button" disabled={pending} className={cn(LINK_ALONE, "disabled:opacity-60")} onClick={() => press(act.dismiss)}>
            Dismiss
          </button>
        </>
      )}
    </span>
  );
  let body: React.ReactNode = null;
  let here = false;
  if (working) {
    body = (
      <>
        <Spinner className="size-3.5 shrink-0 text-activity" />
        <span className="min-w-0 truncate" title={working}>
          <span className="sr-only">Working on it: </span>
          {working}
        </span>
        {failed && (
          <>
            <span className="shrink-0">· <FormError inline quiet>{failed.name} stopped</FormError></span>
            {fix}
          </>
        )}
      </>
    );
  } else if (failed) {
    body = (
      <>
        <span className="min-w-0 truncate" title={failed.message}>
          <FormError inline quiet>{failed.name} stopped:</FormError>{" "}
          {failed.message}
        </span>
        {fix}
      </>
    );
  } else if (status.waiting) {
    // Rule 3: on the page it names the line is hidden but keeps its room, so the frame doesn't move between a stage's views.
    here = names(status.waiting.href, pathname);
    body = (
      <span className="truncate" title={`Waiting on you: ${status.waiting.title}`}>
        <span className="text-muted-foreground">Waiting on you: </span>
        <TextLink inline href={waitingHref(status.waiting.href, pathname)}>
          {status.waiting.title}
        </TextLink>
      </span>
    );
  }
  if (!body) return null;
  return (
    <p role="status" aria-live="polite" aria-hidden={here || undefined} className={cn("mb-2.5 flex max-w-[80ch] min-w-0 items-center gap-1.5 text-meta", here && "invisible")}>
      {body}
    </p>
  );
}

/** D-198 (DESIGN.md rule 3): the line is hidden on the page whose act it names, where that act is already in view. */
function names(href: string, pathname: string) {
  // `?assign=1` on the RFP itself is who's on it, which Plan & assign shows as Who's on it.
  if (/^\/rfps\/[^/?#]+\?(?:.*&)?assign=1/.test(href)) return /^\/rfps\/[^/]+\/plan$/.test(pathname);
  return href.split(/[?#]/)[0] === pathname;
}

/**
 * An act on the RFP itself stays on this page instead of leaving it: owner and lead (`?assign=1`) open the
 * header's Assign dialog, and Same RFP? (`#crm-match`) is the line under the header.
 */
function waitingHref(href: string, pathname: string) {
  const m = /^\/rfps\/[^/?#]+([?#].*)?$/.exec(href);
  return m ? `${pathname}${m[1] ?? "?assign=1"}` : href;
}
