"use client";

import "./globals.css";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en">
      <body className="min-h-full bg-background p-6 font-sans text-foreground">
        <title>Something went wrong · TSI RFX platform</title>
        <h1 className="text-xl font-semibold">The app did not load</h1>
        <p role="alert" className="mt-2 max-w-xl text-sm text-muted-foreground">
          {error.message || "Something went wrong on the server."}
        </p>
        <button
          type="button"
          onClick={() => retry()}
          className="mt-4 rounded-sm bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground"
        >
          Try again
        </button>
      </body>
    </html>
  );
}
