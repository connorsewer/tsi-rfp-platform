"use client";

import { countLocale } from "@/lib/format/count";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { checkCrmConnection, previewCrmSync, runCrmSync, type CrmImportPreview } from "./actions";
import { PlanView } from "./crm-import-form";

/**
 * D-136. Read the CRM and see what syncing would do, then Sync. The same preview as the file
 * import, so the first live sync is a person's choice after seeing it. Test connection signs in
 * and reads no records.
 */
export function CrmSyncForm({ started }: { started: boolean }) {
  const router = useRouter();
  const [preview, setPreview] = useState<CrmImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [checking, startCheck] = useTransition();
  const [reading, startRead] = useTransition();
  const [syncing, startSync] = useTransition();

  const check = () => {
    setError(null);
    setNote(null);
    startCheck(async () => {
      const r = await checkCrmConnection();
      if (!r.ok) return setError(r.message);
      setNote(r.message);
    });
  };

  const read = () => {
    setError(null);
    setNote(null);
    setPreview(null);
    startRead(async () => {
      const r = await previewCrmSync();
      if (!r.ok) return setError(r.message);
      setPreview(r.preview);
    });
  };

  const sync = () => {
    startSync(async () => {
      const r = await runCrmSync();
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setPreview(null);
      router.refresh();
    });
  };

  const writes = preview ? preview.counts.new + preview.counts.update : 0;
  const read_count = preview ? preview.rows.length : 0;

  return (
    <div className="flex flex-col gap-4">
      {!preview && (
        <span className="inline-flex flex-wrap items-center gap-3">
          <Button type="button" pending={reading} onClick={read}>
            {started ? "Sync now" : "Read the CRM"}
          </Button>
          <Button type="button" variant="ghost" pending={checking} onClick={check}>
            Test connection
          </Button>
        </span>
      )}
      {note && (
        <p role="status" className="max-w-md text-table text-pretty">
          {note}
        </p>
      )}
      {error && (
        <p role="alert" className="max-w-md text-table text-pretty text-gov-contradicts">
          {error}
        </p>
      )}

      {preview && (
        <div className="flex flex-col gap-5" aria-live="polite">
          <p className="text-table text-pretty">
            {countLocale(read_count, "record")} read from the CRM: {preview.counts.new} to add
            {preview.counts.update > 0 && `, ${preview.counts.update} to update`}
            {preview.counts.unchanged > 0 && `, ${preview.counts.unchanged} unchanged`}
            {preview.counts.skip > 0 && `, ${preview.counts.skip} skipped`}. Nothing is written until you sync.
          </p>
          <PlanView preview={preview} />
          <span className="inline-flex flex-wrap items-center gap-3">
            {/* The first sync starts the five-minute timer, so it runs even when nothing changes. */}
            <Button type="button" disabled={writes === 0 && started} pending={syncing} onClick={sync}>
              {writes > 0 ? `Sync ${countLocale(writes, "record")}` : started ? "Nothing to sync" : "Start syncing"}
            </Button>
            <Button type="button" variant="ghost" disabled={syncing} onClick={() => setPreview(null)}>
              Cancel
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}
