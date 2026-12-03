"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { LINK_ALONE } from "@/components/tsi/text-link";

type Said = { ok: boolean; message: string };

/** D-593 PR C. "Suggest marks for N rows": one background run, its cost said beside it; each suggestion waits under its mark on Draft for a person's Use this mark. */
export function SuggestMarks({ rfpId, rows, cost, suggest }: { rfpId: string; rows: number; cost: string | null; suggest: (rfpId: string) => Promise<Said> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <>
    <button
      type="button"
      aria-busy={busy}
      className={`${LINK_ALONE} pointer-coarse:min-h-11 aria-busy:cursor-progress`}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        const r = await suggest(rfpId).catch((): Said => ({ ok: false, message: "That did not start. Reload the page and try again." }));
        setBusy(false);
        if (r.ok) toast(r.message);
        else toast.error(r.message);
        router.refresh();
      }}
    >
      Suggest marks for {rows === 1 ? "1 row" : `${rows} rows`}
    </button>
    {cost && <span className="text-muted-foreground"> {cost}</span>}
    </>
  );
}
