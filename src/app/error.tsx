"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { EmptyState } from "@/components/tsi/empty-state";
import { PageFrame } from "@/components/tsi/page-header";
import { Button } from "@/components/ui/button";
import { reportClientError } from "@/lib/log/client-report";
import { log } from "@/lib/log/logger";

/** Audit T-13. Plain words, two ways out, and a reference for whoever reads the server log. Never the framework's message. */
export default function Error({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    log.error("page", "error boundary", { ref: error.digest ?? null, err: error });
    reportClientError(error);
  }, [error]);

  // D-089. A viewer's change is refused on the server, and some acts land here when it is.
  if (typeof document !== "undefined" && document.body.dataset.role === "viewer") {
    return (
      <PageFrame width="pane">
        <EmptyState
          variant="panel"
          icon={<TriangleAlert aria-hidden />}
          as="h1"
          title={<>That didn&rsquo;t go through</>}
          body={<span role="alert">Your role can see everything but not change it, so a change stops here. If you weren&rsquo;t changing anything, go back and try again.</span>}
          action={
            <Button type="button" onClick={() => retry()}>
              Back to the page
            </Button>
          }
        />
      </PageFrame>
    );
  }

  return (
    <PageFrame width="pane">
      <EmptyState
        variant="panel"
        icon={<TriangleAlert aria-hidden />}
        as="h1"
        title={<>This page didn&rsquo;t load</>}
        body={
          <span role="alert">Something went wrong on our side. Nothing you entered was lost. Try again; if it fails the same way, start from Today.</span>
        }
        action={
          <span className="flex flex-col items-start gap-3">
            <span className="flex items-center gap-2">
              <Button type="button" onClick={() => retry()}>
                Try again
              </Button>
              <Button variant="secondary" render={<Link href="/today" />} nativeButton={false}>
                Go to Today
              </Button>
            </span>
            {error.digest && <span className="text-meta text-tertiary tabular-nums">Reference {error.digest}</span>}
          </span>
        }
      />
    </PageFrame>
  );
}
