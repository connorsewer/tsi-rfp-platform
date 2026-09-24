"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Audit T-13. Plain words, two ways out, and a reference for whoever reads the server log. Never the framework's message. */
export default function Error({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex max-w-[60ch] flex-col items-start gap-3 py-10">
      <h1 className="text-lg leading-6 font-semibold">This page didn&rsquo;t load</h1>
      <p role="alert" className="text-[14px] text-pretty text-muted-foreground">
        Something went wrong on our side. Nothing you entered was lost. Try again; if it fails the same way, start from Today.
      </p>
      <div className="flex items-center gap-2">
        <Button type="button" onClick={() => retry()}>
          Try again
        </Button>
        <Button variant="outline" render={<Link href="/today" />} nativeButton={false}>
          Go to Today
        </Button>
      </div>
      {error.digest && <p className="text-xs text-tertiary">Reference {error.digest}</p>}
    </div>
  );
}
