"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * DESIGN.md viewer rule (design call C1, superseding D-089's "a viewer sees every control"): a
 * viewer's page hides each control they can't use and says who can (`WhoCan`). Every act still
 * refuses them on the server (`acting()` in src/lib/shell/me.ts); if a refusal arrives anyway, as a
 * failed action from a page opened before a role change, this says why, once.
 */
export function ReadOnlyNotice({ message }: { message: string }) {
  useEffect(() => {
    const onReject = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      toast.error(message, { id: "read-only" });
    };
    window.addEventListener("unhandledrejection", onReject);
    return () => window.removeEventListener("unhandledrejection", onReject);
  }, [message]);
  return null;
}
