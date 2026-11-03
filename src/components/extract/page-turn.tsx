"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** The page a typed number asks for, kept between 1 and the last page; null when it is not a number. */
export function pageFrom(typed: string, pages: number | null): number | null {
  const n = Number.parseInt(typed.replace(/\D/g, ""), 10);
  if (!Number.isFinite(n)) return null;
  return Math.max(1, pages ? Math.min(pages, n) : n);
}

/**
 * D-367: a PDF's page bar. Previous and next, and the page number in a box: type a number and press Enter
 * to go to that page (Joana, 2 Nov), or leave the box. Shown as "3 / 40". A number past the last page goes to
 * the last page; an empty box puts the current page back. On a touch screen each control is 44 px.
 */
export function PageTurn({ page, pages, onPage }: { page: number; pages: number | null; onPage: (n: number) => void }) {
  // What the person is typing; null shows the current page.
  const [typed, setTyped] = useState<string | null>(null);
  const digits = String(pages ?? page).length;
  // Enter, or leaving the box (a tap on the page, on a phone), goes to the typed page. No number puts the current page back.
  const go = () => {
    const n = typed === null ? null : pageFrom(typed, pages);
    setTyped(null);
    if (n !== null && n !== page) onPage(n);
  };
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <span className="mr-1 flex items-center gap-1 text-meta text-muted-foreground tabular-nums">
        <Input
          type="text"
          inputMode="numeric"
          enterKeyHint="go"
          autoComplete="off"
          aria-label={pages ? `Page, 1 to ${pages}` : "Page"}
          value={typed ?? String(page)}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setTyped(e.currentTarget.value.replace(/\D/g, ""))}
          onBlur={go}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            go();
          }}
          style={{ width: `calc(${digits + 1}ch + 1.25rem)` }}
          className="h-7 px-1.5 text-center text-meta tabular-nums pointer-coarse:h-11"
        />
        {pages ? <span aria-hidden>/ {pages}</span> : null}
      </span>
      <Button type="button" size="icon-sm" variant="ghost" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <ChevronLeft aria-hidden />
      </Button>
      <Button type="button" size="icon-sm" variant="ghost" aria-label="Next page" disabled={!!pages && page >= pages} onClick={() => onPage(page + 1)}>
        <ChevronRight aria-hidden />
      </Button>
    </span>
  );
}
