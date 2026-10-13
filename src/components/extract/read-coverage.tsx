"use client";

import type { FileReadView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";

/**
 * Parsing step 2. One line under the requirement counts, shown only while the latest read of a file
 * didn't account for every passage: which file, how much of it, and the passages still unread, so a
 * passage is never missing from the list without anyone knowing. Nothing shows when every file was
 * read whole. Neutral, not a verdict hue: an unfinished read is the work's state, not a judgment of the RFP.
 * Passages a read called page furniture are named too, folded and muted, so none leaves the list unseen.
 */
export function ReadCoverage({ reads, canReread }: { reads: FileReadView[]; canReread: boolean }) {
  const short = reads.filter((r) => !r.complete);
  // Passages the read called page furniture are left off the list, so they are named here, folded (overnight review, #576).
  const furnished = reads.filter((r) => r.furniture.length > 0);
  if (!short.length && !furnished.length) return null;
  return (
    <div className="mt-1 flex flex-col gap-1 text-meta">
      {short.length > 0 && (
        <div role="status" className="flex flex-col gap-1 text-attention">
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
      )}
      {furnished.map((r) => (
        <details key={`furniture-${r.name}`} className="group text-muted-foreground">
          <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring">
            <span className="font-semibold">{r.name}</span>: {count(r.furniture.length + r.more_furniture, "passage")} read as page furniture, not listed.
          </summary>
          <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-0.5">
            {r.furniture.map((p, i) => (
              <li key={i}>
                <span className="text-tertiary">{p.where}:</span> {p.text}
              </li>
            ))}
            {r.more_furniture > 0 && <li className="text-tertiary">and {r.more_furniture.toLocaleString()} more</li>}
          </ul>
        </details>
      ))}
    </div>
  );
}
