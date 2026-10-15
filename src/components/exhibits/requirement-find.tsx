"use client";

import { Search } from "lucide-react";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface QuestionOption {
  requirement_id: string;
  label: string;
  text: string;
}

/**
 * D-222: the one requirement finder, shared by the exhibit's preview and Upload files. It lists nothing until
 * a person types a label or words, then the first matches; Enter or a click picks one.
 */
export function RequirementFind({ questions, exclude = [], onPick, autoFocus }: { questions: readonly QuestionOption[]; exclude?: readonly string[]; onPick: (q: QuestionOption) => void; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const id = useId();
  const needle = q.trim().toLowerCase();
  const hits = needle ? questions.filter((r) => !exclude.includes(r.requirement_id) && `${r.label} ${r.text}`.toLowerCase().includes(needle)).slice(0, 6) : [];
  const at = Math.min(active, Math.max(0, hits.length - 1));
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label className="relative">
        <span className="sr-only">Find a requirement</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={`${id}-hits`}
          aria-activedescendant={hits[at] ? `${id}-${hits[at].requirement_id}` : undefined}
          autoFocus={autoFocus}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") setActive((a) => Math.min(a + 1, hits.length - 1));
            else if (e.key === "ArrowUp") setActive((a) => Math.max(a - 1, 0));
            else if (e.key === "Enter" && hits[at]) onPick(hits[at]);
            else return;
            e.preventDefault();
          }}
          placeholder="Find by label or words"
          className="pl-7"
        />
      </label>
      {hits.length > 0 && (
        <ul id={`${id}-hits`} role="listbox" aria-label="Requirements" className="flex flex-col divide-y divide-divider rounded-sm border border-border">
          {hits.map((r, i) => (
            <li
              key={r.requirement_id}
              id={`${id}-${r.requirement_id}`}
              role="option"
              aria-selected={i === at}
              onMouseEnter={() => setActive(i)}
              onClick={() => onPick(r)}
              className={cn("grid w-full cursor-pointer grid-cols-[52px_1fr] gap-2 px-2.5 py-2 text-left text-table", i === at && "bg-surface-hover")}
            >
              <span className="font-medium tabular-nums">{r.label}</span>
              <span className="min-w-0 truncate text-muted-foreground">{r.text}</span>
            </li>
          ))}
        </ul>
      )}
      {needle && hits.length === 0 && <p className="text-meta text-muted-foreground">No requirement matches.</p>}
    </div>
  );
}
