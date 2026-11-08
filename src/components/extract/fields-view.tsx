"use client";

import { FileSearch } from "lucide-react";
import { parseAsString, useQueryStates } from "nuqs";
import { Fragment, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { monthDay } from "@/lib/format/date";
import { FormError } from "@/components/tsi/form-error";
import { typingIn } from "@/components/library/keys";
import { useKeys } from "@/components/shell/keymap";
import { CitationList, Dock, RowLink, rowKeys, type DockStep } from "@/components/package/dock";
import { Citation } from "@/components/rfp/citation";
import { formatDateTime, formatDeadlineTime } from "@/components/rfp/dates";
import { fieldLabel } from "@/lib/today/fields";
import { BAND_WORD, ConfidenceMeter } from "@/components/tsi/confidence-meter";
import { bandFor } from "@/lib/draft/confidence";
import { EmptyState } from "@/components/tsi/empty-state";
import { LINK_ALONE, TextLink } from "@/components/tsi/text-link";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableFullRow, TableHead, TableHeader, TableNorm, TableRow, columnNorm, usualOf } from "@/components/ui/table";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";
import type { FieldView } from "@/lib/extract/fields-view";
import { cn } from "@/lib/utils";
import { ROLE } from "@/lib/design/roles";
import { ConfirmForm } from "./confirm-form";
import { useZone } from "@/components/shell/zone";
import { fieldKind, pickClock } from "./field-value-input";
import { isoOrNull } from "@/lib/extract/iso";
import { validZone } from "@/lib/time/zone";
import { mayBeNotStated } from "@/lib/today/fields";
import { AWARD_FIELD, awardValue, awardWords } from "@/lib/rfp/award-date";
import { SUMMARY_FIELD_ID, SummaryDock, summaryRow, type SummaryField } from "./summary-field";

function StatusChip({ f }: { f: FieldView }) {
  const e = encode("extracted_field", f.status);
  // A field the package doesn't state isn't an evidence problem, so it reads as plain
  // text, not the amber kept for "not verified". Found is the model's reading: a neutral, dashed
  // suggestion until a person confirms it, never the green a confirmation gets.
  if (f.status === "missing") return <span className="text-table text-muted-foreground">Not in the package</span>;
  // Found is most rows' state, so it reads as quiet text; the chips are kept for the rows that differ.
  if (f.status === "found") return <span className="text-table text-tertiary">Not confirmed</span>;
  // D-382: a person's word that the RFP does not state it is a named decision too.
  // The table's cell is narrow, so the chip is the word alone; who said it and when are in the open row.
  if (f.status === "not_applicable") return <GovernanceChip family="neutral" label={e.label} icon={e.icon} />;
  // A person's confirmation is a named decision, not a verdict: the solid neutral chip with their name (DESIGN.md Color).
  if (f.status === "human_confirmed") return <GovernanceChip family="neutral" label={e.label} icon={e.icon} by={f.confirmed_by ?? undefined} />;
  return <GovernanceChip {...e} />;
}

/**
 * The value as it reads; a date-time a source gave with its offset reads as a date with that offset. One
 * with none means the time on the RFP's clock (TSI's when it names none, D-052), shown on the picker's (D-259).
 */
const shown = (f: FieldView, rfpZone: string | null, zone: string) => {
  // D-382: a field a person said the RFP does not state has no value, whatever the read found.
  if (f.status === "not_applicable") return null;
  // D-382: the award reads as a day or a month. The buyer's own words win over the read's form when they name one,
  // so "December 2026" never turns into a day the RFP did not give.
  if (f.name === AWARD_FIELD) {
    const a = f.confirmed ?? (f.extracted && awardValue(f.extracted, rfpZone) ? f.extracted : f.normalized) ?? f.extracted;
    return a && awardValue(a, rfpZone) ? awardWords(a, rfpZone) : a;
  }
  const v = f.confirmed ?? f.normalized ?? f.extracted;
  if (!v || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) return v;
  // A source's own offset ("…-06:00") keeps reading on that offset, as the header does.
  if (/[+-]\d{2}:?\d{2}$/.test(v)) return formatDeadlineTime(v, null, v, zone);
  const iso = isoOrNull(v, validZone(rfpZone));
  return iso ? formatDeadlineTime(iso, pickClock(rfpZone, zone).zone, v, zone) : formatDeadlineTime(v, null, v, zone);
};

type NotStatedAct = (rfp_id: string, extracted_field_id: string, undo?: boolean) => Promise<ExtractActionResult>;

