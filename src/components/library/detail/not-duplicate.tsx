"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** D-047. Undoes a fold: this answer is not the same as the one drafting uses in its place. */
export function NotDuplicate({ keep }: { keep: () => Promise<{ ok: boolean; message: string }> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      variant="link"
      pending={pending}
      className="h-auto gap-1 px-0 align-baseline text-[length:inherit] font-normal text-muted-foreground underline hover:text-foreground"
      onClick={() =>
        start(async () => {
          const r = await keep();
          toast(r.message);
          if (r.ok) router.refresh();
        })
      }
    >
      Not a duplicate
    </Button>
  );
}
