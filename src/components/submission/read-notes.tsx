"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { submitOnModEnter } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

type Read = (rfp_id: string, fd: FormData) => Promise<{ ok: boolean; message: string }>;

/**
 * D-118. Paste the buyer's award or regret notice, or the notes from the debrief call, and the
 * forms below fill in: the outcome, the debrief and the answers' marks. One quick read; nothing is
 * recorded until a person records each form.
 */
export function ReadNotes({ rfpId, read, initial = "", hint }: { rfpId: string; read: Read; initial?: string; hint: string }) {
  const router = useRouter();
  const [text, setText] = useState(initial);
  const [pending, start] = useTransition();
  const run = (fd: FormData) =>
    start(async () => {
      const r = await read(rfpId, fd);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      setText("");
      router.refresh();
    });
  return (
    <form action={run} onKeyDown={submitOnModEnter} aria-label="Read a notice or debrief notes" className="flex flex-col gap-2 rounded-sm bg-surface-subtle px-4 py-3">
      <label htmlFor="read-notes" className="text-table text-pretty">
        {hint}
      </label>
      <Textarea id="read-notes" name="notes" value={text} onChange={(e) => setText(e.target.value)} rows={3} className="min-h-16 bg-surface" placeholder="Paste the award or regret notice, the score sheet or your notes from the call." />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="submit" size="sm" variant="secondary" pending={pending}>
          Fill in from this
        </Button>
        <span className="text-meta text-muted-foreground">One quick AI read. The forms below open filled in for you to check and record.</span>
      </div>
    </form>
  );
}
