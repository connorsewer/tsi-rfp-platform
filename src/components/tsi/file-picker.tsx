"use client";

import { Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatBytes } from "@/lib/ingest/upload-limits";
import { addPicked, pickedKey, pickedLine, removePicked } from "@/lib/ingest/picked-files";

const NO_SUBSCRIBE = () => () => {};

/**
 * Design audit B17: the one file control. A button in the app's own style, a line with what was
 * picked ("3 files, 4.2 MB"), and a row per file with its size and a remove. A second pick adds to
 * the first: the list is kept here and written back into the native input, which stays in the form
 * out of sight, so the form posts every picked file and a label's `htmlFor` still reaches it.
 *
 * `onFiles` hears the whole list after every pick or remove; `row` puts a host's own control on a
 * file's row (Package › Files' "Read for requirements").
 */
export function FilePicker({
  id,
  name,
  multiple = false,
  accept,
  required,
  invalid,
  describedBy,
  label = multiple ? "Choose files" : "Choose a file",
  onFiles,
  row,
  className,
}: {
  id: string;
  name: string;
  multiple?: boolean;
  accept?: string;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
  label?: string;
  onFiles?: (files: File[]) => void;
  /** A host's control on one file's row, keyed by `pickedKey(file)`. */
  row?: (file: File, key: string) => React.ReactNode;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [files, setFiles] = useState<File[]>([]);

  // A browser without DataTransfer can't be handed a list, so there each pick replaces the last.
  const canKeep = useSyncExternalStore(NO_SUBSCRIBE, () => typeof DataTransfer === "function", () => true);

  const keep = (next: File[]) => {
    // The input only ever holds what the browser picked last; write the whole list back so the form posts it.
    if (input.current && canKeep) {
      const transfer = new DataTransfer();
      for (const f of next) transfer.items.add(f);
      input.current.files = transfer.files;
    }
    setFiles(next);
    onFiles?.(next);
  };

  // A form reset (a dialog opened again) empties the list with the input.
  useEffect(() => {
    const form = input.current?.form;
    if (!form) return;
    const onReset = () => {
      setFiles([]);
      onFiles?.([]);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [onFiles]);

  // After a remove, focus stays in the list: the next row's remove, or the one before, or the control when it empties.
  const refocus = useRef<number | null>(null);
  useEffect(() => {
    const at = refocus.current;
    if (at === null) return;
    refocus.current = null;
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>("button[data-remove]");
    const next = buttons?.length ? buttons[Math.min(at, buttons.length - 1)] : null;
    (next ?? input.current)?.focus();
  }, [files]);

  const remove = (key: string, at: number) => {
    refocus.current = at;
    keep(removePicked(files, key));
  };

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex min-w-0 items-center gap-3">
        <input
          ref={input}
          id={id}
          name={name}
          type="file"
          multiple={multiple}
          accept={accept}
          required={required && files.length === 0}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="peer sr-only"
          onChange={(e) => {
            const pick = Array.from(e.currentTarget.files ?? []);
            keep(canKeep ? addPicked(files, pick, multiple) : pick);
          }}
        />
        {/* The button only opens the input; the input keeps the name, the files and the focus ring's target. */}
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={() => input.current?.click()}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "shrink-0 peer-focus-visible:focus-ring", invalid && "border-destructive")}
        >
          <Paperclip aria-hidden />
          {files.length > 0 && multiple && canKeep ? "Add more" : label}
        </button>
        <span className={cn("min-w-0 truncate text-table", files.length ? "text-foreground" : "text-muted-foreground")} aria-live="polite">
          {pickedLine(files)}
        </span>
      </div>
      {files.length > 0 && (
        <ul ref={list} aria-label="Picked files" className="flex flex-col divide-y divide-border rounded-sm border border-border">
          {files.map((f, i) => {
            const key = pickedKey(f);
            return (
              <li key={key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-1 pl-3">
                <span className="min-w-32 flex-1 truncate text-table" title={f.name}>
                  {f.name}
                </span>
                <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{formatBytes(f.size)}</span>
                {row?.(f, key)}
                {canKeep && (
                <Button type="button" variant="ghost" size="icon-xs" data-remove aria-label={`Remove ${f.name}`} onClick={() => remove(key, i)}>
                  <X aria-hidden />
                </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!canKeep && multiple && <p className="text-meta text-muted-foreground">Pick all the files at once: a second pick replaces the first.</p>}
    </div>
  );
}
