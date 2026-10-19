"use client";

import { Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { Button } from "@/components/ui/button";

type Said = { ok: boolean; message: string };

/**
 * "Make summary" or "Refresh": freezes a new version. Earlier versions, and anything shared, keep theirs.
 * Before the first version, Make summary is the page's primary (rule 10); Refresh is a secondary.
 */
export function MakeSummaryButton({ make, label, hint, primary = false }: { make: () => Promise<Said>; label: string; hint?: string; primary?: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <span className="inline-flex flex-wrap items-center gap-3">
      <Button
        type="button"
        variant={primary ? "default" : "outline"}
        pending={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await make();
            if (r.ok) toast(r.message);
            else setError(r.message);
            router.refresh();
          })
        }
      >
        {label}
      </Button>
      {error && !pending && (
        <FormError inline className="text-table text-pretty">
          {error}
        </FormError>
      )}
      {hint && !pending && !error && <span className="text-table text-muted-foreground">{hint}</span>}
    </span>
  );
}

/** The browser's own print, where "Save as PDF" lives. The page's print style leaves only the summary. */
export function PrintSummaryButton() {
  return (
    <Button type="button" variant="ghost" onClick={() => window.print()}>
      <Printer aria-hidden />
      Print or save as PDF
    </Button>
  );
}
