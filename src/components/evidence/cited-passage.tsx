"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import type { Leaf } from "@/components/tsi/rich-text";

/**
 * The passage a citation pill stands for, handed from the
 * pill to the evidence panel when it opens that source, so the panel marks the same words.
 * The panel subscribes, so a passage handed over after it opened (a reload on `?ev=`) still marks.
 */
const wanted = new Map<string, string>();
const listeners = new Set<() => void>();
export const citePassage = (content_item_id: string, passage: string | undefined) => {
  if ((passage ?? undefined) === wanted.get(content_item_id)) return;
  if (passage) wanted.set(content_item_id, passage);
  else wanted.delete(content_item_id);
  for (const l of listeners) l();
};
export const citedPassageFor = (content_item_id: string) => wanted.get(content_item_id);
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export function useCitedPassage(content_item_id: string): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => wanted.get(content_item_id),
    () => undefined,
  );
}

/** List markers and spacing go, so the passage (plain text with "- " and "1. " kept) compares with the words a list item or a bold run shows. */
const flat = (s: string) =>
  s
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

/** The shortest piece marked on its own, at a run's edge beside a bold or italic span: shorter ones ("TSI", "and") turn up everywhere. */
const EDGE_MIN = 4;
/** The shortest sentence marked inside a run. */
const SENTENCE_MIN = 12;

const mark = (words: string, key: string) => (
  <mark key={key} data-cited-passage="" className="rounded-[2px] bg-selection text-inherit">
    {words}
  </mark>
);

/**
 * A leaf that marks the passage where it appears in the source's words. The page renders one
 * leaf per run (each bold or italic span, each list item), so the run is cut at sentence ends and
 * each sentence found whole in the passage is marked; a run's first or last piece may be short,
 * since a bold span can split a sentence. A sentence the passage only has part of (its window ends
 * mid-sentence) marks that part.
 */
export function passageLeaf(passage: string | undefined): Leaf | undefined {
  if (!passage) return undefined;
  const whole = flat(passage.replace(/…$/, ""));
  if (!whole) return undefined;
  const pieces = passage
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => flat(s).replace(/…$/, ""))
    .filter((s) => s.length >= SENTENCE_MIN);
  return (words, key) => {
    const parts = words.split(/(?<=[.!?])(\s+)/);
    const out: ReactNode[] = [];
    let n = 0;
    parts.forEach((part, i) => {
      if (i % 2 === 1 || !part.trim()) return void out.push(part);
      const edge = i === 0 || i === parts.length - 1;
      const text = flat(part);
      if (whole.includes(text) && text.length >= (edge ? EDGE_MIN : SENTENCE_MIN)) {
        const lead = part.match(/^\s*/)?.[0] ?? "";
        const tail = part.match(/\s*$/)?.[0] ?? "";
        out.push(lead, mark(part.slice(lead.length, part.length - tail.length), `${key}-${n++}`), tail);
        return;
      }
      const found = pieces.find((p) => part.includes(p));
      if (!found) return void out.push(part);
      // A passage window can cut a word ("OTP-base" of "OTP-based"): the mark keeps to whole words.
      let at = part.indexOf(found);
      let end = at + found.length;
      if (/\w/.test(part[end] ?? "")) end = part.lastIndexOf(" ", end);
      if (at > 0 && /\w/.test(part[at - 1])) at = part.indexOf(" ", at) + 1 || end;
      if (end - at < SENTENCE_MIN) return void out.push(part);
      out.push(part.slice(0, at), mark(part.slice(at, end), `${key}-${n++}`), part.slice(end));
    });
    return out;
  };
}

/** Brings the first marked passage into view when the source opens. */
export function useScrollToPassage(dep: string | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!dep) return;
    ref.current?.querySelector("mark[data-cited-passage]")?.scrollIntoView({ block: "center" });
  }, [dep]);
  return ref;
}
