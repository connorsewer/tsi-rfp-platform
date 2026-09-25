"use client";

import { useEffect } from "react";
import { toast } from "sonner";

/**
 * D-089. A viewer sees every control, but each act refuses them on the server (`acting()` in
 * src/lib/shell/me.ts). The refusal arrives as a failed action, so this says why, once.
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
