"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function WithdrawLinkButton({ reviewId, withdraw }: { reviewId: string; withdraw: (review_id: string) => Promise<{ ok: boolean; message: string }> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      aria-busy={pending}
      onClick={() =>
        start(async () => {
          const r = await withdraw(reviewId);
          if (r.ok) toast(r.message);
          else toast.error(r.message);
          router.refresh();
        })
      }
    >
      Withdraw
    </Button>
  );
}
