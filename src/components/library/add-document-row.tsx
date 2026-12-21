"use client";

import Link from "@/components/ui/link";
import { X } from "lucide-react";
import { useState } from "react";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { DatePicker } from "@/components/tsi/date-picker";
import { FormField } from "@/components/tsi/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SHELF_LABELS } from "@/lib/library/shelves";
import { personal, sameFileSaid, rowMissing, type UploadRow } from "@/lib/library/upload-rows";
import { DOC_TYPES, DOC_TYPE_LABELS, SHELF_FOR_TYPE, type DocType } from "@/lib/retrieve/import/document-classify";
import { cn } from "@/lib/utils";

/** Picker order: the kinds the team adds most, then the rest; "sme_list" is imported from Settings, not here. */
export const TYPE_OPTIONS = DOC_TYPES.filter((t) => t !== "sme_list").map((t) => ({ value: t, label: DOC_TYPE_LABELS[t] }));
const PERSON_OPTIONS = TYPE_OPTIONS.filter((o) => o.value === "resume" || o.value === "bio");
const ENTITY_OPTIONS = [
  { value: "TSI", label: "TSI" },
  { value: "TSI Canada", label: "TSI Canada" },
];

export const mb = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

type Set = <K extends keyof UploadRow>(k: K, v: UploadRow[K]) => void;

export function DocumentFields({ row, set, person, compact = false, tried = false }: { row: UploadRow; set: Set; person?: string; compact?: boolean; tried?: boolean }) {
  const [more, setMore] = useState(false);
  const needs = tried ? rowMissing(row) : null;
  const isPersonal = personal(row);
  const rest = (
    <>
      {!person && (
        <FormField label="Entity">
          <ChoiceSelect value={row.entity} onValueChange={(v) => set("entity", v === "TSI Canada" ? "TSI Canada" : "TSI")} options={ENTITY_OPTIONS} />
        </FormField>
      )}
      {!isPersonal && (
        <FormField label="Valid through" hint={row.read.valid_through && row.valid_through === row.read.valid_through ? "From the file name" : compact ? undefined : "Optional. After this date it reads as out of date."}>
          <DatePicker value={row.valid_through} onChange={(day) => set("valid_through", day)} className="w-full" />
        </FormField>
      )}
    </>
  );
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <FormField label="Name">
        <Input value={row.title} onChange={(e) => set("title", e.target.value)} autoComplete="off" aria-invalid={needs === "name" || undefined} />
      </FormField>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="What it is" hint={person || compact ? undefined : `Shelf: ${SHELF_LABELS[SHELF_FOR_TYPE[row.doc_type]]}`}>
          <ChoiceSelect value={row.doc_type} onValueChange={(v) => set("doc_type", v as DocType)} options={person ? PERSON_OPTIONS : TYPE_OPTIONS} />
        </FormField>
        {isPersonal && !person && (
          <FormField label="Person">
            <Input value={row.person} onChange={(e) => set("person", e.target.value)} autoComplete="off" placeholder="First and last name" aria-invalid={needs === "person" || undefined} />
          </FormField>
        )}
        {!compact && rest}
      </div>
      {compact && !person && (
        <>
          {more ? (
            <div className="grid gap-4 sm:grid-cols-2">{rest}</div>
          ) : (
            <Button type="button" size="sm" variant="ghost" className="justify-self-start" onClick={() => setMore(true)}>
              More
            </Button>
          )}
        </>
      )}
    </div>
  );
}

const STATE_WORDS: Partial<Record<UploadRow["state"], string>> = { adding: "Adding…" };

export function DocumentRow({ row, same, set, remove, busy, tried }: { row: UploadRow; same: string | undefined; set: Set; remove: () => void; busy: boolean; tried: boolean }) {
  const done = row.state === "added" || row.state === "already";
  const line = same !== undefined && !done ? sameFileSaid(same) : (STATE_WORDS[row.state] ?? row.said);
  return (
    <li className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-b border-border py-3 last:border-b-0">
      <div className="flex items-center justify-between gap-3 text-table">
        <span className="min-w-0 truncate" title={row.file.name}>
          {row.file.name} <span className="text-tertiary tabular-nums">· {mb(row.file.size)}</span>
        </span>
        {!done && (
          <Button type="button" size="icon-sm" variant="ghost" onClick={remove} disabled={busy} aria-label={`Remove ${row.file.name}`}>
            <X aria-hidden />
          </Button>
        )}
      </div>
      {!done && !row.refused && same === undefined && (
        // The press sends what the rows held when it was pressed, so nothing changes while it runs.
        <fieldset disabled={busy} className="contents">
          <DocumentFields row={row} set={set} compact tried={tried} />
        </fieldset>
      )}
      {line && (
        <p role={row.state === "failed" ? "alert" : undefined} className={cn("text-meta text-pretty", row.state === "failed" ? "text-destructive" : "text-muted-foreground")}>
          {line}
          {row.id && done && (
            <>
              {" "}
              <Link href={`/content/${row.id}`} className="underline underline-offset-2 focus-visible:focus-ring">
                Open
              </Link>
            </>
          )}
        </p>
      )}
    </li>
  );
}
