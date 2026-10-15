"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };

/**
 * D-213. A person's word on whether a library entry was written for one client, which drafting
 * ranks lower, over the tagging pass's read. Setting it back to what the read says takes the word off.
 */
export function OneClientEditor({ marked, read, save }: { marked: boolean | null; read: boolean; save: (one_client: boolean | null) => Promise<Result> }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const now = marked ?? read;

  const run = (one_client: boolean | null) =>
    start(async () => {
      const r = await save(one_client);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setError(null);
      router.refresh();
    });

  const link = cn(LINK_ALONE, "relative self-start text-meta after:absolute after:-inset-x-1 after:-inset-y-1.5 after:content-['']");
  return (
    <div className="flex flex-wrap gap-x-3">
      {/* Back to what the read says takes the mark off, so a later read of new words counts. */}
      <button type="button" disabled={pending} onClick={() => run(!now === read ? null : !now)} className={link}>
        {now ? "Mark as general" : "Mark as one client"}
      </button>
      {error && <FormError className="basis-full text-meta">{error}</FormError>}
    </div>
  );
}
