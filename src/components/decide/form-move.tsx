"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { DecideActionResult } from "@/app/rfps/[rfp_id]/decision/actions";

/** D-167. One quiet button that moves a required form between Forms and Appendices. */
export function FormMove({ label, move }: { label: string; move: () => Promise<DecideActionResult> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-end gap-0.5">
      <Button
        size="xs"
        variant="ghost"
        className="text-muted-foreground"
        pending={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await move();
            if (!r.ok) return setError(r.message);
            toast(r.message);
            router.refresh();
          })
        }
      >
        {label}
      </Button>
      {error && (
        <span role="alert" className="text-meta text-gov-contradicts">
          {error}
        </span>
      )}
    </span>
  );
}
