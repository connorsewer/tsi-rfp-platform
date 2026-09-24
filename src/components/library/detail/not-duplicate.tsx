"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

/** D-047. Undoes a fold: this answer is not the same as the one drafting uses in its place. */
export function NotDuplicate({ keep }: { keep: () => Promise<{ ok: boolean; message: string }> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <button
      type="button"
      disabled={pending}
      className="text-muted-foreground underline underline-offset-2 hover:text-foreground disabled:opacity-50"
      onClick={() =>
        start(async () => {
          const r = await keep();
          toast(r.message);
          if (r.ok) router.refresh();
        })
      }
    >
      {pending ? "Separating…" : "Not a duplicate"}
    </button>
  );
}
