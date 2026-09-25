"use client";

import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useState } from "react";
import { typingIn } from "@/components/library/keys";
import { useKeys } from "@/components/shell/keymap";
import { CitationList, Dock, rowKeys } from "@/components/package/dock";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { fieldLabel } from "@/lib/today/fields";
import { ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { EmptyState } from "@/components/tsi/empty-state";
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
  if (f.status === "missing") return <span className="text-table text-muted-foreground">Not in the package</span>;
  // Found is most rows' state, so it reads as quiet text; the chips are kept for the rows that differ.
  if (f.status === "found") return <span className="text-table text-muted-foreground">Not confirmed</span>;
  if (f.status === "human_confirmed") return <GovernanceChip {...e} by={f.confirmed_by ?? undefined} />;
  return <GovernanceChip {...e} />;
}

/** The value as it reads; a date-time a source gave with its offset reads as a date with that offset. */
const shown = (f: FieldView) => {
  const v = f.confirmed ?? f.normalized ?? f.extracted;
  return v && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) ? formatDeadlineTime(v, null, v) : v;
};

/** package.md Fields. One row per field; the open row docks its citations and the confirm form under the table. */
/** Rows that need a person first, then the found values, then what the package doesn't state. */
const ORDER: Record<string, number> = { conflicting: 0, ambiguous: 1, found: 2, human_confirmed: 3, missing: 4 };

