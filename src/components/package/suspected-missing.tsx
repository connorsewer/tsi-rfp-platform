"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { PackageActionResult } from "@/app/rfps/[rfp_id]/package/actions";
import { Tip } from "@/components/tsi/tip";

type Act = (rfp_id: string, formData: FormData) => Promise<PackageActionResult>;

const LINK = "rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring";

function useAct(rfpId: string, act: Act) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = (fd: FormData, after?: () => void) =>
    start(async () => {
      const r = await act(rfpId, fd);
      toast(r.message);
      if (r.ok) {
        after?.();
        router.refresh();
      }
    });
  return { pending, run };
}

/**
 * D-151. "Handled" on a suspected-missing item: off this list, kept on the record, with an
 * optional note on what was done ("Asked the buyer; not part of this RFP").
 */
export function MissingHandled({ rfpId, item, handle }: { rfpId: string; item: string; handle: Act }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { pending, run } = useAct(rfpId, handle);
  if (!open) {
    return (
      <Tip text={"Takes it off this list and keeps it on the record with your name and a note"}><button type="button" onClick={() => setOpen(true)} className={LINK}>
        Handled
      </button></Tip>
    );
  }
  return (
    <form
      className="flex basis-full flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData();
        fd.set("item", item);
        fd.set("note", note.trim());
        run(fd);
      }}
    >
      <input
        aria-label={`What was done about ${item} (optional)`}
        autoFocus
        value={note}
        maxLength={300}
        onChange={(e) => setNote(e.target.value)}
        placeholder="What was done (optional)"
        className="h-control min-w-0 flex-1 rounded-sm border border-border-strong bg-surface px-2 text-table text-foreground placeholder:text-tertiary focus-visible:focus-ring"
      />
      <Button type="submit" size="sm" variant="outline" pending={pending}>
        Mark handled
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </form>
  );
}

/** Undo: the item goes back on the list. */
export function MissingUndo({ rfpId, item, reopen }: { rfpId: string; item: string; reopen: Act }) {
  const { pending, run } = useAct(rfpId, reopen);
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        const fd = new FormData();
        fd.set("item", item);
        run(fd);
      }}
      className={`${LINK} disabled:opacity-50`}
    >
      Undo
    </button>
  );
}
