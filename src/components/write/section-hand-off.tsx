"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { approveSectionCleanAction } from "@/app/rfps/[rfp_id]/drafting/actions";
import { markSectionReadyAction, reopenSectionAction } from "@/app/rfps/[rfp_id]/drafting/document/actions";
import { useHeld, useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { count } from "@/lib/format/count";
import type { DocumentSection } from "@/lib/write/document";
import { sectionName } from "@/lib/write/section-name";

/**
 * Writer view W1: the section's hand-off, beside its heading. "Mark Technology ready" is held for Undo
 * like Approve (D-100): the section reads as ready at once and is written after six seconds.
 * Reopen takes an optional reason, which the writer reads on Today.
 */
export function SectionHandOff({ rfpId, section, canWrite, clean = 0 }: { rfpId: string; section: DocumentSection; canWrite: boolean; clean?: number }) {
  const { hold } = useUndo();
  const id = section.requirement_id!;
  const key = `section:${id}`;
  const held = useHeld(key);
  const cleanKey = `section-clean:${id}`;
  const approving = useHeld(cleanKey);
  const name = sectionName(section);
  // The button names the section as its heading does, beside it ("Mark Technology ready").
  const short = section.title ? (section.title.length > 32 ? `${section.title.slice(0, 31).trimEnd()}…` : section.title) : name;
  const undrafted = section.total - section.drafted;
  const review = section.review;
  const ready = held || review?.state === "ready";

  const mark = () =>
    hold({
      key,
      message: `Marked ${name} ready for review`,
      back: `${window.location.pathname}${window.location.search}#section-${id}`,
      commit: () => markSectionReadyAction(rfpId, id),
    });

  // D-530: one act at a time beside the heading. While the section has clean answers, approving them comes
  // first; the hand-off follows once none are left. Held for Undo, then each answer is approved on its own record.
  const approveClean = () =>
    hold({
      key: cleanKey,
      message: `Approved ${count(clean, "clean answer")} in ${section.title ?? name}`,
      back: `${window.location.pathname}${window.location.search}#section-${id}`,
      commit: () => approveSectionCleanAction(rfpId, id),
    });

  if (canWrite && !ready && (clean > 0 || approving))
    return (
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-meta">
        {approving ? (
          <span className="text-secondary-text">Approving {count(clean, "clean answer")}</span>
        ) : (
          <Button variant="outline" size="sm" onClick={approveClean}>
            Approve {count(clean, "clean answer")}
          </Button>
        )}
      </div>
    );

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-meta">
      {ready ? (
        <>
          <span className="text-secondary-text">
            {held || !review ? "Ready for review" : `Ready for review · marked by ${review.by_name}`}
            {!held && review?.edited ? ` · ${count(review.edited, "answer")} edited since` : ""}
          </span>
          {canWrite && !held && <Reopen rfpId={rfpId} sectionId={id} name={name} />}
        </>
      ) : (
        canWrite &&
        section.drafted > 0 &&
        // A section with an answer still to draft isn't ready to hand off: say what's left instead.
        (undrafted > 0 ? (
          <span className="text-tertiary">{undrafted === 1 ? "1 answer" : `${undrafted} answers`} to draft before it is ready</span>
        ) : (
          <Button variant="outline" size="sm" onClick={mark}>
            Mark {short} ready
          </Button>
        ))
      )}
    </div>
  );
}

function Reopen({ rfpId, sectionId, name }: { rfpId: string; sectionId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const ids = useId();
  const submit = () =>
    start(async () => {
      const r = await reopenSectionAction(rfpId, sectionId, reason);
      toast(r.message);
      if (!r.ok) return;
      setOpen(false);
      setReason("");
      router.refresh();
    });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="link" size="xs" className="px-0" />}>Reopen</PopoverTrigger>
      <PopoverContent align="end">
        <label htmlFor={`${ids}-reason`} className="text-secondary-text">
          What should change in {name}? The writer reads this on Today.
        </label>
        <Textarea id={`${ids}-reason`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} className="min-h-14" />
        <div className="flex justify-end">
          <Button size="sm" onClick={submit} disabled={pending}>
            Reopen {name}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
