"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { ReviewActionResult } from "@/app/rfps/[rfp_id]/review/actions";

/**
 * One form shell for every write on this tab (WO-review item 5). The page passes
 * a bound server action and the fields as children, so there is one place where
 * busy state, the result line and the refresh live.
 */
export function ActionForm({
  action,
  submitLabel,
  busyLabel,
  hint,
  variant = "outline",
  className,
  children,
}: {
  action: (formData: FormData) => Promise<ReviewActionResult>;
  submitLabel: string;
  busyLabel: string;
  hint?: string;
  variant?: "default" | "outline";
  className?: string;
  children?: React.ReactNode;
}) {
  const [result, setResult] = useState<ReviewActionResult | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <form
      className={className ?? "flex flex-col gap-2"}
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        start(async () => {
          const next = await action(formData);
          setResult(next);
          if (next.ok) router.refresh();
        });
      }}
    >
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant={variant} disabled={pending} aria-busy={pending}>
          {pending ? busyLabel : submitLabel}
        </Button>
        {(result ?? hint) && (
          <p role="status" className={`text-sm ${result && !result.ok ? "text-gov-red" : "text-muted-foreground"}`}>
            {result ? result.message : hint}
          </p>
        )}
      </div>
    </form>
  );
}

/** The whole dispatch story in the demo: the body goes to the clipboard, a person sends it. */
export function CopyButton({ text, name }: { text: string; name: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
      setTimeout(() => setState("idle"), 2000);
    } catch {
      setState("failed");
    }
  }

  return (
    <span className="flex flex-wrap items-center gap-3">
      <Button type="button" size="sm" variant="outline" onClick={copy}>
        {state === "copied" ? "Copied" : "Copy email"}
        <span className="sr-only"> for {name}</span>
      </Button>
      <span aria-live="polite" className={state === "failed" ? "text-sm font-semibold text-gov-red" : "sr-only"}>
        {state === "copied" ? "Question copied to the clipboard. Nothing was sent." : ""}
        {state === "failed" ? "The browser blocked the copy. Select the question above and copy it by hand." : ""}
      </span>
    </span>
  );
}
