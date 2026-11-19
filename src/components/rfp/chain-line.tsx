"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import type { ChainProgress, ChainStatus } from "@/lib/chain/status";
import { chainPageKey, workingWords } from "@/lib/chain/status-words";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { FormError } from "@/components/tsi/form-error";
import { TextLink, LINK_ALONE } from "@/components/tsi/text-link";

/**
 * D-067. One quiet line in the stage bar: what the AI is working on or a
 * step that stopped. The act the RFP waits on you for is the name row's chip (D-289, YourMoveChip). While a step runs the line
 * asks the RFP's chain call every 4 seconds and reads the whole page again only when something on it moved (D-557): a step
 * landed or stopped, a drafted answer, an answer checked. When a step it watched lands, a toast says what came back.
 */
export function ChainLine({
  rfpId,
  status: drawn,
  act,
}: {
  rfpId: string;
  status: ChainStatus;
  /** Retry and Dismiss for a stopped step; left out for a viewer. */
  act?: { retry: () => Promise<{ ok: boolean; message: string }>; dismiss: () => Promise<{ ok: boolean; message: string }> };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const seen = useRef<Map<string, string> | null>(null);
  const [pending, start] = useTransition();
  const [, startReading] = useTransition();
  // The line's latest words from the chain call, for the page it was drawn with; a new page brings its own.
  const [polled, setPolled] = useState<{ for: ChainStatus; progress: ChainProgress } | null>(null);
  const status: ChainStatus = polled?.for === drawn ? { ...drawn, ...polled.progress } : drawn;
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

  // D-557. The next ask goes 4 s after the last one landed, never on a clock (refresh-guard.test.ts). The page is read
  // again only when the chain call shows something the page draws has moved; the new page then starts the watch over.
  // A page read gives no result, so one that is lost (a restart, a dropped connection) is caught by one more ask 15 s
  // later; a read that lands first clears it. A hidden tab does not ask, and asks once when it is shown again.
  useEffect(() => {
    if (!live) return;
    const page = chainPageKey(drawn);
    let stopped = false;
    let next: ReturnType<typeof setTimeout> | undefined;
    const later = (ms: number) => {
      clearTimeout(next);
      if (!stopped) next = setTimeout(ask, ms);
    };
    async function ask() {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/rfps/${encodeURIComponent(rfpId)}/chain`, { cache: "no-store" });
        if (stopped) return;
        if (res.ok) {
          const progress = (await res.json()) as ChainProgress;
          if (stopped) return;
          if (chainPageKey(progress) !== page) {
            startReading(() => router.refresh());
            return later(15_000);
          }
          setPolled({ for: drawn, progress });
        }
      } catch {
        // Offline for a moment: the next ask tries again.
      }
      later(4_000);
    }
    const shown = () => {
      if (!document.hidden) later(0);
    };
    document.addEventListener("visibilitychange", shown);
    later(4_000);
    return () => {
      stopped = true;
      clearTimeout(next);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [live, drawn, rfpId, router]);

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
  }
  if (!body) return null;
  return (
    <p role="status" aria-live="polite" className="mb-2.5 flex max-w-[80ch] min-w-0 items-center gap-1.5 text-meta">
      {body}
    </p>
  );
}

/** D-198 (DESIGN.md rule 3): the move is hidden on the page whose act it names, where that act is already in view. */
export function names(href: string, pathname: string) {
  // `?assign=1` on the RFP itself is who's on it, which Plan & assign shows as Who works on it.
  if (/^\/rfps\/[^/?#]+\?(?:.*&)?assign=1/.test(href)) return /^\/rfps\/[^/]+\/plan$/.test(pathname);
  return href.split(/[?#]/)[0] === pathname;
}

/**
 * An act on the RFP itself stays on this page instead of leaving it: owner and lead (`?assign=1`) open the
 * header's Assign dialog, and Same RFP? (`#crm-match`) is the line under the header.
 */
export function waitingHref(href: string, pathname: string) {
  const m = /^\/rfps\/[^/?#]+([?#].*)?$/.exec(href);
  return m ? `${pathname}${m[1] ?? "?assign=1"}` : href;
}
