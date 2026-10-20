import type { ReactNode } from "react";
import { splitMarks } from "@/lib/text/search-words";

/** The searched-for words marked in a run of an answer's text (lib/text/search-words.ts). */
export function markSearch(text: string, pattern: RegExp | null, key = "s"): ReactNode[] {
  return splitMarks(text, pattern).map((part, i) =>
    i % 2 ? (
      <mark key={`${key}-${i}`} data-search-mark="" className="rounded-[2px] bg-selection text-inherit">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
