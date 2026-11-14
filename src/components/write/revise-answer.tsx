"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { clearEvidenceCache } from "@/components/evidence/evidence-panel";
import { submitOnModEnter } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE, LINK_INLINE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";

type Result = { ok: boolean; message: string };

export interface NoteLine {
  key: string;
  /** "Sent back by Alex Chen", "Priya Shah replied", "The buyer answered"; null when the line speaks for itself. */
  who: string | null;
  quote: string;
}

const LINK = LINK_ALONE;

/** After an act: drop a pinned ?version= so the new latest shows, else refresh. */
function useLand() {
  const router = useRouter();
  return () => {
    clearEvidenceCache();
    const url = new URL(window.location.href);
    if (url.searchParams.has("version")) {
      url.searchParams.delete("version");
      router.replace(`${url.pathname}?${url.searchParams}`, { scroll: false });
    } else router.refresh();
  };
}

function useRevise(rfpId: string, revise: (rfp_id: string, fd: FormData) => Promise<Result>, done: () => void) {
  const land = useLand();
  const [pending, start] = useTransition();
  const run = (fd: FormData) =>
    start(async () => {
      const r = await revise(rfpId, fd);
      if (r.ok) {
        toast(r.message);
        done();
        land();
      } else toast.error(r.message);
    });
  return { pending, run };
}

/**
 * D-115. The notes that ask this answer to change, where the answer is: the send-back reason, an
 * expert's reply, the buyer's answer, the limit. One act writes the next version with them, keeping
 * the writer's words and citations where they hold; the review is the Accept.
 */
export function RevisionNotes({
  rfpId,
  requirementId,
  notes,
  cost,
  revise,
}: {
  rfpId: string;
  requirementId: string;
  notes: NoteLine[];
  cost: string | null;
  revise: (rfp_id: string, fd: FormData) => Promise<Result>;
}) {
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const { pending, run } = useRevise(rfpId, revise, () => setNote(""));
  return (
    <form action={run} onKeyDown={submitOnModEnter} aria-label="Notes asking for a change" className="-mb-3 flex flex-col gap-2 rounded-sm bg-surface-subtle px-4 py-3 text-table text-pretty">
      <input type="hidden" name="requirement_id" value={requirementId} />
      <ul className="flex flex-col gap-1">
        {notes.map((n) => (
          <li key={n.key}>
            {n.who && <span className="text-muted-foreground">{n.who}: </span>}
            {n.who ? `“${n.quote.replace(/[.\s]+$/, "")}.”` : n.quote}
          </li>
        ))}
      </ul>
      {adding && <Textarea name="note" aria-label="Anything else to change" value={note} onChange={(e) => setNote(e.target.value)} autoFocus className="min-h-16 bg-surface" placeholder="Anything else to change (optional)" />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="submit" size="sm" variant="secondary" pending={pending}>
          {notes.length === 1 ? "Revise with this note" : "Revise with these notes"}
        </Button>
        {!adding && (
          <button type="button" className={LINK} onClick={() => setAdding(true)}>
            Add a note
          </button>
        )}
        <span className="text-meta text-muted-foreground">
          Writes the next version from this one{cost ? `, ${cost}` : ""}. Or edit it yourself.
        </span>
      </div>
    </form>
  );
}

/** D-115. With nothing on the answer asking for a change, the writer says what should change. */
/**
 * D-515: `other` is this answer at the other speed, one press: "Write it fuller" on a Standard
 * RFP, "Write it shorter" on a Full one. It is a revision with a set note, so edits and Undo hold.
 */
export function ReviseButton({ rfpId, requirementId, cost, revise, other }: { rfpId: string; requirementId: string; cost: string | null; revise: (rfp_id: string, fd: FormData) => Promise<Result>; other?: { label: string; note: string } }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { pending, run } = useRevise(rfpId, revise, () => {
    setNote("");
    setOpen(false);
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip text="Tell the AI what to change, and it writes the next version from this one. This version stays.">
        <PopoverTrigger render={<button type="button" className={LINK} />}>Revise</PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="w-80">
        <form className="flex flex-col gap-2.5" onKeyDown={submitOnModEnter} action={run}>
          <input type="hidden" name="requirement_id" value={requirementId} />
          <p className="text-meta text-muted-foreground">The next version keeps these words and their citations, and changes what you ask{cost ? `, ${cost}` : ""}.</p>
          <Textarea name="note" aria-label="What should change" value={note} onChange={(e) => setNote(e.target.value)} autoFocus className="min-h-24" placeholder="Lead with the 24/7 service desk and cut the history." />
          <div className="flex items-center justify-end gap-1.5">
            {other && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                className="mr-auto"
                onClick={() => {
                  const fd = new FormData();
                  fd.set("requirement_id", requirementId);
                  fd.set("note", other.note);
                  run(fd);
                }}
              >
                {other.label}
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" pending={pending}>
              Revise
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/** D-115. On a version a revision wrote: what it answered, and Undo. */
export function RevisedLine({ rfpId, responseItemId, fromVersion, what, undo }: { rfpId: string; responseItemId: string; fromVersion: number; what: string; undo: (rfp_id: string, response_item_id: string) => Promise<Result> }) {
  const land = useLand();
  const [pending, start] = useTransition();
  return (
    <span className="text-muted-foreground">
      Revised from version {fromVersion} for {what} ·{" "}
      <Button
        variant="link"
        size="xs"
        pending={pending}
        className={cn(LINK_INLINE, "h-auto px-0 text-[length:inherit] font-normal")}
        onClick={() =>
          start(async () => {
            const r = await undo(rfpId, responseItemId);
            if (r.ok) {
              toast(r.message);
              land();
            } else toast.error(r.message);
          })
        }
      >
        Undo
      </Button>
    </span>
  );
}
