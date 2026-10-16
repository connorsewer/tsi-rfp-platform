"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/log/client-report";
import { isStaleBuild } from "@/lib/log/stale-build";
import "./globals.css";

/** The whole app failed to render. Same words as the page error, without the shell, so no shared components. */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => reportClientError(error), [error]);
  const stale = isStaleBuild(error);
  return (
    <html lang="en">
      <body className="min-h-full bg-background px-6 py-16 font-sans text-foreground antialiased">
        <title>Something went wrong · Signet</title>
        <main className="mx-auto flex max-w-pane flex-col items-start gap-2">
          <h1 className="text-title font-semibold">{stale ? <>Signet was updated</> : <>Signet didn&rsquo;t load</>}</h1>
          <p role="alert" className="max-w-md text-body text-pretty text-muted-foreground">
            {stale
              ? "A new version was released while this page was open, so your last change didn\u2019t go through. Copy anything you typed first, then reload the page and make the change again."
              : "Something went wrong on our side. Try again in a moment; if the site was just updated it may still be restarting."}
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => (stale ? window.location.reload() : retry())}
              className="inline-flex h-(--control-h) items-center rounded-sm bg-primary px-3 text-table font-medium text-primary-foreground outline-none focus-visible:focus-ring"
            >
              {stale ? "Reload page" : "Try again"}
            </button>
            <a
              href="/today"
              className="inline-flex h-(--control-h) items-center rounded-sm border border-border bg-surface px-3 text-table font-medium shadow-raised outline-none focus-visible:focus-ring"
            >
              Go to Today
            </a>
          </div>
          {error.digest && <p className="mt-1 text-meta text-tertiary tabular-nums">Reference {error.digest}</p>}
        </main>
      </body>
    </html>
  );
}
