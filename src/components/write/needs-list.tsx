"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "@/components/ui/link";
import { useKeys } from "@/components/shell/keymap";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { cn } from "@/lib/utils";
import { needsWord, type AnswerMark } from "@/lib/write/answer-mark";
import type { DocumentSection } from "@/lib/write/document";

const ROWS_SHOWN = 15;

/** J and K walk Needs you on the page layer; the open card's acts bar owns A and E. */
export function NeedsKeys({ enabled, step }: { enabled: boolean; step: (by: 1 | -1) => void }) {
  useKeys(
    [
      { keys: "j", moves: true, label: "Next answer that needs you", enabled, run: () => step(1) },
      { keys: "k", moves: true, label: "Previous answer that needs you", enabled, run: () => step(-1) },
    ],
    { group: "Draft" },
  );
  return null;
}

/** D-658: the open answer's card, then the rest one line each. Nothing here is a record: Skip and the order are the page's. */
export function NeedsList({
  sections,
  order,
  focusId,
  focus,
  markOf,
  running,
  canWrite,
  hrefOf,
}: {
  sections: DocumentSection[];
  order: string[];
  focusId: string | null;
  focus: React.ReactNode;
  markOf: (id: string) => AnswerMark | undefined;
  running: boolean;
  canWrite: boolean;
  hrefOf: (requirement_id: string) => string;
}) {
  const [more, setMore] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const opened = useRef(focusId);
  useEffect(() => {
    if (!focusId || focusId === opened.current) return;
    opened.current = focusId;
    const card = list.current?.querySelector<HTMLElement>("[data-open-answer]");
    const page = card?.closest("main");
    if (!card || !page) return;
    card.focus({ preventScroll: true });
    const [at, view] = [card.getBoundingClientRect(), page.getBoundingClientRect()];
    if (at.top < view.top || at.bottom > view.bottom) card.scrollIntoView({ block: "start" });
  }, [focusId]);
  const byId = useMemo(() => new Map(sections.flatMap((s) => s.blocks).flatMap((b) => (b.kind === "answer" ? [[b.requirement_id, b] as const] : []))), [sections]);
  if (!order.length && !focus) return <p className="text-body text-muted-foreground">Nothing here yet.</p>;
  const rest = order.filter((id) => id !== focusId);
  const shown = more ? rest : rest.slice(0, ROWS_SHOWN);
  const m = focusId ? markOf(focusId) : undefined;
  const acts = canWrite && !!focusId && !!byId.get(focusId)?.item && m !== "proposed_change";
  const place = (id: string) => order.indexOf(id) + 1;
  return (
    <div ref={list} className="flex min-w-0 max-w-[820px] flex-col gap-3">
      {focus}
      {shown.length > 0 && (
        <ol aria-label="Other answers that need you" className="flex flex-col gap-2">
          {shown.map((id) => {
            const a = byId.get(id);
            if (!a) return null;
            const word = needsWord(markOf(id), running);
            return (
              <li key={id}>
                <Link href={hrefOf(id)} scroll={false} className="flex min-h-11 items-center gap-3 rounded-md border border-border px-4 py-2 text-table hover:bg-surface-hover focus-visible:focus-ring">
                  <span className="min-w-[2ch] shrink-0 text-right text-meta text-tertiary tabular-nums">{place(id)}</span>
                  <span className="line-clamp-2 min-w-0 flex-1 text-pretty">
                    <span className="font-mono text-meta text-tertiary">{a.label}</span> {a.question}
                  </span>
                  {word && <span className="shrink-0 text-meta text-secondary-text">{word}</span>}
                </Link>
              </li>
            );
          })}
        </ol>
      )}
      {!more && rest.length > ROWS_SHOWN && (
        <button type="button" className={cn(LINK_ALONE, "self-start pointer-coarse:min-h-11")} onClick={() => setMore(true)}>
          Show {(rest.length - ROWS_SHOWN).toLocaleString()} more
        </button>
      )}
      <p className="text-meta text-tertiary pointer-coarse:hidden">
        Keys: J next · K back{acts && m !== "approved" && " · A approve"}{acts && " · E edit"}.
      </p>
    </div>
  );
}
