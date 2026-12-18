"use client";

import { cn } from "@/lib/utils";

/** The "@" and "/" list. Focus stays in the field (aria-activedescendant), so nothing here takes focus or a tab stop. */
export function ComposerMenu({
  id,
  label,
  rows,
  active,
  empty,
  onPick,
  onActive,
}: {
  id: string;
  label: string;
  rows: Array<{ key: string; words: string; detail?: string }>;
  active: number;
  empty: string;
  onPick: (i: number) => void;
  onActive: (i: number) => void;
}) {
  return (
    <div className="absolute inset-x-0 bottom-full z-10 mb-1.5 animate-in fade-in-0 duration-(--dur-1) ease-out-ui">
      {rows.length ? (
        <ul id={id} role="listbox" aria-label={label} className="flex max-h-60 flex-col overflow-y-auto rounded-md bg-popover p-1 text-popover-foreground shadow-overlay ring-1 ring-border">
          {rows.map((r, i) => (
            <li
              key={r.key}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              // A press picks without taking focus from the field.
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => onPick(i)}
              onPointerMove={() => i !== active && onActive(i)}
              className={cn("flex cursor-default items-baseline gap-2 rounded-sm px-2 py-1 text-table", i === active && "bg-surface-hover")}
            >
              <span className="min-w-0 truncate">{r.words}</span>
              {r.detail && <span className="min-w-0 shrink truncate text-meta text-tertiary">{r.detail}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p id={id} className="rounded-md bg-popover px-3 py-2 text-meta text-tertiary shadow-overlay ring-1 ring-border">
          {empty}
        </p>
      )}
    </div>
  );
}
