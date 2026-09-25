"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

type Result = { ok: boolean; message: string };

/** D-116: a Settings act that answers with a toast and refreshes the group. */
export function ActButton({ act, children, primary = false }: { act: () => Promise<Result>; children: React.ReactNode; primary?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant={primary ? "default" : "secondary"}
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = await act();
          if (r.ok) toast(r.message);
          else toast.error(r.message);
          router.refresh();
        })
      }
    >
      {children}
    </Button>
  );
}
