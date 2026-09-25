"use client";

import * as React from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { cn } from "@/lib/utils";

/**
 * A label, one control, an optional hint and an error, wired together: the label points
 * at the control and the hint and error are its description. Pass the control as the
 * child; it receives `id`, `aria-describedby` and `aria-invalid`.
 */
export function FormField({
  label,
  hint,
  error,
  orientation = "vertical",
  className,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  orientation?: "vertical" | "horizontal";
  className?: string;
  children: React.ReactElement<{ id?: string; "aria-describedby"?: string; "aria-invalid"?: boolean }>;
}) {
  const id = React.useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  const control = React.cloneElement(children, {
    id: children.props.id ?? id,
    "aria-describedby": describedBy,
    "aria-invalid": error ? true : undefined,
  });
  return (
    <Field orientation={orientation} data-invalid={error ? true : undefined} className={cn("gap-1.5", className)}>
      <FieldLabel htmlFor={children.props.id ?? id} className="text-table">
        {label}
      </FieldLabel>
      {control}
      {hint && <FieldDescription id={hintId}>{hint}</FieldDescription>}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

/** Audit IX-26, D-100. Required is the default and unmarked; an optional field's label ends in this. */
export function Optional() {
  return <span className="font-normal text-muted-foreground">(optional)</span>;
}
