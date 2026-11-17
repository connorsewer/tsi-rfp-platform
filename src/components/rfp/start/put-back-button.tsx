"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Start's one primary when the first drafts were taken back: the same put-back act as Draft's More menu (D-506b). */
export function PutBackButton({ rfpId, label, run }: { rfpId: string; label: string; run: (rfp_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      aria-busy={pending || undefined}
      className="min-h-11"
      onClick={() =>
        // DESIGN rule 7: never disabled; a second press while the first runs does nothing.
        !pending &&
        start(async () => {
          const r = await run(rfpId);
          if (r.ok) toast(r.message);
          else toast.error(r.message);
          router.refresh();
        })
      }
    >
      {label}
    </Button>
  );
}
