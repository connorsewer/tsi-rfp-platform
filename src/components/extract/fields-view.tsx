"use client";

import { parseAsString, useQueryStates } from "nuqs";
import { useEffect, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { CitationList, Dock, rowKeys } from "@/components/package/dock";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime } from "@/components/rfp/dates";
import { fieldLabel } from "@/lib/today/fields";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Button } from "@/components/ui/button";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";
import type { FieldView } from "@/lib/extract/fields-view";
import { cn } from "@/lib/utils";
import { ConfirmForm } from "./confirm-form";

function StatusChip({ f }: { f: FieldView }) {
  const e = encode("extracted_field", f.status);
  // Audit D-10. A field the package doesn't state isn't an evidence problem, so it reads as plain
  // text, not the amber kept for "not verified". Found is the model's reading: a neutral, dashed
  // suggestion until a person confirms it, never the green a confirmation gets.
  if (f.status === "missing") return <span className="text-[13px] text-muted-foreground">Not in the package</span>;
  if (f.status === "found") return <GovernanceChip {...e} family="neutral" suggested />;
  if (f.status === "human_confirmed") return <GovernanceChip {...e} by={f.confirmed_by ?? undefined} />;
  return <GovernanceChip {...e} />;
}

const shown = (f: FieldView) => f.confirmed ?? f.normalized ?? f.extracted;

