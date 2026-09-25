"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { Leaf } from "@/components/tsi/rich-text";

/**
 * Gaps review small fix (citation hover). The passage a citation pill stands for, handed from the
 * pill to the evidence panel when it opens that source, so the panel marks the same words.
 */
const wanted = new Map<string, string>();
export const citePassage = (content_item_id: string, passage: string | undefined) => (passage ? wanted.set(content_item_id, passage) : wanted.delete(content_item_id));
export const citedPassageFor = (content_item_id: string) => wanted.get(content_item_id);

/** A leaf that marks each sentence of the passage where it appears in the source's words. */
export function passageLeaf(passage: string | undefined): Leaf | undefined {
  if (!passage) return undefined;
  const pieces = passage
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim().replace(/…$/, ""))
    .filter((s) => s.length >= 12);
  if (!pieces.length) return undefined;
  return (words, key) => {
    const out: ReactNode[] = [];
    let rest = words;
    let n = 0;
    for (;;) {
      const hits = pieces.map((p) => ({ p, at: rest.indexOf(p) })).filter((h) => h.at >= 0);
      if (!hits.length) break;
      const { p, at } = hits.reduce((a, b) => (b.at < a.at ? b : a));
      if (at > 0) out.push(rest.slice(0, at));
      out.push(
        <mark key={`${key}-${n++}`} data-cited-passage="" className="rounded-[2px] bg-selection text-inherit">
          {p}
        </mark>,
      );
      rest = rest.slice(at + p.length);
    }
    out.push(rest);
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