/** `markFieldNotStated` puts the mark on, and takes it off when its third argument is true (Ask's `undo` input); Undo calls it through this name. */
export const clearNotStated = (act: NotStatedAct) => (rfp_id: string, extracted_field_id: string) => act(rfp_id, extracted_field_id, true);

/** D-382. Who said the RFP does not state the field, and when, with Undo: the field is then asked for again. */
function NotStatedLine({ rfpId, f, zone, clear }: { rfpId: string; f: FieldView; zone: string; clear?: (rfp_id: string, extracted_field_id: string) => Promise<ExtractActionResult> }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const run = () => {
    if (!clear || pending) return;
    setError(null);
    start(async () => {
      const r = await clear(rfpId, f.id);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      router.refresh();
    });
  };
  return (
    <div className="grid gap-1">
      <p className="flex flex-wrap items-baseline gap-x-3 text-table">
        <span>
          Not stated in the RFP{f.confirmed_by ? `, by ${f.confirmed_by}` : ""}
          {f.confirmed_at ? `, ${monthDay(f.confirmed_at, zone)}` : ""}
        </span>
        {clear && (
          <button type="button" className={LINK_ALONE} onClick={run}>
            Undo
          </button>
        )}
      </p>
      {error && <FormError>{error}</FormError>}
    </div>
  );
}

/** package.md Fields. One row per field; the open row docks its citations and the confirm form under the table. */
/** Rows that need a person first, then the found values, then what the package doesn't state. */
const ORDER: Record<string, number> = { conflicting: 0, ambiguous: 1, found: 2, human_confirmed: 3, not_applicable: 3, missing: 4 };

