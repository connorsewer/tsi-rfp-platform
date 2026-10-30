"use client";

import { countLocale } from "@/lib/format/count";
import { TextLink } from "@/components/tsi/text-link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { checkCrmConnection, previewCrmSync, releaseCrmRecord, runCrmSync, type CrmImportPreview } from "./actions";
import { PlanView } from "./crm-import-form";
import { FormError } from "@/components/tsi/form-error";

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
    shown.current++;
    setError(null);
    setNote(null);
    setPreview(null);
    startRead(async () => {
      const r = await previewCrmSync();
      if (!r.ok) return setError(r.message);
      setPreview(r.preview);
    });
  };

  const cancel = () => {
    shown.current++;
    setPreview(null);
  };

  const sync = () => {
    shown.current++;
    startSync(async () => {
      const r = await runCrmSync();
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setPreview(null);
      router.refresh();
    });
  };

  // D-346: lets a record whose RFP was deleted here come in again, then reads the CRM again so the preview shows it to add.
  // A read, sync or cancel after the press wins: the late read is dropped.
  const [adding, setAdding] = useState<string | null>(null);
  const [, startAdd] = useTransition();
  const shown = useRef(0);
  const addAgain = (record_id: string) => {
    setError(null);
    setAdding(record_id);
    const mine = shown.current;
    startAdd(async () => {
      try {
        const r = await releaseCrmRecord(record_id);
        if (!r.ok) return setError(r.message);
        toast(r.message);
        const next = await previewCrmSync();
        if (shown.current !== mine) return;
        if (!next.ok) {
          setPreview(null);
          return setError(next.message);
        }
        setPreview(next.preview);
      } finally {
        setAdding(null);
      }
    });
  };

  // D-148: a new "same RFP?" question is written too, so it counts as something to sync.
  const writes = preview ? preview.counts.new + preview.counts.update + preview.suggestions : 0;
  const lookalikes = preview ? preview.rows.filter((r) => r.maybe_same) : [];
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
        <FormError className="max-w-md">
          {error}
        </FormError>
      )}

      {preview && (
        <div className="flex flex-col gap-5" aria-live="polite">
          <p className="text-table text-pretty">
            {countLocale(read_count, "record")} read from the CRM: {preview.counts.new} to add
            {preview.counts.update > 0 && `, ${preview.counts.update} to update`}
            {preview.counts.unchanged > 0 && `, ${preview.counts.unchanged} unchanged`}
            {preview.counts.skip > 0 && `, ${preview.counts.skip} skipped`}. Nothing is written until you sync.
          </p>
          {lookalikes.length > 0 && (
            <div className="flex max-w-2xl flex-col gap-1.5">
              <p className="text-table font-semibold">Waiting on a person: same RFP?</p>
              <ul className="flex flex-col gap-1 text-table text-pretty">
                {lookalikes.map((r) => (
                  <li key={r.record_id}>
                    {r.crm_number ?? r.record_id} &ldquo;{r.name}&rdquo; looks like &ldquo;{r.maybe_same!.rfp_name}&rdquo;, started in the app.{" "}
                    {/* An open question opens on the RFP, where it is asked. */}
                    {r.maybe_same!.ask ? (
                      <span className="text-muted-foreground">Syncing asks in Today and on the RFP.</span>
                    ) : (
                      <TextLink inline href={`/rfps/${r.maybe_same!.rfp_id}#crm-match`}>
                        Answer it on the RFP
                      </TextLink>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <PlanView preview={preview} addAgain={addAgain} adding={adding} />
          <span className="inline-flex flex-wrap items-center gap-3">
            {/* The first sync starts the five-minute timer, so it runs even when nothing changes. */}
            {/* Once started, with nothing to write there is no act, only the line. */}
            {writes === 0 && started ? (
              <span className="text-table text-muted-foreground">Nothing to sync.</span>
            ) : (
              <Button type="button" pending={syncing} onClick={sync}>
                {writes > 0 ? `Sync ${countLocale(writes, "record")}` : "Start syncing"}
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={syncing} onClick={cancel}>
              Cancel
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}
