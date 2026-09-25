"use client";

import { Recorder } from "@/components/shell/signed-in";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { overlayOpen } from "@/components/tsi/unsaved-guard";
import { toast } from "sonner";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { Button } from "@/components/ui/button";
import { FieldValueInput, fieldKind, pickable } from "./field-value-input";
import type { ExtractActionResult } from "@/app/rfps/[rfp_id]/extraction/actions";
import { Spinner } from "@/components/ui/spinner";

/**
 * package.md Fields sheet, in the HumanActForm shape: the suggested value sits beside an
 * empty input (never prefilled), "Use suggested value" fills it, and the act names the actor.
 */
export function ConfirmForm({
  rfpId,
  fieldId,
  name,
  fieldName,
  suggested,
  actorId,
  actorName = "Nikki Parker",
  confirm,
  keys = false,
}: {
  rfpId: string;
  fieldId: string;
  /** The extracted field name, which picks the control. */
  name: string;
  fieldName: string;
  suggested: string;
  actorId: string;
  actorName?: string;
  confirm: (rfp_id: string, formData: FormData) => Promise<ExtractActionResult>;
  /** Own ⌘↵ while this is the open sheet. */
  keys?: boolean;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const usable = pickable(name, suggested);
  const kind = fieldKind(name);

  const submit = () => {
    if (!value.trim() || pending) return;
    const formData = new FormData();
    formData.set("extracted_field_id", fieldId);
    formData.set("confirmed_by", actorId);
    formData.set("human_value", value.trim());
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

  useEffect(() => {
    if (!keys) return;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || overlayOpen()) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <form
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
        {usable && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setValue(usable);
              inputRef.current?.focus();
            }}
          >
            Use suggested value
          </Button>
        )}
      </div>
      {suggested ? (
        <p className="text-xs text-muted-foreground">
          Suggested: <span className="font-mono text-foreground">{suggested}</span>
          {!usable && kind !== "text" && " · pick it above"}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">Nothing was read for this field. Enter what the package says, or what you know.</p>
      )}
      {error && (
        <p role="alert" className="text-table text-gov-contradicts">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={!value.trim() || pending} aria-busy={pending}>
          {pending && <Spinner />}
          Confirm value
          {keys && <KbdHint onDark>⌘↵</KbdHint>}
        </Button>
        <span className="text-xs text-muted-foreground">
          Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
        </span>
      </div>
    </form>
  );
}
