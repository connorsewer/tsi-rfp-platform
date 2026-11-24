"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";

type Result = { ok: boolean; message: string };

/**
 * D-572: one press takes the receipt back, with no confirm: it is an Undo. The toast says what came back, and its own Undo
 * puts the receipt back.
 */
export function TakeBackReceipt({ rfpId, receiptId, leaving, takeBack, putBack }: { rfpId: string; receiptId: string; leaving: string; takeBack: (rfp_id: string, receipt_id?: string) => Promise<Result>; putBack: (rfp_id: string, receipt_id?: string) => Promise<Result> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const { offer } = useUndo();
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      pending={pending}
      className="w-fit"
      title={leaving}
      onClick={() =>
        start(async () => {
          const r = await takeBack(rfpId, receiptId);
          if (!r.ok) return void toast.error(r.message);
          offer({
            message: r.message,
            undo: async () => {
              const u = await putBack(rfpId, receiptId);
              router.refresh();
              return u;
            },
          });
          router.refresh();
        })
      }
    >
      Take back this receipt
    </Button>
  );
}
