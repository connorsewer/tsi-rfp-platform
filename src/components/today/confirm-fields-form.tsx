"use client";

import { markRecorded, useMoveOn } from "@/components/tsi/human-act";
import { CircleCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { GovernanceChip } from "@/components/tsi/governance-chip";
import { encode } from "@/components/tsi/governance-map";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Tag } from "@/components/tsi/state-pill";
import { FieldValueInput, fieldKind } from "@/components/extract/field-value-input";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";
import type { OpenField } from "@/lib/today/detail";
import { ActBar, DetailScroll } from "./act-parts";

/**
 * confirm_fields inline (WO-UI-06). One row per open field; every filled row goes
 * through the same `confirmExtractedField` action the Fields page uses, one call
 * per field, so each confirmation is its own event with the actor on it.
 * An empty row stays open. The action has no "not stated" outcome, so there is
 * no button for one here.
 */
export function ConfirmFieldsForm({
  rfpId,
  actorId,
  actorName,
  fields,
  settledLine,
  fieldsHref,
  nextHref,
  head,
  confirm,
}: {
  rfpId: string;
  actorId: string;
  actorName: string;
  fields: OpenField[];
  settledLine: string | null;
  fieldsHref: string;
  nextHref: string;
  head: React.ReactNode;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const router = useRouter();
  const moveOn = useMoveOn<Record<string, string>>(setValues);
  const filled = fields.filter((f) => (values[f.id] ?? "").trim());
  const missingOnly = fields.every((f) => f.status === "missing");

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (filled.length === 0) return;
    const confirmAll = async () => {
      const failed: Record<string, string> = {};
      let done = 0;
      for (const f of filled) {
        const fd = new FormData();
        fd.set("extracted_field_id", f.id);
        fd.set("human_value", values[f.id].trim());
        fd.set("confirmed_by", actorId);
        const result = await confirm(rfpId, fd);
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
        { what: `${filled.length} ${filled.length === 1 ? "field" : "fields"} confirmed`, data },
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
        router.refresh();
      }
    });
  }

  // Exceptions only (design audit UI-02): when every field is in the same state, the heading says it once.
  const uniform = new Set(fields.map((f) => f.status)).size <= 1;

  return (
    <form data-act-form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
      <DetailScroll>
        {head}
        <div className="mt-5 mb-2 flex items-center gap-2 text-meta text-muted-foreground">
          <span className="text-table font-semibold text-foreground">{missingOnly ? "Missing" : "Open"}</span>
          {fields.length} {fields.length === 1 ? "field" : "fields"}
        </div>
        <div className="border-y border-border">
          <table className="w-full border-separate border-spacing-0 text-table" aria-label={missingOnly ? "Missing fields" : "Open fields"}>
            <thead>
              <tr className="text-left text-meta text-muted-foreground">
                <th className="h-row-head border-b border-border bg-surface-subtle px-3 font-normal">Field</th>
                {!uniform && <th className="h-row-head w-[120px] border-b border-border bg-surface-subtle px-3 font-normal">Status</th>}
                <th className="h-row-head w-[46%] border-b border-border bg-surface-subtle px-3 font-normal">Your value</th>
              </tr>
            </thead>
            <tbody>
              {fields.map((f, i) => {
                const chip = encode("extracted_field", f.status);
                const last = i === fields.length - 1;
                const id = `today_value_${f.id}`;
                return (
                  <tr key={f.id}>
                    <td className={`h-10 px-3 ${last ? "" : "border-b border-border"}`}>
                      <label htmlFor={id} className="inline-flex items-center gap-2 whitespace-nowrap">
                        {f.label}
                        {f.critical && <Tag>Critical date</Tag>}
                      </label>
                    </td>
                    {!uniform && (
                      <td className={`h-10 px-3 ${last ? "" : "border-b border-border"}`}>
                        <GovernanceChip family={chip.family} label={chip.label} icon={chip.icon} />
                      </td>
                    )}
                    <td className={`h-10 px-3 py-1.5 ${last ? "" : "border-b border-border"}`}>
                      <FieldValueInput
                        name={f.name}
                        id={id}
                        value={values[f.id] ?? ""}
                        onChange={(next) => setValues((v) => ({ ...v, [f.id]: next }))}
                        placeholder={f.extracted ? `Read as "${f.extracted}"` : "Not stated in the package"}
                        className="h-7 w-full"
                        aria-invalid={errors[f.id] ? true : undefined}
                        aria-describedby={errors[f.id] ? `${id}_error` : undefined}
                      />
                      {fieldKind(f.name) !== "text" && f.extracted && <p className="mt-1 truncate text-meta text-muted-foreground">Read as &ldquo;{f.extracted}&rdquo;</p>}
                      {errors[f.id] && (
                        <p id={`${id}_error`} role="alert" className="mt-1 text-meta text-gov-contradicts">
                          {errors[f.id]}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {settledLine && (
          <p className="mt-3 flex items-center gap-2 text-table text-muted-foreground">
            <CircleCheck aria-hidden className="size-4" />
            {settledLine}
            <Link href={fieldsHref} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              Show
            </Link>
          </p>
        )}
      </DetailScroll>
      <ActBar
        actor={actorName}
        note={
          <>
            Records as <span className="text-foreground">{actorName}</span>
            {filled.length === 0 ? ", once you type a value" : `, ${filled.length} ${filled.length === 1 ? "field" : "fields"}`}
          </>
        }
      >
        <SubmitButton hint={false} missing={filled.length === 0 ? "Type a value first." : null} pending={pending}>
          Confirm fields
        </SubmitButton>
      </ActBar>
    </form>
  );
}
