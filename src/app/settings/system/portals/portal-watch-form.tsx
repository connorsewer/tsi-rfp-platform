"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { monthDay } from "@/lib/format/date";
import { countLocale } from "@/lib/format/count";
import { previewPortalWatch, runPortalWatch, type PortalPreview } from "./actions";
import { useZone } from "@/components/shell/zone";
import { FormError } from "@/components/tsi/form-error";
import { TextLink } from "@/components/tsi/text-link";

/**
 * D-143. Read the portals and see what the watch would add, then add them. The first run is a
 * person's choice after seeing it, and it starts the morning watch, as the CRM sync does (D-136).
 */
export function PortalWatchForm({ started }: { started: boolean }) {
  const zone = useZone();
  const router = useRouter();
  const [preview, setPreview] = useState<PortalPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, startRead] = useTransition();
  const [adding, startAdd] = useTransition();

  const read = () => {
    setError(null);
    setPreview(null);
    startRead(async () => {
      const r = await previewPortalWatch();
      if (!r.ok) return setError(r.message);
      setPreview(r.preview);
    });
  };

  const add = () => {
    startAdd(async () => {
      const r = await runPortalWatch();
      if (!r.ok) return setError(r.message);
      toast(r.message);
      setPreview(null);
      router.refresh();
    });
  };

  const read_count = preview ? preview.sources.reduce((n, s) => n + s.read, 0) : 0;
  const n = preview?.add.length ?? 0;
  const s = preview?.skipped;
  const left = s ? [s.already_in_intake && `${s.already_in_intake} already in Intake`, s.already_an_rfp && `${s.already_an_rfp} already an RFP`, s.closed && `${s.closed} closed`, s.over_cap && `${s.over_cap} over today's limit`].filter(Boolean) : [];

  return (
    <div className="flex flex-col gap-4">
      {!preview && (
        <span>
          <Button type="button" variant={started ? "outline" : "default"} pending={reading} onClick={read}>
            {started ? "Read the portals now" : "Read the portals"}
          </Button>
        </span>
      )}
      {error && (
        <FormError className="max-w-md">
          {error}
        </FormError>
      )}
      {preview && (
        <div className="flex flex-col gap-4" aria-live="polite">
          <p className="text-table text-pretty">
            {countLocale(read_count, "notice")} read: {n === 0 ? "none new that match" : `${n} to add to Intake`}
            {left.length > 0 && ` (${left.join(", ")})`}. Nothing is added until you say so.
          </p>
          {preview.sources.some((x) => x.error) && (
            <p className="text-meta text-pretty text-muted-foreground">
              {preview.sources
                .filter((x) => x.error)
                .map((x) => `${x.name}: ${x.error}`)
                .join(" ")}
            </p>
          )}
          {n > 0 && (
            <ul className="flex flex-col divide-y divide-border border-y border-border text-table">
              {preview.add.map((a) => (
                <li key={a.ref} className="flex flex-col gap-0.5 py-2">
                  {a.url ? (
                    <TextLink href={a.url} target="_blank" rel="noopener noreferrer" className="w-fit">
                      {a.title}
                    </TextLink>
                  ) : (
                    <span>{a.title}</span>
                  )}
                  <span className="text-meta text-muted-foreground">
                    {a.buyer} · {a.source} · {a.line}
                    {a.due ? ` · due ${monthDay(a.due, zone)}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <span className="inline-flex flex-wrap items-center gap-3">
            {/* The first run starts the morning watch, so it runs even with nothing to add. */}
            {/* IX-05: once started, with nothing new there is no act, only the line. */}
            {n === 0 && started ? (
              <span className="text-table text-muted-foreground">Nothing to add.</span>
            ) : (
              <Button type="button" pending={adding} onClick={add}>
                {n > 0 ? `Add ${n} to Intake` : "Start watching"}
              </Button>
            )}
            <Button type="button" variant="ghost" disabled={adding} onClick={() => setPreview(null)}>
              Cancel
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}
