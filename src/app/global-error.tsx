"use client";

import "./globals.css";

/** The whole app failed to render. Same words as the page error, without the shell. */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-full bg-background p-6 font-sans text-foreground">
        <title>Something went wrong · TSI RFX</title>
        <h1 className="text-lg font-semibold">TSI RFX didn&rsquo;t load</h1>
        <p role="alert" className="mt-2 max-w-xl text-sm text-muted-foreground">
          Something went wrong on our side. Try again in a moment; if the site was just updated it may still be restarting.
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={() => retry()} className="rounded-sm bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground">
            Try again
          </button>
          <a href="/today" className="rounded-sm border border-border-strong px-3 py-2 text-sm font-semibold">
            Go to Today
          </a>
        </div>
        {error.digest && <p className="mt-3 text-xs text-tertiary">Reference {error.digest}</p>}
      </body>
    </html>
  );
}
