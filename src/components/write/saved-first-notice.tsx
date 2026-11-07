"use client";

import { useId, useMemo, useState } from "react";
import { Diff } from "@/components/export/changes-review";
import { useZone } from "@/components/shell/zone";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { momentWords } from "@/lib/format/date";
import { savedFirstParts } from "@/lib/write/saved-first-parts";

/** D-430: the newer version someone saved while this person was editing, as the page knows it. */
export interface SavedFirstShown {
  version: number;
  response_item_id: string;
  by: string;
  drafted: boolean;
  at: string;
  words: string;
}

/**
 * D-430. Someone saved this answer while the person was editing it. Their words stay in the editor, unsaved; this
 * says who saved which version and when, and what that version changed against the one the person opened. The bar's
 * Save becomes "Save as version N", and Cancel asks before it drops the words. One notice on Draft › Answers, writing
 * an answer where none existed, and Draft › Document, in the look and words of Draft › Changes' "moved on".
 */
export function SavedFirstNotice({ first, opened, writing = false }: { first: SavedFirstShown; opened: string; writing?: boolean }) {
  const zone = useZone();
  const id = useId();
  const [open, setOpen] = useState(false);
  const parts = useMemo(() => savedFirstParts(opened, first.words), [opened, first.words]);
  const next = first.version + 1;
  return (
    <div role="status" aria-live="polite" data-saved-first className="flex flex-col gap-1 rounded-sm border border-gov-unverified-border bg-gov-unverified-bg px-3 py-2 text-table text-pretty">
      <p className="font-semibold">
        {first.by} {first.drafted ? "drafted" : "saved"} version {first.version} on {momentWords(first.at, zone)}, while you were {writing ? "writing" : "editing"}.
      </p>
      <p className="text-muted-foreground">
        Your words below are not saved yet. Version {next} will hold your words only. Version {first.version} stays in the history.
      </p>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className={cn(LINK_ALONE, "w-fit text-left")}
      >
        {open ? "Hide" : "Show"} what changed in version {first.version}
      </button>
      {/* A long answer scrolls inside the box, so the editor stays near (D-430). */}
      <div id={id} hidden={!open} tabIndex={0} role="region" aria-label={`What changed in version ${first.version}`} className="mt-1 max-h-60 overflow-y-auto rounded-xs outline-none focus-visible:focus-ring">
        <Diff parts={parts} underlineAdded />
      </div>
    </div>
  );
}
