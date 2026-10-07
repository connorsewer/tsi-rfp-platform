"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { ChainStatus } from "@/lib/chain/status";
import { Spinner } from "@/components/ui/spinner";

/**
 * D-067 (audit D-01, D-03). One quiet line in the stage bar: what the AI is working on, a
 * step that stopped, or the act the RFP waits on you for. While a step runs the page
 * re-reads itself; when a step it watched lands, a toast says what came back.
 */
export function ChainLine({ status }: { status: ChainStatus }) {
  const router = useRouter();
  const pathname = usePathname();
  const seen = useRef<Map<string, string> | null>(null);
  const live = !!status.running;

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

  const link = "text-link underline-offset-2 hover:underline focus-visible:focus-ring";
  let body: React.ReactNode = null;
  if (status.running) {
    body = (
      <>
        <Spinner className="size-3.5 shrink-0 text-activity" />
        <span className="truncate">
          <span className="text-muted-foreground">Working on it: </span>
          {status.running.message}
        </span>
      </>
    );
  } else if (status.failed) {
    body = (
      <span className="truncate">
        <span className="text-gov-contradicts">{status.failed.name} stopped: </span>
        {status.failed.message}
        {pathname !== status.failed.href && (
          <>
            {" "}
            <Link href={status.failed.href} className={link}>
              Open
            </Link>
          </>
        )}
      </span>
    );
  } else if (status.waiting) {
    body = (
      <span className="truncate">
        <span className="text-muted-foreground">Waiting on you: </span>
        <Link href={waitingHref(status.waiting.href, pathname)} className={link} title={status.waiting.title}>
          {status.waiting.title}
        </Link>
      </span>
    );
  }
  if (!body) return null;
  return (
    <p role="status" aria-live="polite" className="mb-2.5 flex max-w-[48ch] min-w-0 items-center gap-1.5 text-meta">
      {body}
    </p>
  );
}

/**
 * An act on the RFP itself stays on this page instead of leaving it: owner and lead (`?assign=1`) open the
 * header's Assign dialog, and Same RFP? (`#crm-match`) is the line under the header.
 */
export function waitingHref(href: string, pathname: string) {
  const m = /^\/rfps\/[^/?#]+([?#].*)?$/.exec(href);
  return m ? `${pathname}${m[1] ?? "?assign=1"}` : href;
}