export function FieldsView({
  rfpId,
  fields: given,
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
  const fields = [...given].sort((a, b) => (ORDER[a.status] ?? 2) - (ORDER[b.status] ?? 2));
  const [p, setP] = useQueryStates({ field: parseAsString, ev: parseAsString }, { history: "replace" });
  const [cursor, setCursor] = useState<string | null>(p.field);
  const [editing, setEditing] = useState(false);
  // Audit RF-35: the fields the package doesn't state fold into one line until asked for.
  const [showMissing, setShowMissing] = useState(false);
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

  // J, K, Enter and Esc walk and open the rows the way every package list does (rowKeys).
  const walk = (e: KeyboardEvent) =>
    rowKeys(e, {
      ids: fields.filter((f) => f.status !== "missing" || showMissing || open?.status === "missing").map((f) => f.id),
      active,
      open: p.field,
      move: (id) => {
        setCursor(id);
        if (p.field) openRow(id);
      },
      openRow,
    })
      ? undefined
      : false;

  useKeys(
    [
      { keys: "j", label: "Next field", run: walk },
      { keys: "k", label: "Previous field", run: walk },
      { keys: "enter", label: "Open the selected field", run: walk },
      // Esc in a field belongs to the field.
      { keys: "escape", label: "Close the field", enabled: !!p.field, run: (e) => (typingIn(e.target) ? false : walk(e)) },
      { keys: "e", label: "Edit the confirmed value", enabled: open?.status === "human_confirmed", run: () => setEditing(true) },
    ],
    { group: "Extracted fields" },
  );

  const missing = fields.filter((f) => f.status === "missing").length;
  const confirmed = fields.filter((f) => f.status === "human_confirmed").length;
  const needs = fields.filter((f) => ["conflicting", "ambiguous", "missing"].includes(f.status)).length;
  // Exceptions only: a column with nothing in any row is left out.
  const showSource = fields.some((f) => f.citations.length > 0);
  const missingOpen = showMissing || open?.status === "missing";
  const listed = fields.filter((f) => f.status !== "missing" || missingOpen);
  const columns = 3 + (showSource ? 1 : 0);

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4 pb-3 sm:px-6">
        <p className="text-table text-muted-foreground tabular-nums">
          {fields.length
            ? `${fields.length - missing} of ${fields.length} found · ${confirmed} confirmed${needs > missing ? ` · ${needs - missing} to settle` : ""}`
            : "Only a found field above the confidence bar reaches the RFP on its own."}
        </p>
        <div className="@min-[40rem]:ml-auto">{toolbar}</div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-border">
        {fields.length === 0 ? (
          <EmptyState variant="panel" className="px-4 sm:px-6" title="Nothing extracted yet" body="Attest the package, then run extraction." />
        ) : (
          <table className="w-full table-fixed @min-[40rem]:min-w-[640px] border-separate border-spacing-0 text-table tabular-nums" aria-label="Extracted fields">
            <thead>
              <tr>
                {[
                  ["Field", "w-[8.5rem] pl-4 sm:pl-6 @min-[40rem]:w-[200px]"],
                  ["Value", "w-auto"],
                  ["Confidence", "w-[148px] @max-[46rem]:hidden"],
                  ["Status", "w-[7.5rem] @min-[40rem]:w-[200px]"],
                  ...(showSource ? [["Source", "w-[132px] pr-6 @max-[40rem]:hidden"]] : []),
                ].map(([h, c]) => (
                  <th key={h} scope="col" className={cn("sticky top-0 z-10 h-row-head border-b border-border bg-surface-subtle px-(--cell-px) text-left text-meta font-normal whitespace-nowrap text-muted-foreground", c)}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {listed.map((f, i) => {
                const on = f.id === active;
                const value = shown(f);
                const firstMissing = f.status === "missing" && listed[i - 1]?.status !== "missing";
                return (
                  <Fragment key={f.id}>
                  {firstMissing && missing > 1 && !open && (
                    <tr>
                      <td colSpan={columns + 1} className="h-(--row-h) border-b border-border px-(--cell-px) pl-4 sm:pl-6">
                        <button type="button" onClick={() => setShowMissing(false)} className="rounded-xs text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
                          Hide the {missing} fields not in the package
                        </button>
                      </td>
                    </tr>
                  )}
                  {/* CS-13: a row is a tab stop and opens on Enter or Space, not only on a click. */}
                  <tr
                    data-row={f.id}
                    tabIndex={0}
                    aria-current={f.id === p.field || undefined}
                    onClick={() => openRow(f.id)}
                    onFocus={() => setCursor(f.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        openRow(f.id);
                      }
                    }}
                    className={cn("cursor-pointer outline-none focus-visible:focus-ring focus-visible:-outline-offset-2", on ? "bg-surface-selected" : "hover:bg-surface-hover")}
                  >
                    <td className={cn("h-(--row-h) max-w-0 truncate border-b border-border px-(--cell-px) pl-4 whitespace-nowrap sm:pl-6", on && "shadow-[inset_2px_0_0_var(--activity)]")}>{fieldLabel(f.name)}</td>
                    <td className={cn("max-w-0 truncate border-b border-border px-(--cell-px) whitespace-nowrap", !value && "text-tertiary")} title={value ?? undefined}>
                      {value ?? (f.status === "missing" ? "Not in the package" : "Not found")}
                    </td>
                    <td className="border-b border-border px-(--cell-px) whitespace-nowrap @max-[46rem]:hidden">
                      {/* Once a person confirmed the value, the model's confidence says nothing more. */}
                      {f.status === "missing" || f.status === "human_confirmed" ? null : <ConfidenceMeter value={f.confidence} />}
                    </td>
                    <td className="max-w-0 overflow-hidden border-b border-border px-(--cell-px) whitespace-nowrap">
                      {/* The value cell already says "Not in the package"; the status column carries only real states. */}
                      {f.status === "missing" ? null : <StatusChip f={f} />}
                    </td>
                    {showSource && (
                    <td className="max-w-0 truncate border-b border-border px-(--cell-px) pr-6 whitespace-nowrap @max-[40rem]:hidden" onClick={(e) => f.citations.length && e.stopPropagation()}>
                      {f.citations.length ? (
                        <>
                          <Citation packageItemId={f.citations[0].package_item_id} locator={f.citations[0].locator}>
                            {f.citations[0].locator}
                          </Citation>
                          {f.citations.length > 1 && <span className="text-meta text-muted-foreground"> +{f.citations.length - 1}</span>}
                        </>
                      ) : (
                        f.status !== "missing" && <span className="text-tertiary">Not cited</span>
                      )}
                    </td>
                    )}
                  </tr>
                  </Fragment>
                );
              })}
              {missing > 0 && !missingOpen && (
                <tr>
                  <td colSpan={columns + 1} className="h-(--row-h) border-b border-border px-(--cell-px) pl-4 sm:pl-6">
                    <button type="button" onClick={() => setShowMissing(true)} className="rounded-xs text-left text-table text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
                      {missing === 1 ? "1 more field isn\u2019t" : `${missing} more fields aren\u2019t`} in the package: {fields.filter((f) => f.status === "missing").map((f) => fieldLabel(f.name)).join(", ")}
                    </button>
                  </td>
                </tr>
              )}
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
                {open.status !== "missing" && open.status !== "human_confirmed" && <ConfidenceMeter value={open.confidence} showName />}
              </div>
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-table">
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
              {open.status === "conflicting" && <p className="text-table text-pretty">Two or more sources disagree. Every citation is kept and nothing was written to the RFP.</p>}
              {open.notes && <p className="text-table text-pretty text-muted-foreground">{open.notes}</p>}
              <div>
                <h3 className="mb-1 text-meta font-semibold text-muted-foreground">Where the package says it</h3>
                <CitationList refs={open.citations} excerpts />
              </div>
            </div>
            <div className="min-w-0">
              {open.status === "human_confirmed" && !editing ? (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-table text-muted-foreground">A person confirmed this value. Changing it records a new confirmation.</p>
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
