"use client";

import type { FileReadView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";

/**
 * Parsing step 2. One line under the requirement counts, shown only while the latest read of a file
 * didn't account for every passage: which file, how much of it, and the passages still unread, so a
 * passage is never missing from the list without anyone knowing. Nothing shows when every file was
 * read whole. Neutral, not a verdict hue: an unfinished read is the work's state, not a judgment of the RFP.
 */
export function ReadCoverage({ reads, canReread }: { reads: FileReadView[]; canReread: boolean }) {
  const short = reads.filter((r) => !r.complete);
  if (!short.length) return null;
  return (
    <div role="status" className="mt-1 flex flex-col gap-1 text-meta text-attention">
      {short.map((r) => {
        const unread = r.passages - r.accounted;
        const parts = [
          r.message ? r.message : unread ? `${r.accounted.toLocaleString()} of ${count(r.passages, "passage")} read; ${unread.toLocaleString()} not read yet` : null,
          r.read_once ? `${count(r.read_once, "row")} read once, not checked by the second read` : null,
        ].filter(Boolean);
        return (
          <details key={r.name} className="group">
            <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring">
              <span className="font-semibold">{r.name}</span> wasn&rsquo;t read whole: {parts.join("; ")}.{canReread ? " Read the RFP again to finish." : ""}
            </summary>
            {r.unaccounted.length > 0 && (
              <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-0.5 text-muted-foreground">
                {r.unaccounted.map((p, i) => (
                  <li key={i}>
                    <span className="text-tertiary">{p.where}:</span> {p.text}
                  </li>
                ))}
                {r.more_unread > 0 && <li className="text-tertiary">and {r.more_unread.toLocaleString()} more</li>}
              </ul>
            )}
          </details>
        );
      })}
    </div>
  );
}
