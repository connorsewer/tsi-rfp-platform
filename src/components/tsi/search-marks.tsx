import type { ReactNode } from "react";
import { splitMarks } from "@/lib/text/search-words";

/**
 * The searched-for words marked in a run of an answer's text (lib/text/search-words.ts). The wash
 * alone is faint on the dark page (1.04:1), so an activity edge underlines it (4.5:1 there, 10.6:1 light).
 */
export function markSearch(text: string, pattern: RegExp | null, key = "s"): ReactNode[] {
  return splitMarks(text, pattern).map((part, i) =>
    i % 2 ? (
      <mark key={`${key}-${i}`} data-search-mark="" className="rounded-[2px] bg-selection text-inherit shadow-[inset_0_-1px_0_var(--activity)]">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
