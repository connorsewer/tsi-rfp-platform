"use client";

import { MessageSquare, X } from "lucide-react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Textarea } from "@/components/ui/textarea";
import type { AskOpening } from "./open-ask";

/**
 * WO-ask step 1. The Ask tab's frame in the right dock, dark behind `ASK`: what the conversation
 * will start from (the page, a selection, the questions picked) and the composer. Turns arrive with
 * the rest of step 1; until then the composer sends nothing.
 */
export function AskPanel({ opening, onClose }: { opening: AskOpening | null; onClose: () => void }) {
  const picked = opening?.question_ids?.length ?? 0;
  return (
    <aside aria-label="Ask" className="flex h-full min-w-0 flex-col bg-surface">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <MessageSquare aria-hidden className="size-4 text-muted-foreground" />
        <h2 className="text-table font-semibold">Ask</h2>
        <KbdHint className="ml-auto">⌘J</KbdHint>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Ask"
          className="inline-grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
        >
          <X aria-hidden className="size-4" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p className="text-body text-muted-foreground">Ask reads the page you&rsquo;re on and answers from what&rsquo;s in the app.</p>
        {opening?.selection && <blockquote className="border-l-2 border-border pl-3 text-table text-pretty">{opening.selection}</blockquote>}
        {picked > 0 && <p className="text-meta text-muted-foreground">{picked === 1 ? "1 question picked" : `${picked} questions picked`}</p>}
      </div>
      <form className="shrink-0 border-t border-border p-3" onSubmit={(e) => e.preventDefault()}>
        <Textarea key={opening?.prompt ?? ""} aria-label="Your question" defaultValue={opening?.prompt ?? ""} rows={3} disabled />
        <p className="mt-1.5 text-meta text-tertiary">Ask answers here once it&rsquo;s switched on.</p>
      </form>
    </aside>
  );
}
