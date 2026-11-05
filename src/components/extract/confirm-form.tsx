"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { useKeys } from "@/components/shell/keymap";
import { toast } from "sonner";
import { SubmitButton } from "@/components/tsi/submit-button";
import { Button } from "@/components/ui/button";
import { FieldValueInput, confirmedValue, fieldKind, pickClock, pickableOn } from "./field-value-input";
import { useZone } from "@/components/shell/zone";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { isoOrNull } from "@/lib/extract/iso";
import { validZone } from "@/lib/time/zone";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";

/**
 * package.md Fields sheet, in the HumanActForm shape: the suggested value sits beside an
 * empty input (never prefilled), "Use this" fills it, and the act names the actor. A date is
 * picked on one clock, named under the picker (D-259): the RFP's zone, else the viewer's.
 */
export function ConfirmForm({
  rfpId,
  fieldId,
  name,
  fieldName,
  suggested,
  rfpZone = null,
  actorId,
  actorName = "Nikki Parker",
  confirm,
  notStated,
  keys = false,
}: {
  rfpId: string;
  fieldId: string;
  /** The extracted field name, which picks the control. */
  name: string;
  fieldName: string;
  /** What the read found; for a date, its wall time as the package gave it. */
  suggested: string;
  /** The RFP's own time zone, when set. */
  rfpZone?: string | null;
  actorId: string;
  actorName?: string;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
  /** D-382. When given, the person may record that the RFP does not state the field instead of typing a value. */
  notStated?: (rfp_id: string, extracted_field_id: string) => Promise<ExtractActionResult>;
  /** Own ⌘↵ while this is the open sheet. */
  keys?: boolean;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const kind = fieldKind(name);
  const clock = pickClock(rfpZone, useZone());
  const usable = pickableOn(name, suggested, rfpZone, clock.zone);
  // A date reads as the instant it means, on the picker's clock.
  const suggestedIso = kind === "datetime" && suggested ? isoOrNull(suggested, validZone(rfpZone)) : null;
  const suggestedText = suggestedIso ? formatDeadlineTime(suggestedIso, clock.zone) : suggested;

  const submit = () => {
    if (!value.trim() || pending) return;
    const formData = new FormData();
    formData.set("extracted_field_id", fieldId);
    formData.set("confirmed_by", actorId);
    formData.set("human_value", confirmedValue(name, value, clock.zone));
    setError(null);
    start(async () => {
      const r = await confirm(rfpId, formData);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      setValue("");
      router.refresh();
    });
  };

  const recordNotStated = () => {
    if (!notStated || pending) return;
    setError(null);
    start(async () => {
      const r = await notStated(rfpId, fieldId);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      toast(r.message);
      setValue("");
      router.refresh();
    });
  };

  const formRef = useRef<HTMLFormElement>(null);
  useKeys([{ keys: "mod+enter", label: "Confirm the value", enabled: keys, run: () => submit() }], { layer: "page", within: formRef, group: "Extracted fields" });

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={inputId} className="text-table">
        Confirmed value <span className="sr-only">for {fieldName}</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <FieldValueInput name={name} inputRef={inputRef} id={inputId} value={value} onChange={setValue} className="h-8 max-w-sm min-w-0 flex-1" />
      </div>
      {kind === "datetime" && <p className="text-meta text-muted-foreground">{clock.label} time{clock.own ? ", the RFP's clock" : ", your clock: no time zone is confirmed for this RFP yet"}</p>}
      {suggested ? (
        <p className="text-meta text-muted-foreground">
          Suggested: <span className={kind === "datetime" || kind === "award" ? "text-foreground" : "font-mono text-foreground"}>{suggestedText}</span>
          {usable ? (
            <>
              {" · "}
              <button
                type="button"
                className={LINK_ALONE}
                onClick={() => {
                  setValue(usable);
                  inputRef.current?.focus();
                }}
              >
                Use this
              </button>
            </>
          ) : (
            (kind === "datetime" || kind === "timezone") && " · pick it above"
          )}
        </p>
      ) : (
        <p className="text-meta text-muted-foreground">Nothing was read for this field. Enter what the package says, or what you know.</p>
      )}
      {error && (
        <FormError>
          {error}
        </FormError>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton missing={value.trim() ? null : "Enter the confirmed value first."} pending={pending} keys={keys ? "⌘↵" : null} primary={false}>
          Confirm value
        </SubmitButton>
        {notStated && (
          <Button type="button" variant="ghost" onClick={recordNotStated}>
            Not stated in the RFP
          </Button>
        )}
        <RecordsAs actorName={actorName} className="text-meta" />
      </div>
    </form>
  );
}