/** package.md Fields. One row per field; the open row docks its citations and the confirm form under the table. */
export function FieldsView({
  rfpId,
  fields,
  actorId,
  confirm,
  toolbar,
}: {
  rfpId: string;
  fields: FieldView[];
  actorId: string;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
  /** Run extraction and its status, drawn on the server. */
  toolbar: React.ReactNode;
}) {
  const [p, setP] = useQueryStates({ field: parseAsString, ev: parseAsString }, { history: "replace" });
  const [cursor, setCursor] = useState<string | null>(p.field);
  const [editing, setEditing] = useState(false);
  const open = fields.find((f) => f.id === p.field) ?? null;
  const active = cursor ?? open?.id ?? null;
  // Audit D-02: opening a row opens its first citation in the evidence panel, so the value sits
  // beside the passage it came from.
  const openRow = (id: string | null) => {
    setCursor(id);
    setEditing(false);
    const first = id ? fields.find((f) => f.id === id)?.citations[0] : undefined;
    void setP(first ? { field: id, ev: `chunk:${first.package_item_id}:${first.locator}` } : { field: id });
  };

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      if (open && e.key.toLowerCase() === "e" && open.status === "human_confirmed") {
        e.preventDefault();
        setEditing(true);
        return;
      }
      const handled = rowKeys(e, {
        ids: fields.map((f) => f.id),
        active,
        open: p.field,
        move: (id) => {
          setCursor(id);
          if (p.field) openRow(id);
        },
        openRow,
      });
      if (handled) e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const missing = fields.filter((f) => f.status === "missing").length;
  const confirmed = fields.filter((f) => f.status === "human_confirmed").length;
  const needs = fields.filter((f) => ["conflicting", "ambiguous", "missing"].includes(f.status)).length;

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-6 pt-4 pb-3">
        <p className="text-[13px] text-muted-foreground">
          {fields.length ? `${fields.length} fields · ${confirmed} confirmed · ${missing} not in the package${needs > missing ? ` · ${needs - missing} to settle` : ""}` : "Only a found field above the confidence bar reaches the RFP on its own."}
        </p>
        <div className="ml-auto">{toolbar}</div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        {fields.length === 0 ? (
          <p className="px-6 py-8 text-[13px] text-muted-foreground">Nothing extracted yet. Attest the package, then run extraction.</p>
        ) : (
          <table className="w-full min-w-[640px] table-fixed border-separate border-spacing-0 text-[13px] leading-[18px]" aria-label="Extracted fields">
            <thead>
              <tr>
                {[
                  ["Field", "w-[200px] pl-6"],
                  ["Value", "w-auto"],
                  ["Confidence", "w-[148px] @max-[46rem]:hidden"],
                  ["Status", "w-[200px]"],
                  ["Source", "w-[132px] pr-6"],
                ].map(([h, c]) => (
                  <th key={h} scope="col" className={cn("sticky top-0 z-10 h-[30px] border-b border-border bg-surface-subtle px-(--cell-px) text-xs font-normal whitespace-nowrap text-muted-foreground", c)}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {fields.map((f) => {
                const on = f.id === active;
                const value = shown(f);
                return (
                  <tr key={f.id} data-row={f.id} aria-current={f.id === p.field || undefined} onClick={() => openRow(f.id)} className={cn("cursor-pointer", on ? "bg-surface-selected" : "hover:bg-surface-hover")}>
                    <td className={cn("h-(--row-h) max-w-0 truncate border-b border-border px-(--cell-px) pl-6 whitespace-nowrap", on && "shadow-[inset_2px_0_0_var(--activity)]")}>{fieldLabel(f.name)}</td>
                    <td className={cn("max-w-0 truncate border-b border-border px-(--cell-px) whitespace-nowrap", !value && "text-tertiary")} title={value ?? undefined}>
                      {value ?? (f.status === "missing" ? "—" : "Not found")}
                    </td>
                    <td className="border-b border-border px-(--cell-px) whitespace-nowrap @max-[46rem]:hidden">
                      {f.status === "missing" ? <span className="text-tertiary">—</span> : <ConfidenceMeter value={f.confidence} />}
                    </td>
                    <td className="max-w-0 overflow-hidden border-b border-border px-(--cell-px) whitespace-nowrap">
                      <StatusChip f={f} />
                    </td>
                    <td className="max-w-0 truncate border-b border-border px-(--cell-px) pr-6 whitespace-nowrap" onClick={(e) => f.citations.length && e.stopPropagation()}>
                      {f.citations.length ? (
                        <>
                          <Citation packageItemId={f.citations[0].package_item_id} locator={f.citations[0].locator}>
                            {f.citations[0].locator}
                          </Citation>
                          {f.citations.length > 1 && <span className="text-xs text-muted-foreground"> +{f.citations.length - 1}</span>}
                        </>
                      ) : (
                        <span className="text-tertiary">{f.status === "missing" ? "—" : "Not cited"}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {open && (
        <Dock label={`${fieldLabel(open.name)} detail`} title={fieldLabel(open.name)} onClose={() => openRow(null)}>
          <div className="grid gap-5 px-6 py-4 @min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <StatusChip f={open} />
                <ConfidenceMeter value={open.status === "missing" ? null : open.confidence} showName />
              </div>
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-[13px]">
                <dt className="text-muted-foreground">In the package</dt>
                <dd className="break-words">{open.extracted ?? <span className="text-tertiary">Not found</span>}</dd>
                {open.normalized && open.normalized !== open.extracted && (
                  <>
                    <dt className="text-muted-foreground">Normalized</dt>
                    <dd className="font-mono break-words">{open.normalized}</dd>
                  </>
                )}
                {open.confirmed && (
                  <>
                    <dt className="text-muted-foreground">Confirmed</dt>
                    <dd className="break-words">
                      {open.confirmed}
                      <span className="text-muted-foreground">
                        {" "}
                        by {open.confirmed_by}
                        {open.confirmed_at ? `, ${formatDateTime(open.confirmed_at)}` : ""}
                      </span>
                    </dd>
                  </>
                )}
              </dl>
              {open.status === "conflicting" && <p className="text-[13px] text-pretty">Two or more sources disagree. Every citation is kept and nothing was written to the RFP.</p>}
              {open.notes && <p className="text-[13px] text-pretty text-muted-foreground">{open.notes}</p>}
              <div>
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">Where the package says it</h3>
                <CitationList refs={open.citations} excerpts />
              </div>
            </div>
            <div className="min-w-0">
              {open.status === "human_confirmed" && !editing ? (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-[13px] text-muted-foreground">A person confirmed this value. Changing it records a new confirmation.</p>
                  <Button variant="outline" onClick={() => setEditing(true)}>
                    Edit the confirmed value
                  </Button>
                </div>
              ) : (
                <ConfirmForm key={open.id} rfpId={rfpId} fieldId={open.id} name={open.name} fieldName={fieldLabel(open.name)} suggested={shown(open) ?? ""} actorId={actorId} confirm={confirm} keys />
              )}
            </div>
          </div>
        </Dock>
      )}
    </div>
  );
}
