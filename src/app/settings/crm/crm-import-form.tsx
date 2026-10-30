"use client";

import { countLocale } from "@/lib/format/count";
import { FileUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { previewCrmImport, runCrmImport, type CrmImportPreview } from "./actions";
import { FormError } from "@/components/tsi/form-error";

/**
 * Pick the export, read what it would do, then Import. The file stays in the browser between
 * the two steps and is sent again for the import, so nothing is kept on the server until then.
 */
export function CrmImportForm() {
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<CrmImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, startRead] = useTransition();
  const [importing, startImport] = useTransition();

  const form = (f: File) => {
    const fd = new FormData();
    fd.set("file", f);
    return fd;
  };

  const pick = (f: File) => {
    setError(null);
    setPreview(null);
    setFile(f);
    startRead(async () => {
      const r = await previewCrmImport(form(f));
      if (input.current) input.current.value = "";
      if (!r.ok) return setError(r.message);
      setPreview(r.preview);
    });
  };

  const run = () => {
    if (!file) return;
    startImport(async () => {
      const r = await runCrmImport(form(file));
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setPreview(null);
      setFile(null);
      router.refresh();
    });
  };

  const writes = preview ? preview.counts.new + preview.counts.update : 0;

  return (
    <div className="flex flex-col gap-4">
      <input
        ref={input}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) pick(f);
        }}
      />
      {!preview && (
        <span className="inline-flex flex-wrap items-center gap-3">
          <Button type="button" pending={reading} onClick={() => input.current?.click()}>
            {!reading && <FileUp aria-hidden className="size-3.5" />}
            Choose the CRM export
          </Button>
        </span>
      )}
      {error && (
        <FormError className="max-w-md">
          {error}
        </FormError>
      )}

      {preview && (
        <div className="flex flex-col gap-5" aria-live="polite">
          <p className="text-table text-pretty">
            <span className="font-semibold">{file?.name}</span>: {countLocale(preview.counts.new, "record")} to add
            {preview.counts.update > 0 && `, ${preview.counts.update} to update`}
            {preview.counts.unchanged > 0 && `, ${preview.counts.unchanged} unchanged`}
            {preview.counts.skip > 0 && `, ${preview.counts.skip} skipped`}. Nothing is written until you import.
          </p>

          <PlanView preview={preview} />

          <span className="inline-flex flex-wrap items-center gap-3">
            {/* With nothing to write there is no act, only the line. */}
            {writes === 0 ? (
              <span className="text-table text-muted-foreground">Nothing to import.</span>
            ) : (
              <Button type="button" pending={importing} onClick={run}>
                Import {countLocale(writes, "record")}
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={importing} onClick={() => input.current?.click()}>
              Choose another file
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}

/** What a plan will do, beside its button: stages, new people, the exceptions and the columns. Shared by the file import and the CRM sync (D-136). */
export function PlanView({
  preview,
  addAgain,
  adding,
}: {
  preview: CrmImportPreview;
  /** D-346: the CRM sync offers to let a record whose RFP was deleted here come in again. The file import does not. */
  addAgain?: (record_id: string) => void;
  /** The record whose Add it again is on its way. */
  adding?: string | null;
}) {
  const exceptions = preview.rows.filter((r) => r.action === "skip" || (r.action === "update" && r.note));
  return (
    <>
      {preview.by_stage.length > 0 && (
        <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-6 text-table">
          {preview.by_stage.map((s) => (
            <div key={s.stage} className="contents">
              <dt className="border-b border-border py-1.5 text-muted-foreground">{s.stage}</dt>
              <dd className="border-b border-border py-1.5 text-right tabular-nums">{s.count}</dd>
            </div>
          ))}
        </dl>
      )}

      {preview.new_people.length > 0 && (
        <p className="text-meta text-pretty text-muted-foreground">
          Added to People so leads and analysts show by name: {preview.new_people.join(", ")}.
        </p>
      )}

      {exceptions.length > 0 && (
        <div className="overflow-x-auto">
          <Table stack aria-label="Records skipped or matched to RFPs already in the app">
            <TableHeader>
              <TableRow>
                <TableHead>CRM record</TableHead>
                <TableHead>What happens</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {exceptions.map((r) => (
                <TableRow key={`${r.line}-${r.record_id}`}>
                  <TableCell stack="lead" className="max-w-72 max-sm:max-w-none">
                    <span className="block truncate">{r.name}</span>
                    <span className="block text-meta text-muted-foreground">{[r.crm_number, r.crm_status].filter(Boolean).join(" · ")}</span>
                  </TableCell>
                  <TableCell stack="body" className="text-pretty">
                    {r.action === "skip" ? `Skipped. ${r.note}` : r.note}
                    {addAgain && r.deleted_here && (
                      <span className="mt-1.5 block">
                        <Button type="button" variant="outline" size="sm" pending={adding === r.record_id} onClick={() => addAgain(r.record_id)}>
                          Add it again
                        </Button>
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {(preview.missing_columns.length > 0 || preview.kept_columns.length > 0) && (
        <details className="text-meta text-muted-foreground">
          <summary className="cursor-pointer rounded-xs outline-none focus-visible:focus-ring">Columns</summary>
          <p className="mt-2 text-pretty">Read into the app: {preview.mapped_columns.join(", ")}.</p>
          {preview.kept_columns.length > 0 && <p className="mt-1 text-pretty">Kept with the CRM record only: {preview.kept_columns.join(", ")}.</p>}
          {preview.missing_columns.length > 0 && <p className="mt-1 text-pretty">Not in this export: {preview.missing_columns.join(", ")}.</p>}
        </details>
      )}
    </>
  );
}
