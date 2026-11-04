"use client";

import { markRecorded, useMoveOn } from "@/components/tsi/human-act";
import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Tag } from "@/components/tsi/state-pill";
import { FieldValueInput, confirmedValue, fieldKind, pickClock, pickableOn, suggestedFor } from "@/components/extract/field-value-input";
import { useZone } from "@/components/shell/zone";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";
import type { OpenField } from "@/lib/today/detail";
import { ActBar, DetailScroll } from "./act-parts";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { mayBeNotStated } from "@/lib/today/fields";

/**
 * confirm_fields inline (WO-UI-06). One row per open field; every filled row goes
 * through the same `confirmExtractedField` action the Fields page uses, one call
 * per field, so each confirmation is its own event with the actor on it.
 * An empty row stays open. D-382: a row that is not a date the plan is built on can instead be marked
 * "Not stated in the RFP", which goes through its own act, one call per field.
 */
export function ConfirmFieldsForm({
  rfpId,
  actorId,
  actorName,
  fields,
  rfpZone,
  settledLine,
  fieldsHref,
  nextHref,
  head,
  confirm,
  notStated,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  fields: OpenField[];
  /** The RFP's own time zone, when set: dates are picked on it, else on the viewer's clock (D-259). */
  rfpZone: string | null;
  settledLine: string | null;
  fieldsHref: string;
  nextHref: string;
  head: React.ReactNode;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
  notStated: (rfp_id: string, extracted_field_id: string) => Promise<ExtractActionResult>;
}) {
  // A date the read found starts in its control when it fits there; the person's press is still what confirms it,
  // so each such row is marked, and clearing it leaves the field open.
  const clock = pickClock(rfpZone, useZone());
  const [prefill] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.flatMap((f) => {
      const from = suggestedFor(f.name, f.extracted, f.suggested);
      const v = f.status === "found" && from ? pickableOn(f.name, from, rfpZone, clock.zone) : null;
      return v ? [[f.id, v]] : [];
    })),
  );
  const [values, setValues] = useState<Record<string, string>>(prefill);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const router = useRouter();
  const moveOn = useMoveOn<Record<string, string>>(setValues);
  // D-382: rows the person marked as not stated in the RFP, settled by their own act on submit.
  const [unstated, setUnstated] = useState<ReadonlySet<string>>(new Set());
  const toggleUnstated = (id: string, on: boolean) =>
    setUnstated((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const filled = fields.filter((f) => unstated.has(f.id) || (values[f.id] ?? "").trim());
  const missingOnly = fields.every((f) => f.status === "missing");

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (filled.length === 0) return;
    const confirmAll = async () => {
      const failed: Record<string, string> = {};
      let done = 0;
      for (const f of filled) {
        let result: ExtractActionResult;
        if (unstated.has(f.id)) result = await notStated(rfpId, f.id);
        else {
          const fd = new FormData();
          fd.set("extracted_field_id", f.id);
          fd.set("human_value", confirmedValue(f.name, values[f.id], clock.zone));
          fd.set("confirmed_by", actorId);
          result = await confirm(rfpId, fd);
        }
        if (result.ok) done += 1;
        else failed[f.id] = result.message;
      }
      return { done, failed };
    };
    // D-100: every field filled finishes the act, so the queue moves on and the values wait for Undo.
    if (filled.length === fields.length) {
      const data = { ...values };
      moveOn.record(
        async () => {
          const { done, failed } = await confirmAll();
          const first = Object.values(failed)[0];
          return { ok: !first, message: first ? `${done} of ${filled.length} confirmed. ${first}` : "" };
        },
        { what: `${filled.length} ${filled.length === 1 ? "field" : "fields"} recorded`, data },
      );
      return;
    }
    start(async () => {
      const { done, failed } = await confirmAll();
      setErrors(failed);
      if (done > 0) toast(`Confirmed ${done} ${done === 1 ? "field" : "fields"} as ${actorName}`);
      if (Object.keys(failed).length === 0 && done === fields.length) {
        markRecorded();
        router.replace(nextHref, { scroll: false });
      } else {
        setValues((v) => Object.fromEntries(Object.entries(v).filter(([id]) => failed[id])));
        setUnstated((s) => new Set([...s].filter((id) => failed[id])));
        router.refresh();
      }
    });
  }

  // Exceptions only: when every field is in the same state, the heading says it once.
  const uniform = new Set(fields.map((f) => f.status)).size <= 1;

  return (
    <form data-act-form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
      <DetailScroll>
        {head}
        <div className="mt-5 mb-2 flex items-center gap-2 text-meta text-muted-foreground">
          <span className="text-table font-semibold text-foreground">{missingOnly ? "Missing" : "Open"}</span>
          {fields.length} {fields.length === 1 ? "field" : "fields"}
        </div>
        {fields.some((f) => fieldKind(f.name) === "datetime") && (
          <p className="mb-2 text-pretty text-meta text-muted-foreground">
            {clock.own
              ? `Times are on the RFP's clock: ${clock.label} time.`
              : `No time zone is confirmed for this RFP yet, so times here are on your clock: ${clock.label} time.`}
          </p>
        )}
        <Table frameClassName="border-y border-border" aria-label={missingOnly ? "Missing fields" : "Open fields"}>
          <TableHeader>
            <TableRow>
              <TableHead>Field</TableHead>
              {!uniform && (
                <TableHead hide="2xl" className="w-[120px]">
                  Status
                </TableHead>
              )}
              <TableHead className="w-[46%]">Your value</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {fields.map((f) => {
              const chip = encode("extracted_field", f.status);
              const id = `today_value_${f.id}`;
              return (
                <TableRow key={f.id}>
                  <TableCell>
                    <label htmlFor={id} className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                      {f.label}
                      {f.critical && <Tag>Critical date</Tag>}
                      {prefill[f.id] && values[f.id] === prefill[f.id] && <Tag>Filled from the package</Tag>}
                    </label>
                  </TableCell>
                  {!uniform && (
                    <TableCell hide="2xl">
                      <GovernanceChip family={chip.family} label={chip.label} icon={chip.icon} />
                    </TableCell>
                  )}
                  <TableCell>
                    {unstated.has(f.id) ? (
                      <p className="flex h-7 flex-wrap items-center gap-x-2 text-table">
                        Not stated in the RFP
                        <button type="button" className={LINK_ALONE} onClick={() => toggleUnstated(f.id, false)}>
                          Undo
                        </button>
                      </p>
                    ) : (
                    <>
                    <FieldValueInput
                      name={f.name}
                      id={id}
                      value={values[f.id] ?? ""}
                      onChange={(next) => setValues((v) => ({ ...v, [f.id]: next }))}
                      placeholder={f.extracted ? `Read as "${f.extracted}"` : "Not found in the package"}
                      className="h-7 w-full"
                      aria-invalid={errors[f.id] ? true : undefined}
                      aria-describedby={errors[f.id] ? `${id}_error` : undefined}
                    />
                    {fieldKind(f.name) === "datetime" ? (
                      <p className="mt-1 truncate text-meta text-muted-foreground">{clock.label} time{f.extracted && !prefill[f.id] ? ` · read as “${f.extracted}”` : ""}</p>
                    ) : (
                      fieldKind(f.name) !== "text" && f.extracted && !prefill[f.id] && <p className="mt-1 truncate text-meta text-muted-foreground">Read as &ldquo;{f.extracted}&rdquo;</p>
                    )}
                    {mayBeNotStated(f.name) && !(values[f.id] ?? "").trim() && (
                      <button type="button" className={`mt-1 text-meta ${LINK_ALONE}`} onClick={() => toggleUnstated(f.id, true)}>
                        Not stated in the RFP
                      </button>
                    )}
                    </>
                    )}
                    {errors[f.id] && (
                      <FormError id={`${id}_error`} className="mt-1 text-meta">
                        {errors[f.id]}
                      </FormError>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {settledLine && (
          <p className="mt-3 flex items-center gap-2 text-table text-muted-foreground">
            <CircleCheck aria-hidden className="size-4" />
            {settledLine}
            <Link href={fieldsHref} className="prose-link focus-visible:focus-ring">
              Show
            </Link>
          </p>
        )}
      </DetailScroll>
      <ActBar
        actor={actorName}
        // Rule 9: nothing at rest says what's missing; an early press says it.
        after={filled.length > 0 && `, ${filled.length} ${filled.length === 1 ? "field" : "fields"}`}
      >
        <SubmitButton missing={filled.length === 0 ? "Type a value first, or choose Not stated in the RFP." : null} pending={pending}>
          Confirm fields
        </SubmitButton>
      </ActBar>
    </form>
  );
}