export function FieldsView({
  rfpId,
  rfpZone,
  fields: given,
  actorId,
  confirm,
  notStated,
  toolbar,
  summary,
  saveSummary,
}: {
  rfpId: string;
  /** The RFP's own time zone, when set (D-259). */
  rfpZone: string | null;
  fields: FieldView[];
  actorId: string;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
  /** D-382. A person's word that the RFP does not state a field. */
  notStated?: NotStatedAct;
  /** The read's status, drawn on the server from the stage bar's line. */
  toolbar: React.ReactNode;
  /** D-265. Whether the proposal has an executive summary, and its limit: a row of its own, first. */
  summary?: SummaryField;
  saveSummary?: (rfp_id: string, on: boolean, pages: number) => Promise<{ ok: boolean; message: string }>;
}) {
  const zone = useZone();
  const read = [...given].sort((a, b) => (ORDER[a.status] ?? 2) - (ORDER[b.status] ?? 2));
  // The summary row is listed only once the RFP has been read, and is left out of the read's counts.
  const fields = summary && read.length ? [summaryRow(summary), ...read] : read;
  const [p, setP] = useQueryStates({ field: parseAsString, ev: parseAsString }, { history: "replace" });
  const [cursor, setCursor] = useState<string | null>(p.field);
  const [editing, setEditing] = useState(false);
  // The fields the package doesn't state fold into one line until asked for.
  const [showMissing, setShowMissing] = useState(false);
  const open = fields.find((f) => f.id === p.field) ?? null;
  const active = cursor ?? open?.id ?? null;
  // Opening a row opens its first citation in the evidence panel, so the value sits
  // beside the passage it came from.
  const openRow = (id: string | null) => {
    setCursor(id);
    setEditing(false);
    const first = id ? fields.find((f) => f.id === id)?.citations[0] : undefined;
    void setP(first ? { field: id, ev: `chunk:${first.package_item_id}:${first.locator}` } : { field: id });
  };

  const ids = fields.filter((f) => f.status !== "missing" || showMissing || open?.status === "missing").map((f) => f.id);
  // D-287: on a phone the open field's sheet steps through the same rows as J and K.
  const at = open ? ids.indexOf(open.id) : -1;
  const step: DockStep = { prev: () => openRow(ids[at - 1]), next: () => openRow(ids[at + 1]), at, total: ids.length, noun: "field" };

  // J, K, Enter and Esc walk and open the rows the way every package list does (rowKeys).
  const walk = (e: KeyboardEvent) =>
    rowKeys(e, {
      ids,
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

  const missing = read.filter((f) => f.status === "missing").length;
  // D-382: a field a person said the RFP does not state is settled by them, so it counts as confirmed, not found.
  const unstated = read.filter((f) => f.status === "not_applicable").length;
  const confirmed = read.filter((f) => f.status === "human_confirmed" || f.status === "not_applicable").length;
  const needs = read.filter((f) => ["conflicting", "ambiguous", "missing"].includes(f.status)).length;
  // Exceptions only: a column with nothing in any row is left out.
  const showSource = fields.some((f) => f.citations.length > 0);
  const missingOpen = showMissing || open?.status === "missing";
  const listed = fields.filter((f) => f.status !== "missing" || missingOpen);
  // Plan PR 7: "Not confirmed" asks for attention, so it keeps its word on every row; the column drops only when every
  // row says the same, and the count line says it instead ("none confirmed yet").
  const showStatus = !columnNorm(listed.filter((f) => f.status !== "missing").map((f) => f.status), { quietWhenUsual: false }).drop;
  const columns = 2 + (showStatus ? 1 : 0) + (showSource ? 1 : 0);
  // D-357 (X-25): the confidence band most scored rows share is said once, over the rows; those rows draw no meter, so the
  // eye goes to the ones that differ. Only High or Medium goes quiet: Low asks a person to check, so its meter stays on every row.
  const metered = (f: (typeof listed)[number]) => f.status !== "missing" && f.status !== "human_confirmed" && f.status !== "not_applicable" && f.id !== SUMMARY_FIELD_ID;
  const usualBand = usualOf(listed.filter(metered).map((f) => (f.confidence === null || f.confidence === undefined ? "none" : bandFor(f.confidence))));
  const bandWord = usualBand === "high" || usualBand === "medium" ? BAND_WORD[usualBand] : undefined;
  const quietMeter = (f: (typeof listed)[number]) => !!bandWord && f.confidence !== null && f.confidence !== undefined && bandFor(f.confidence) === usualBand;

  return (
    <div data-page-bleed className="@container flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4 pb-3 @xl:px-7">
        <p className={ROLE.count}>
          {read.length
            ? `${read.length - missing - unstated} of ${read.length} found · ${confirmed ? `${confirmed} confirmed` : "none confirmed yet"}${needs > missing ? ` · ${needs - missing} to decide` : ""}`
            : "Only a found field above the confidence bar is added to the RFP without a person's check."}
        </p>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 @2xl:ml-auto">
          {toolbar}
          {/* The act for the fields the package doesn't state; the count itself stays in the tab badge. With no
              batch confirm, it is the page's one primary while any field is missing (rule 10); each field is
              confirmed in its own row. */}
          {missing > 0 && !missingOpen && (
            <Button onClick={() => setShowMissing(true)}>
              Show the {missing} missing fields
            </Button>
          )}
        </div>
      </div>
      {fields.length === 0 ? (
        <div className="min-h-0 flex-1 overflow-auto border-t border-border">
          <EmptyState icon={FileSearch} variant="panel" className="px-4 @xl:px-7" title="Nothing read yet. The fields are read with the RFP's files." action={<TextLink href={`/rfps/${rfpId}/package`}>Open Files</TextLink>} />
        </div>
      ) : (
        <Table scroll="pane" fixed inset="page" stack frameClassName="border-t border-border" className="tabular-nums" aria-label="Extracted fields" norms={bandWord ? [{ column: "Confidence", usual: bandWord, say: `Confidence is ${bandWord.toLowerCase()} unless the row shows a different level` }] : undefined}>
          <TableHeader sticky>
            <TableRow>
              <TableHead className="w-[8.5rem] @2xl:w-[200px]">Field</TableHead>
              <TableHead className="w-auto">Value</TableHead>
              <TableHead hide="3xl" className="w-[148px]" norm={bandWord}>
                Confidence
              </TableHead>
              {showStatus && (
                <TableHead hide="2xl" className="w-[200px]">
                  Status
                </TableHead>
              )}
              {showSource && (
                <TableHead hide="2xl" className="w-[132px]">
                  Source
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {listed.map((f, i) => {
              const on = f.id === active;
              const value = shown(f, rfpZone, zone);
              const firstMissing = f.status === "missing" && listed[i - 1]?.status !== "missing";
              return (
                <Fragment key={f.id}>
                  {firstMissing && missing > 1 && !open && (
                    <TableFullRow colSpan={columns + 1}>
                        <button type="button" onClick={() => setShowMissing(false)} className="rounded-xs text-meta text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
                          Hide the {missing} fields not in the package
                        </button>
                    </TableFullRow>
                  )}
                  {/* A row is a tab stop and opens on Enter or Space, not only on a click. */}
                  <TableRow
                    data-row={f.id}
                    tabIndex={0}
                    selected={on}
                    aria-current={f.id === p.field || undefined}
                    onOpen={() => openRow(f.id)}
                    onFocus={() => setCursor(f.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        openRow(f.id);
                      }
                    }}
                    className="outline-none focus-visible:focus-ring focus-visible:-outline-offset-2"
                  >
                    {/* D-286: on a phone the field's name sits over its value, and the value has the row's width. */}
                    <TableCell stack="lead" className="max-w-0 truncate whitespace-nowrap @max-2xl:whitespace-normal">
                      <RowLink param="field" id={f.id} onOpen={() => openRow(f.id)}>
                        {fieldLabel(f.name)}
                      </RowLink>
                    </TableCell>
                    <TableCell stack="body" className={cn("max-w-0 truncate whitespace-nowrap @max-2xl:whitespace-normal", !value && "text-tertiary")} title={value ?? undefined}>
                      {value ?? (f.status === "missing" ? "Not in the package" : f.status === "not_applicable" ? "Not stated in the RFP" : "Not found")}
                      {/* Below @2xl the Status column is gone: its word goes under the value. */}
                      {/* The value already says "Not stated in the RFP", so a phone shows no chip under it. */}
                      {f.status !== "missing" && f.status !== "not_applicable" && (
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 @2xl:hidden">
                          {showStatus && <StatusChip f={f} />}
                          {metered(f) && !quietMeter(f) && <ConfidenceMeter value={f.confidence} score={false} />}
                        </span>
                      )}
                    </TableCell>
                    <TableCell hide="3xl" className="whitespace-nowrap">
                      {/* Once a person confirmed the value, the model's confidence says nothing more. */}
                      {!metered(f) ? null : (
                        <TableNorm quiet usual={quietMeter(f)} word={`${bandWord} confidence`}>
                          <ConfidenceMeter value={f.confidence} score={false} />
                        </TableNorm>
                      )}
                    </TableCell>
                    {showStatus && (
                      <TableCell hide="2xl" className="max-w-0 overflow-hidden whitespace-nowrap">
                        {/* The value cell already says "Not in the package"; the status column carries only real states. */}
                        {f.status === "missing" ? null : <StatusChip f={f} />}
                      </TableCell>
                    )}
                    {showSource && (
                      <TableCell hide="2xl" className="max-w-0 truncate whitespace-nowrap">
                        {f.citations.length ? (
                          <>
                            <Citation packageItemId={f.citations[0].package_item_id} locator={f.citations[0].locator}>
                              {f.citations[0].locator}
                            </Citation>
                            {f.citations.length > 1 && <span className="text-meta text-muted-foreground"> +{f.citations.length - 1}</span>}
                          </>
                        ) : (
                          f.status !== "missing" && f.id !== SUMMARY_FIELD_ID && <span className="text-tertiary">Not cited</span>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      )}

      {open && open.id === SUMMARY_FIELD_ID && summary && saveSummary && (
        <Dock label="Executive summary detail" title="Executive summary" rowId={open.id} step={step} onClose={() => openRow(null)}>
          <div className="px-4 py-4 @xl:px-7">
            <SummaryDock key={`${summary.on}-${summary.pages}-${summary.said?.at}`} rfpId={rfpId} summary={summary} save={saveSummary} />
          </div>
        </Dock>
      )}
      {open && open.id !== SUMMARY_FIELD_ID && (
        <Dock label={`${fieldLabel(open.name)} detail`} title={fieldLabel(open.name)} rowId={open.id} step={step} onClose={() => openRow(null)}>
          <div className="grid gap-5 px-4 py-4 @xl:px-7 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-3">
              {open.status === "not_applicable" ? (
                <NotStatedLine rfpId={rfpId} f={open} zone={zone} clear={notStated && clearNotStated(notStated)} />
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip f={open} />
                  {metered(open) && <ConfidenceMeter value={open.confidence} showName />}
                </div>
              )}
              <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-table">
                <dt className="text-muted-foreground">In the package</dt>
                <dd className="break-words">{open.extracted ?? <span className="text-tertiary">Not found</span>}</dd>
                {/* A date's machine form isn't shown: the picker beside it offers it on the clock it's picked on. */}
                {open.normalized && open.normalized !== open.extracted && fieldKind(open.name) !== "datetime" && fieldKind(open.name) !== "award" && (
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
                        {open.confirmed_at ? `, ${formatDateTime(open.confirmed_at, zone)}` : ""}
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
                <ConfirmForm key={open.id} rfpId={rfpId} fieldId={open.id} name={open.name} fieldName={fieldLabel(open.name)} suggested={(fieldKind(open.name) === "datetime" ? open.normalized ?? open.extracted : shown({ ...open, status: "found" }, rfpZone, zone)) ?? ""} rfpZone={rfpZone} actorId={actorId} confirm={confirm} notStated={notStated && open.status !== "not_applicable" && open.status !== "human_confirmed" && mayBeNotStated(open.name) ? notStated : undefined} keys />
              )}
            </div>
          </div>
        </Dock>
      )}
    </div>
  );
}
