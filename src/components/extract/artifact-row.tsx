"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { attachArtifactFile, clearArtifactAction, markArtifactProvidedAction } from "@/app/rfps/[rfp_id]/requirements/actions";
import { CitationList } from "@/components/package/dock";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { Button } from "@/components/ui/button";
import type { ArtifactFileView, ArtifactView } from "@/lib/extract/requirements-view";

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function validity(f: ArtifactFileView): string {
  if (!f.valid_through) return "no expiry date";
  if (f.state === "expired") return `expired ${day(f.valid_through)}`;
  return `${f.state === "expiring" ? "expires" : "valid to"} ${day(f.valid_through)}`;
}

/**
 * D-021. One required artifact with one quiet line under it: the library file attached,
 * the file the library would supply, or a way to mark a form provided. Color only when a
 * file is out of date.
 */
export function ArtifactRow({ rfpId, actorId, artifact: a }: { rfpId: string; actorId: string; artifact: ArtifactView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const run = (act: typeof attachArtifactFile, fields: Record<string, string>) => {
    if (pending) return;
    const fd = new FormData();
    fd.set("required_artifact_id", a.id);
    fd.set("actor_id", actorId);
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    setError(null);
    start(async () => {
      const r = await act(rfpId, fd);
      if (!r.ok) return setError(r.message);
      toast(r.message);
      router.refresh();
    });
  };

  const attach = (f: ArtifactFileView) => (
    <Button size="xs" variant="outline" disabled={pending} onClick={() => run(attachArtifactFile, { content_item_id: f.content_item_id })}>
      Attach
    </Button>
  );
  const remove = (
    <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(clearArtifactAction, {})}>
      Remove
    </Button>
  );

  const outdated = a.attached && (a.attached.state === "expired" || a.attached.state === "replaced");
  const usable = a.suggestion && a.suggestion.state !== "expired" ? a.suggestion : null;

  let line: React.ReactNode = null;
  if (a.attached && !outdated) {
    line = (
      <>
        <span className={a.attached.state === "expiring" ? "text-gov-unverified" : undefined}>
          From the library: {a.attached.title}, {validity(a.attached)}
        </span>
        {remove}
      </>
    );
  } else if (outdated) {
    line = (
      <>
        <span className="text-gov-contradicts">
          {a.attached!.title} {a.attached!.state === "replaced" ? "has a newer version" : `has ${validity(a.attached!)}`}.
          {usable ? ` Attach ${usable.title} instead.` : " Load the renewed file into the library."}
        </span>
        {usable && attach(usable)}
      </>
    );
  } else if (a.provided) {
    line = (
      <>
        <span>Marked provided{a.provided_note ? ` by ${a.provided_note}` : ""}</span>
        {remove}
      </>
    );
  } else if (usable) {
    line = (
      <>
        <span>
          In the library: {usable.title}, {validity(usable)}
        </span>
        {attach(usable)}
      </>
    );
  } else if (a.suggestion) {
    line = <span className="text-gov-contradicts">The library&rsquo;s {a.suggestion.title} {validity(a.suggestion)}. Load the renewed file first.</span>;
  } else {
    line = (
      <>
        {a.wanted && <span>No current {a.wanted} in the library</span>}
        <Button size="xs" variant="ghost" disabled={pending} onClick={() => run(markArtifactProvidedAction, {})}>
          Mark provided
        </Button>
      </>
    );
  }

  return (
    <li className="flex flex-col gap-1.5 border-b border-border px-6 py-3">
      <span className="flex items-center gap-2 text-[13px]">
        <span className="font-medium">{a.name}</span>
        {a.provided && !outdated ? (
          <GovernanceChip family="supports" label="Provided" icon="circle-check" />
        ) : (
          <GovernanceChip family="unverified" label={outdated ? "Out of date" : "Not provided"} icon="circle-dashed" />
        )}
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">{line}</span>
      {error && <span className="text-xs text-gov-contradicts">{error}</span>}
      <CitationList refs={a.citations} />
    </li>
  );
}
