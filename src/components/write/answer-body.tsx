"use client";

import { useQueryState } from "nuqs";
import { useEffect, useMemo, useRef } from "react";
import { RichBlocks, type Leaf } from "@/components/tsi/rich-text";
import { cn } from "@/lib/utils";
import { citationOrder, citedIds, mapCitationMarkers, markPhrases, type CitationTarget, type MarkTone } from "./citations";

export const itemRef = (contentItemId: string, responseItemId: string) => `item:${contentItemId}:${responseItemId}`;

/** A citation pill: the source's rank in the frozen set. Opens it in the evidence panel. */
export function CitationRef({ target, responseItemId, className }: { target: CitationTarget; responseItemId: string; className?: string }) {
  const [ev, setEv] = useQueryState("ev");
  const ref = itemRef(target.content_item_id, responseItemId);
  const active = ev === ref;
  const name = target.rank !== null ? `Source ${target.rank}` : "A source outside the frozen set";
  return (
    <button
      type="button"
      onClick={() => void setEv(ref)}
      aria-label={`${name}. Open in the evidence panel`}
      aria-pressed={active}
      className={cn(
        "mx-px inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-xs border px-1 align-middle font-sans text-label-xs leading-none font-medium tabular-nums",
        "border-border-strong bg-surface text-muted-foreground hover:border-link hover:text-link focus-visible:focus-ring",
        target.rank === null && "text-tertiary italic",
        active && "border-link bg-selection text-link",
        className,
      )}
    >
      {target.rank ?? "source"}
    </button>
  );
}

const MARK_CLASS: Record<MarkTone, string> = {
  contradicts: "underline decoration-gov-contradicts decoration-wavy decoration-1 underline-offset-4",
  blocked: "bg-gov-contradicts-bg shadow-[inset_0_-2px_0_var(--gov-blocked)]",
  unbacked: "underline decoration-gov-unverified decoration-dashed decoration-1 underline-offset-4",
};

export interface BodyProps {
  text: string;
  responseItemId: string;
  sourceSet: Array<{ content_item_id: string; rank: number }> | null;
  flagged: Array<{ phrase: string; tone: MarkTone; detail?: string }>;
}

/**
 * The answer as it will ship, in reading width. Markers become rank pills; flagged
 * phrases carry a mark when the claim appears verbatim. Opens the first cited source
 * in the evidence panel when nothing is open yet, and owns 1 to 9.
 */
export function AnswerBody({ text, responseItemId, sourceSet, flagged }: BodyProps) {
  const [ev, setEv] = useQueryState("ev");
  const order = useMemo(() => citationOrder(mapCitationMarkers(text, sourceSet)), [text, sourceSet]);
  const opened = useRef<string | null>(null);

  // Evidence panel open by default on this page when it docks: the first cited source, once per answer.
  useEffect(() => {
    if (opened.current === responseItemId) return;
    opened.current = responseItemId;
    // Below 1280 px the panel overlays the page, so it waits for a citation click (design audit UI-03).
    if (!window.matchMedia("(min-width: 1280px)").matches) return;
    const first = order.find((t) => t.rank !== null) ?? order[0] ?? (citedIds(text)[0] ? { content_item_id: citedIds(text)[0] } : null);
    if (!ev || (ev.startsWith("item:") && !ev.endsWith(`:${responseItemId}`))) {
      if (first) void setEv(itemRef(first.content_item_id, responseItemId), { history: "replace" });
    }
  }, [responseItemId, order, text, ev, setEv]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!/^[1-9]$/.test(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.closest("[role=dialog]"))) return;
      const n = Number(e.key);
      const hit = order.find((o) => o.rank === n) ?? order[n - 1];
      if (hit) {
        e.preventDefault();
        void setEv(itemRef(hit.content_item_id, responseItemId));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, responseItemId, setEv]);

  // D-060: bold, italic and lists read as formatting; markers and flagged phrases inside each run of words.
  const leaf: Leaf = (words, key) =>
    mapCitationMarkers(words, sourceSet).map((s, j) =>
      s.kind === "text" ? (
        markPhrases(s.text, flagged).map((piece, k) =>
          piece.mark ? (
            <mark key={`${key}-${j}-${k}`} title={piece.detail} className={cn("bg-transparent text-inherit", MARK_CLASS[piece.mark])}>
              {piece.text}
            </mark>
          ) : (
            <span key={`${key}-${j}-${k}`}>{piece.text}</span>
          ),
        )
      ) : (
        <span key={`${key}-${j}`} className="whitespace-nowrap">
          {s.targets.map((t) => (
            <CitationRef key={t.content_item_id} target={t} responseItemId={responseItemId} />
          ))}
        </span>
      ),
    );

  return (
    <div className="reading flex flex-col gap-4 text-reading text-pretty">
      <RichBlocks text={text} leaf={leaf} blockClassName="" />
    </div>
  );
}

/** Opens any evidence ref (a registry fact, a run) in the panel. */
export function EvButton({ ev: target, children, className }: { ev: string; children: React.ReactNode; className?: string }) {
  const [ev, setEv] = useQueryState("ev");
  return (
    <button
      type="button"
      onClick={() => void setEv(target)}
      aria-pressed={ev === target}
      className={cn("text-link underline decoration-link/40 underline-offset-2 hover:decoration-link focus-visible:focus-ring", className)}
    >
      {children}
    </button>
  );
}
